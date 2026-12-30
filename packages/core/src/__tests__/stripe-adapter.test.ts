// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { BILLING_EVENT_INFO, type BillingEventType } from "../billing-events";
import {
  createStripeAdapter,
  IntegrationApiError,
  STRIPE_API_VERSION,
  STRIPE_TOLERANCE_SECONDS,
  STRIPE_WEBHOOK_EVENTS,
  UnusableWebhookError,
} from "../services/integrations";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const at = (iso: string) => Date.parse(iso) / 1000;
const CONFIG = { apiKey: "rk_test_1", webhookSecret: "whsec_1" };

const item = ({ product = "prod_pro", minor = 2900, interval = "month", count = 1, quantity = 1, usage = "licensed" } = {}) => ({
  quantity,
  current_period_end: at("2027-01-20T00:00:00Z"),
  price: {
    id: `price_${product}_${minor}_${interval}`,
    product,
    currency: "usd",
    unit_amount: minor,
    unit_amount_decimal: String(minor),
    recurring: { interval, interval_count: count, usage_type: usage },
  },
});

const subscription = (over: Record<string, unknown> = {}, items = [item()]) => ({
  id: "sub_1",
  customer: "cus_1",
  status: "active",
  currency: "usd",
  created: at("2026-12-01T00:00:00Z"),
  trial_end: null,
  items: { data: items },
  ...over,
});

const invoice = (over: Record<string, unknown> = {}) => ({
  id: "in_1",
  created: at("2026-12-20T00:00:00Z"),
  attempt_count: 1,
  lines: { data: [{ period: { start: at("2026-12-20T00:00:00Z"), end: at("2027-01-20T00:00:00Z") } }] },
  customer: "cus_1",
  currency: "usd",
  amount_paid: 2900,
  amount_remaining: 0,
  billing_reason: "subscription_cycle",
  hosted_invoice_url: "https://invoice.stripe.com/i/1",
  parent: { subscription_details: { subscription: "sub_1" } },
  ...over,
});

const CUSTOMER = { id: "cus_1", email: "bob@x.co", name: "Bob", created: at("2024-03-01T00:00:00Z") };

/** Stripe's API over these records; `fail` answers that path with a status. */
function setup({
  subscriptions = [subscription()] as unknown[],
  customer = CUSTOMER as Record<string, unknown>,
  canceled = {} as Record<string, unknown>,
  invoicesPaid = [] as string[],
  lineItems = [{ description: "Lifetime", amount_total: 9900, price: { product: "prod_life" } }] as unknown[],
  fail = {} as Record<string, number>,
} = {}) {
  const products: Record<string, string> = { prod_pro: "Pro", prod_basic: "Basic", prod_seats: "Extra seats" };
  const fetch = vi.fn(async (url: string, _init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    const [, resource, id] = /^\/v1\/(checkout\/sessions|\w+)(?:\/(\w+))?(?:\/line_items)?$/.exec(pathname)!;
    if (fail[resource!]) return new Response("{}", { status: fail[resource!] });
    const body =
      resource === "checkout/sessions"
        ? { data: lineItems }
        : resource === "customers"
        ? customer
        : resource === "invoice_payments"
          ? { data: invoicesPaid.map((invoice) => ({ invoice })) }
        : resource === "products"
          ? { name: products[id!] }
          : id
            ? canceled[id]
            : searchParams.get("customer") === "cus_1" && { data: subscriptions };
    return body ? Response.json(body) : new Response("{}", { status: 404 });
  });
  const adapter = createStripeAdapter({ fetch, now: () => NOW });
  const read = (type: string, object: unknown, previous_attributes?: Record<string, unknown>) =>
    adapter.read({ id: "evt_1", type, created: NOW / 1000, data: { object, previous_attributes } }, CONFIG, async () => null);
  return { adapter, fetch, read };
}

const PRO = { amount: 29, amount_formatted: "$29.00", currency: "USD", plan: "Pro", interval: "month", interval_count: 1, provider: "stripe" };
const ACTIVE = {
  billing_plan: "Pro",
  billing_mrr: 29,
  billing_currency: "USD",
  billing_status: "active",
  billing_customer_since: "2024-03-01T00:00:00.000Z",
};

describe("the Stripe signature", () => {
  const BODY = '{ "id": "evt_1" }';
  const seconds = NOW / 1000;
  const sign = (timestamp: number, secret = "whsec_1", body = BODY) =>
    createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  const verify = (header: string | undefined, { config = CONFIG as Record<string, unknown>, body = BODY } = {}) =>
    setup().adapter.verify({ rawBody: body, headers: header ? { "stripe-signature": header } : {} }, config);

  it("holds for the body as it was sent, also while the secret is being rolled", async () => {
    expect(await verify(`t=${seconds},v1=${sign(seconds)},v0=abc`)).toBe(true);
    expect(await verify(`t=${seconds},v1=${sign(seconds, "whsec_old")},v1=${sign(seconds)}`)).toBe(true);
  });

  it("does not hold for another body, secret or time, or without one", async () => {
    expect(await verify(`t=${seconds},v1=${sign(seconds)}`, { body: '{"id":"evt_1"}' })).toBe(false);
    expect(await verify(`t=${seconds},v1=${sign(seconds, "whsec_2")}`)).toBe(false);
    expect(await verify(`t=${seconds + 1},v1=${sign(seconds)}`)).toBe(false);
    const old = seconds - STRIPE_TOLERANCE_SECONDS - 1;
    expect(await verify(`t=${old},v1=${sign(old)}`)).toBe(false);
    expect(await verify(`v1=${sign(seconds)}`)).toBe(false);
    expect(await verify("nonsense")).toBe(false);
    expect(await verify(undefined)).toBe(false);
    // Not connected yet: there is no secret, and an empty one must not count as a key.
    expect(await verify(`t=${seconds},v1=${sign(seconds)}`, { config: {} })).toBe(false);
  });
});

describe("subscriptions", () => {
  it("a new one starts a trial, or itself; an unpaid one is nothing yet", async () => {
    const trial = subscription({ status: "trialing", trial_end: at("2027-01-03T00:00:00Z") });
    expect(await setup({ subscriptions: [trial] }).read("customer.subscription.created", trial)).toEqual({
      customer: { email: "bob@x.co", name: "Bob" },
      event: { name: "trial_started", payload: { ...PRO, trial_ends_at: "2027-01-03T00:00:00.000Z" } },
      // A trial brings no revenue.
      attributes: { ...ACTIVE, billing_status: "trialing", billing_mrr: 0 },
    });

    expect(await setup().read("customer.subscription.created", subscription())).toMatchObject({
      event: { name: "subscription_started", payload: PRO },
      attributes: ACTIVE,
    });

    const unpaid = subscription({ status: "incomplete" });
    expect(await setup({ subscriptions: [unpaid] }).read("customer.subscription.created", unpaid)).toMatchObject({
      event: null,
      attributes: undefined,
    });
  });

  it.each(["trialing", "incomplete", "paused"])("starts when it becomes active after %s", async (status) => {
    const update = await setup().read("customer.subscription.updated", subscription(), { status });
    expect(update?.event).toEqual({ name: "subscription_started", payload: PRO });
  });

  it("does not start again when a late payment came, but the contact is active", async () => {
    const update = await setup().read("customer.subscription.updated", subscription(), { status: "past_due" });
    expect(update).toMatchObject({ event: null, attributes: ACTIVE });
  });

  it("an upgrade says what it was before", async () => {
    const update = await setup().read("customer.subscription.updated", subscription(), {
      items: { data: [item({ product: "prod_basic", minor: 900 })] },
    });
    expect(update?.event).toEqual({ name: "subscription_updated", payload: { ...PRO, previous_plan: "Basic", previous_amount: 9 } });

    const seats = await setup().read("customer.subscription.updated", subscription({}, [item({ quantity: 3 })]), {
      items: { data: [item()] },
    });
    expect(seats?.event).toMatchObject({ name: "subscription_updated", payload: { amount: 87, previous_amount: 29 } });
  });

  it("a renewal is no update, though Stripe lists its items as changed", async () => {
    const before = { ...item(), current_period_end: at("2026-12-20T00:00:00Z") };
    const update = await setup().read("customer.subscription.updated", subscription(), { items: { data: [before] } });
    expect(update?.event).toBeNull();
  });

  it("reminds of a trial that ends, not of one that was cut short", async () => {
    const trial = (over: Record<string, unknown>) => subscription({ status: "trialing", trial_end: at("2026-12-23T12:00:00Z"), ...over });
    const { read } = setup();
    expect((await read("customer.subscription.trial_will_end", trial({})))?.event).toEqual({
      name: "trial_ending",
      payload: { ...PRO, trial_ends_at: "2026-12-23T12:00:00.000Z" },
    });
    expect((await read("customer.subscription.trial_will_end", trial({ trial_end: NOW / 1000 })))?.event).toBeNull();
    expect((await read("customer.subscription.trial_will_end", trial({ status: "active" })))?.event).toBeNull();
  });

  it("the last one ended: the contact is canceled and keeps what they had", async () => {
    const ended = subscription({ status: "canceled", cancellation_details: { feedback: "too_expensive", reason: "cancellation_requested" } });
    expect(await setup({ subscriptions: [] }).read("customer.subscription.deleted", ended)).toMatchObject({
      event: { name: "subscription_canceled", payload: { ...PRO, reason: "too_expensive" } },
      attributes: { ...ACTIVE, billing_status: "canceled", billing_mrr: 0 },
    });

    const unpaid = subscription({ status: "canceled", cancellation_details: { feedback: null, reason: "payment_failed" } });
    expect((await setup().read("customer.subscription.deleted", unpaid))?.event).toMatchObject({ payload: { reason: "payment_failed" } });
  });

  it("one of two ended: the contact is what the other one says", async () => {
    const other = subscription({ id: "sub_2" }, [item({ product: "prod_basic", minor: 900 })]);
    const update = await setup({ subscriptions: [other] }).read("customer.subscription.deleted", subscription({ status: "canceled" }));
    expect(update).toMatchObject({
      event: { name: "subscription_canceled", payload: { plan: "Pro" } },
      attributes: { billing_status: "active", billing_plan: "Basic", billing_mrr: 9 },
    });
  });

  it("adds up the revenue of every subscription and item, per month", async () => {
    const yearly = subscription({ id: "sub_2", created: 1 }, [item({ product: "prod_basic", minor: 12000, interval: "year" })]);
    const withSeats = subscription({}, [item({ product: "prod_seats", minor: 500, quantity: 2 }), item(), item({ product: "prod_seats", minor: 1, usage: "metered" })]);
    const trial = subscription({ id: "sub_3", status: "trialing" });
    const update = await setup({ subscriptions: [trial, yearly, withSeats] }).read("customer.subscription.updated", withSeats);
    // 29 + 2 × 5 and 120 a year. The trial is not paid for, usage is not known ahead.
    expect(update?.attributes).toMatchObject({ billing_plan: "Pro", billing_mrr: 49, billing_status: "active" });
  });

  it("has no amount when the price depends on tiers or usage", async () => {
    const metered = subscription({}, [item({ usage: "metered" })]);
    const update = await setup({ subscriptions: [metered] }).read("customer.subscription.created", metered);
    expect(update?.event).toMatchObject({ payload: { amount: null, amount_formatted: null, currency: "USD", plan: "Pro", interval: "month" } });
  });
});

describe("invoices", () => {
  it("a paid one is a payment with its plan", async () => {
    expect(await setup().read("invoice.paid", invoice())).toEqual({
      customer: { email: "bob@x.co", name: "Bob" },
      event: { name: "payment_succeeded", payload: { ...PRO, payment_kind: "renewal" } },
      attributes: ACTIVE,
      renewalBilledAt: new Date("2026-12-20T00:00:00Z"),
      payment: { paymentIds: ["in_1"], at: new Date(NOW) },
    });
  });

  it.each([
    ["first", { billing_reason: "subscription_create" }],
    ["renewal", { billing_reason: "subscription_cycle" }],
    ["recovered", { billing_reason: "subscription_cycle", attempt_count: 2 }],
    ["change", { billing_reason: "subscription_update" }],
    ["renewal", { billing_reason: "subscription_threshold" }],
    ["first", { billing_reason: "quote_accept" }],
    ["one_time", { billing_reason: "quote_accept", parent: null }],
    ["one_time", { billing_reason: "manual", parent: null }],
    [null, { billing_reason: "automatic_pending_invoice_item_invoice" }],
    [null, { billing_reason: null }],
  ])("says what the payment was for: %s for %o", async (kind, over) => {
    const update = await setup().read("invoice.paid", invoice(over));
    expect(update?.event).toMatchObject({ payload: { payment_kind: kind } });
    // Only a renewal is worth checking for an earlier decline.
    expect(Boolean(update?.renewalBilledAt)).toBe(kind === "renewal");
  });

  it("the payment that ends a trial is the first one, the next is a renewal", async () => {
    const { read } = setup({ subscriptions: [subscription({ trial_end: at("2026-12-20T00:00:00Z") })] });
    const paid = async (over: Record<string, unknown>) => (await read("invoice.paid", invoice(over)))?.event?.payload;
    expect(await paid({})).toMatchObject({ payment_kind: "first" });
    // Declined at first, or the trial was ended early.
    expect(await paid({ attempt_count: 3 })).toMatchObject({ payment_kind: "first" });
    expect(await paid({ billing_reason: "subscription_update" })).toMatchObject({ payment_kind: "first" });
    const next = { lines: { data: [{ period: { start: at("2027-01-20T00:00:00Z"), end: at("2027-02-20T00:00:00Z") } }] } };
    expect(await paid(next)).toMatchObject({ payment_kind: "renewal" });
    expect(await paid({ ...next, billing_reason: "subscription_update" })).toMatchObject({ payment_kind: "change" });
  });

  it("a declined one carries what is due and where to pay it", async () => {
    const late = subscription({ status: "past_due" });
    const update = await setup({ subscriptions: [late] }).read("invoice.payment_failed", invoice({ amount_paid: 0, amount_remaining: 2950 }));
    expect(update).toMatchObject({
      event: {
        name: "payment_failed",
        payload: { ...PRO, amount: 29.5, amount_formatted: "$29.50", update_url: "https://invoice.stripe.com/i/1" },
      },
      attributes: { billing_status: "past_due", billing_mrr: 29 },
    });
  });

  it("leaves out the 0 of a trial and a card declined at checkout, without asking Stripe anything", async () => {
    const { read, fetch } = setup();
    expect(await read("invoice.paid", invoice({ amount_paid: 0 }))).toBeNull();
    expect(await read("invoice.payment_failed", invoice({ billing_reason: "subscription_create" }))).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("finds the plan of a subscription that has ended, and does without one for a single sale", async () => {
    const { read } = setup({ subscriptions: [], canceled: { sub_1: subscription({ status: "canceled" }) } });
    expect(await read("invoice.payment_failed", invoice({ amount_remaining: 2900 }))).toMatchObject({
      event: { payload: { plan: "Pro", interval: "month" } },
      attributes: undefined,
    });
    expect((await read("invoice.paid", invoice({ parent: null })))?.event).toMatchObject({
      payload: { amount: 29, plan: null, interval: null, interval_count: null },
    });
  });
});

describe("single purchases in Checkout", () => {
  const session = (over: Record<string, unknown> = {}) => ({
    id: "cs_1",
    created: at("2026-12-20T11:00:00Z"),
    status: "complete",
    mode: "payment",
    payment_status: "paid",
    customer: null,
    customer_details: { email: "ann@x.co", name: "Ann" },
    currency: "usd",
    amount_total: 9900,
    payment_intent: "pi_1",
    invoice: null,
    invoice_creation: { enabled: false },
    ...over,
  });
  const SALE = { ...PRO, amount: 99, amount_formatted: "$99.00", plan: "Lifetime", interval: null, interval_count: null, payment_kind: "one_time" };
  const PURCHASED = {
    billing_plan: "Lifetime",
    billing_mrr: 0,
    billing_currency: "USD",
    billing_status: "purchased",
    billing_customer_since: "2026-12-20T11:00:00.000Z",
  };

  it("a guest's is a payment for the product on its line, and the buyer is purchased from now", async () => {
    const { read, fetch } = setup();
    expect(await read("checkout.session.completed", session())).toEqual({
      customer: { email: "ann@x.co", name: "Ann" },
      event: { name: "payment_succeeded", payload: SALE },
      attributes: PURCHASED,
      payment: { paymentIds: ["pi_1"], at: new Date(NOW) },
    });
    const asked = fetch.mock.calls.map(([url]) => new URL(url).pathname);
    expect(asked).toEqual(["/v1/checkout/sessions/cs_1/line_items"]);
  });

  it("names the most expensive line; one without a name of its own by its product", async () => {
    const { read } = setup({
      lineItems: [
        { description: null, amount_total: 9900, price: { product: "prod_pro" } },
        { description: "Sticker", amount_total: 500, price: { product: "prod_x" } },
      ],
    });
    expect((await read("checkout.session.completed", session()))?.event?.payload).toMatchObject({ plan: "Pro" });
  });

  it("still counts when the key may not read sessions (connected before it was asked for), unnamed", async () => {
    const update = await setup({ fail: { "checkout/sessions": 403 } }).read("checkout.session.completed", session());
    expect(update?.event?.payload).toMatchObject({ plan: null, payment_kind: "one_time" });
    expect(update?.attributes).toMatchObject({ billing_status: "purchased", billing_plan: null });
  });

  it("goes to the customer's own email when Stripe has a customer; one with a live subscription keeps its billing", async () => {
    const update = await setup().read("checkout.session.completed", session({ customer: "cus_1" }));
    expect(update?.customer).toEqual({ email: "bob@x.co", name: "Bob" });
    expect(update?.attributes).toEqual(ACTIVE);

    const former = await setup({ subscriptions: [] }).read("checkout.session.completed", session({ customer: "cus_1" }));
    expect(former?.attributes).toEqual({ ...PURCHASED, billing_customer_since: "2024-03-01T00:00:00.000Z" });

    const deleted = await setup({ customer: { id: "cus_1", deleted: true } }).read("checkout.session.completed", session({ customer: "cus_1" }));
    expect(deleted?.customer).toEqual({ email: "ann@x.co", name: "Ann" });
  });

  it("counts a bank debit when the money has come, not before", async () => {
    const { read } = setup();
    expect(await read("checkout.session.completed", session({ payment_status: "unpaid" }))).toBeNull();
    expect((await read("checkout.session.async_payment_succeeded", session()))?.event).toEqual({ name: "payment_succeeded", payload: SALE });
  });

  it("is left to its invoice when it has one, so no payment counts twice", async () => {
    const { read, fetch } = setup();
    expect(await read("checkout.session.completed", session({ mode: "subscription", invoice: "in_1" }))).toBeNull();
    expect(await read("checkout.session.completed", session({ invoice: "in_1", customer: "cus_1" }))).toBeNull();
    // The invoice may not be there yet.
    expect(await read("checkout.session.completed", session({ invoice_creation: { enabled: true } }))).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is nothing when nothing was paid", async () => {
    const { read } = setup();
    expect(await read("checkout.session.completed", session({ mode: "setup", payment_status: "no_payment_required", amount_total: null }))).toBeNull();
    expect(await read("checkout.session.completed", session({ payment_status: "no_payment_required", amount_total: 0 }))).toBeNull();
  });
});

describe("refunds", () => {
  const charge = (over: Record<string, unknown> = {}) => ({ customer: "cus_1", currency: "usd", amount_refunded: 2900, ...over });

  it("says what was returned this time, not in total", async () => {
    const { read } = setup();
    expect((await read("charge.refunded", charge(), { amount_refunded: 0 }))?.event).toEqual({
      name: "refund_issued",
      payload: { ...PRO, plan: null, interval: null, interval_count: null },
    });
    expect((await read("charge.refunded", charge(), { amount_refunded: 1900 }))?.event).toMatchObject({ payload: { amount: 10 } });
  });

  it("says which payment it is for: the purchase itself, or the invoices it paid", async () => {
    const { read, fetch } = setup({ invoicesPaid: ["in_1"] });
    const update = await read("charge.refunded", charge({ payment_intent: "pi_1" }));
    expect(update?.payment).toEqual({ paymentIds: ["pi_1", "in_1"], at: new Date(NOW) });
    const asked = fetch.mock.calls.map(([url]) => new URL(url)).find((url) => url.pathname === "/v1/invoice_payments")!;
    expect(Object.fromEntries(asked.searchParams)).toEqual({
      "payment[type]": "payment_intent",
      "payment[payment_intent]": "pi_1",
      status: "paid",
      limit: "100",
    });
    expect((await setup().read("charge.refunded", charge()))?.payment?.paymentIds).toEqual([]);
  });

  it("takes the email from the payment when there is no customer", async () => {
    const { read, fetch } = setup();
    const update = await read("charge.refunded", charge({ customer: null, billing_details: { email: "ann@x.co", name: "Ann" } }));
    expect(update?.customer).toEqual({ email: "ann@x.co", name: "Ann" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("every event", () => {
  it("has exactly the fields its description promises", async () => {
    const trial = subscription({ status: "trialing", trial_end: at("2026-12-23T12:00:00Z") });
    const { read } = setup();
    const updates = await Promise.all([
      read("customer.subscription.created", trial),
      read("customer.subscription.trial_will_end", trial),
      read("customer.subscription.created", subscription()),
      read("customer.subscription.updated", subscription(), { items: { data: [item({ minor: 900 })] } }),
      read("customer.subscription.deleted", subscription({ status: "canceled" })),
      read("invoice.paid", invoice()),
      read("invoice.payment_failed", invoice({ amount_remaining: 2900 })),
      read("charge.refunded", { customer: "cus_1", currency: "usd", amount_refunded: 100 }),
    ]);
    const events = updates.map((u) => u!.event!);
    expect(events.map((e) => e.name)).toEqual(Object.keys(BILLING_EVENT_INFO));
    for (const { name, payload } of events) {
      expect(Object.keys(payload).sort(), name).toEqual(BILLING_EVENT_INFO[name as BillingEventType].fields.map((f) => f.name).sort());
    }
  });

  it("ignores types it did not ask for", async () => {
    const { read, adapter, fetch } = setup();
    expect(await read("customer.created", CUSTOMER)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(STRIPE_WEBHOOK_EVENTS).not.toContain("customer.created");
    expect(adapter.identify({ id: "evt_1", type: "invoice.paid", data: { object: {} } })).toEqual({ id: "evt_1", type: "invoice.paid" });
    for (const body of [null, "x", {}, { id: "evt_1" }, { id: 1, type: "x", data: { object: {} } }]) expect(adapter.identify(body)).toBeNull();
  });
});

describe("Stripe's API", () => {
  it("is asked with the user's key and a fixed version, for each thing once", async () => {
    const { read, fetch } = setup();
    await read("invoice.paid", invoice());
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([
      "https://api.stripe.com/v1/customers/cus_1",
      "https://api.stripe.com/v1/products/prod_pro",
      "https://api.stripe.com/v1/subscriptions?customer=cus_1&limit=100",
    ]);
    expect(fetch.mock.calls[0]![1].headers).toEqual({ Authorization: "Bearer rk_test_1", "Stripe-Version": STRIPE_API_VERSION });
  });

  it("tells the user what to fix, and has the webhook sent again", async () => {
    const error = (fail: Record<string, number>) => setup({ fail }).read("invoice.paid", invoice()).catch((e: unknown) => e);
    expect(await error({ customers: 401 })).toEqual(new IntegrationApiError("Stripe refused the API key. Connect Stripe again with a new one."));
    expect(await error({ products: 403 })).toEqual(new IntegrationApiError("The Stripe API key is not allowed to read products.", true));
    expect(await error({ subscriptions: 500 })).toBeInstanceOf(IntegrationApiError);
    const offline = createStripeAdapter({ fetch: async () => { throw new TypeError("fetch failed"); } });
    await expect(offline.read({ id: "evt_1", type: "invoice.paid", data: { object: invoice() } }, CONFIG, async () => null)).rejects.toThrow("Stripe did not answer.");
    await expect(offline.read({ id: "evt_1", type: "invoice.paid", data: { object: invoice() } }, {}, async () => null)).rejects.toBeInstanceOf(IntegrationApiError);
  });

  it("gives up on a record Stripe does not have; a deleted customer has no email", async () => {
    expect(await setup({ fail: { customers: 404 } }).read("invoice.paid", invoice()).catch((e: unknown) => e)).toBeInstanceOf(UnusableWebhookError);
    const update = await setup({ customer: { id: "cus_1", deleted: true } }).read("invoice.paid", invoice());
    expect(update?.customer).toEqual({ email: null, name: null });
  });
});
