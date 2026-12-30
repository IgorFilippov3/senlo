// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { BILLING_EVENT_INFO, type BillingEventType } from "../billing-events";
import type { IntegrationSubscription } from "../domain";
import {
  createPaddleAdapter,
  IntegrationApiError,
  PADDLE_TOLERANCE_SECONDS,
  UnusableWebhookError,
} from "../services/integrations";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const CONFIG = { apiKey: "pdl_live_apikey_1", webhookSecret: "pdl_ntfset_1" };

const item = ({ product = "Pro", minor = 2900, quantity = 1, currency = "USD", overrides = [] as string[], trial = "" } = {}) => ({
  quantity,
  trial_dates: trial ? { starts_at: "2026-12-06T00:00:00Z", ends_at: trial } : null,
  price: {
    id: `pri_${product}_${minor}`,
    name: "Monthly",
    unit_price: { amount: String(minor), currency_code: currency },
    unit_price_overrides: overrides.map((currency_code) => ({ unit_price: { amount: "900", currency_code } })),
  },
  product: { name: product },
});

const subscription = (over: Record<string, unknown> = {}, items = [item()]) => ({
  id: "sub_1",
  status: "active",
  customer_id: "ctm_1",
  currency_code: "USD",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-20T11:59:00Z",
  first_billed_at: "2026-12-01T00:00:00Z",
  next_billed_at: "2027-01-01T00:00:00Z",
  current_billing_period: { starts_at: "2026-12-01T00:00:00Z", ends_at: "2027-01-01T00:00:00Z" },
  billing_cycle: { interval: "month", frequency: 1 },
  items,
  ...over,
});

const transaction = ({ total = "2900", balance = "0", ...over }: Record<string, unknown> = {}) => ({
  id: "txn_1",
  customer_id: "ctm_1",
  subscription_id: "sub_1",
  origin: "subscription_recurring",
  currency_code: "USD",
  billing_period: { starts_at: "2027-01-01T00:00:00Z", ends_at: "2027-02-01T00:00:00Z" },
  payments: [{ status: "captured" }],
  details: { totals: { grand_total: total, balance } },
  checkout: { url: "https://app.example.com/pay?_ptxn=txn_1" },
  ...over,
});

const refund = (over: Record<string, unknown> = {}) => ({
  action: "refund",
  status: "approved",
  transaction_id: "txn_1",
  customer_id: "ctm_1",
  subscription_id: "sub_1",
  currency_code: "USD",
  totals: { total: "1000" },
  ...over,
});

const REMEMBERED: IntegrationSubscription = {
  externalId: "sub_1",
  items: "pri_Basic_900:1",
  plan: "Basic",
  amountMinor: 900,
  currency: "USD",
  changedAt: new Date("2026-12-10T00:00:00Z"),
};

/** Paddle's API over these records; `fail` answers that resource with a status. */
function setup({
  subscriptions = [subscription()] as unknown[],
  single = {} as Record<string, unknown>,
  known = null as IntegrationSubscription | null,
  fail = {} as Record<string, number>,
} = {}) {
  const fetch = vi.fn(async (url: string, _init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    const [, resource, id] = pathname.split("/") as [string, string, string?];
    if (fail[resource]) return new Response("{}", { status: fail[resource] });
    const data =
      resource === "customers"
        ? { id: "ctm_1", email: "bob@x.co", name: "Bob", created_at: "2024-03-01T00:00:00Z" }
        : id
          ? single[id]
          : searchParams.get("customer_id") === "ctm_1" && subscriptions;
    return data ? Response.json({ data }) : new Response("{}", { status: 404 });
  });
  const adapter = createPaddleAdapter({ fetch, now: () => NOW });
  const read = (event_type: string, data: unknown, config: Record<string, unknown> = CONFIG) =>
    adapter.read({ event_id: "evt_1", event_type, occurred_at: new Date(NOW).toISOString(), data }, config, async () => known);
  return { adapter, fetch, read };
}

const PRO = { amount: 29, amount_formatted: "$29.00", currency: "USD", plan: "Pro", interval: "month", interval_count: 1, provider: "paddle" };
const ACTIVE = {
  billing_plan: "Pro",
  billing_mrr: 29,
  billing_currency: "USD",
  billing_status: "active",
  billing_customer_since: "2024-03-01T00:00:00.000Z",
};

describe("the Paddle signature", () => {
  const BODY = '{ "event_id": "evt_1" }';
  const seconds = NOW / 1000;
  const sign = (timestamp: number, secret = "pdl_ntfset_1") => createHmac("sha256", secret).update(`${timestamp}:${BODY}`).digest("hex");
  const verify = (header: string | undefined, { config = CONFIG as Record<string, unknown>, body = BODY } = {}) =>
    setup().adapter.verify({ rawBody: body, headers: header ? { "paddle-signature": header } : {} }, config);

  it("holds for the body as it was sent, also while the secret is being replaced", async () => {
    expect(await verify(`ts=${seconds};h1=${sign(seconds)}`)).toBe(true);
    expect(await verify(`ts=${seconds};h1=${sign(seconds, "old")};h1=${sign(seconds)}`)).toBe(true);
  });

  it("does not hold for another body, secret or time, or without one", async () => {
    expect(await verify(`ts=${seconds};h1=${sign(seconds)}`, { body: '{"event_id":"evt_1"}' })).toBe(false);
    expect(await verify(`ts=${seconds};h1=${sign(seconds, "other")}`)).toBe(false);
    expect(await verify(`ts=${seconds + 1};h1=${sign(seconds)}`)).toBe(false);
    const old = seconds - PADDLE_TOLERANCE_SECONDS - 1;
    expect(await verify(`ts=${old};h1=${sign(old)}`)).toBe(false);
    expect(await verify(`h1=${sign(seconds)}`)).toBe(false);
    expect(await verify("nonsense")).toBe(false);
    expect(await verify(undefined)).toBe(false);
    expect(await verify(`ts=${seconds};h1=${sign(seconds)}`, { config: {} })).toBe(false);
  });
});

describe("Paddle subscriptions", () => {
  it("a trial starts, without revenue", async () => {
    const trial = subscription({ status: "trialing", first_billed_at: null, next_billed_at: "2027-01-03T00:00:00Z" });
    expect(await setup({ subscriptions: [trial] }).read("subscription.trialing", trial)).toMatchObject({
      customer: { email: "bob@x.co", name: "Bob" },
      event: { name: "trial_started", payload: { ...PRO, trial_ends_at: "2027-01-03T00:00:00.000Z" } },
      attributes: { ...ACTIVE, billing_status: "trialing", billing_mrr: 0 },
      subscription: { externalId: "sub_1", items: "pri_Pro_2900:1", plan: "Pro", amountMinor: 2900, currency: "USD" },
    });
  });

  it("starts when bought, and after a free or a paid trial", async () => {
    expect(await setup().read("subscription.activated", subscription())).toMatchObject({
      event: { name: "subscription_started", payload: PRO },
      attributes: ACTIVE,
    });
    // The paid trial was billed on the 6th.
    const paidTrial = subscription(
      { first_billed_at: "2026-12-06T00:00:00Z", current_billing_period: { starts_at: "2026-12-20T00:00:03Z", ends_at: "2027-01-20T00:00:00Z" } },
      [item({ trial: "2026-12-20T00:00:00Z" })],
    );
    expect((await setup().read("subscription.activated", paidTrial))?.event?.name).toBe("subscription_started");
  });

  it("does not start again when a debt is paid or a pause ends", async () => {
    const back = subscription({ first_billed_at: "2026-10-01T00:00:00Z" });
    expect(await setup().read("subscription.activated", back)).toMatchObject({ event: null, attributes: ACTIVE });
  });

  it("an upgrade says what it was before", async () => {
    const update = await setup({ known: REMEMBERED }).read("subscription.updated", subscription());
    expect(update).toMatchObject({
      event: { name: "subscription_updated", payload: { ...PRO, previous_plan: "Basic", previous_amount: 9 } },
      eventKey: "sub_1:after:2026-12-10T00:00:00.000Z",
      subscription: { items: "pri_Pro_2900:1" },
    });
    const seats = { ...REMEMBERED, items: "pri_Pro_2900:1", plan: "Pro", amountMinor: 2900 };
    const more = await setup({ known: seats }).read("subscription.updated", subscription({}, [item({ quantity: 3 })]));
    expect(more?.event).toMatchObject({ payload: { amount: 87, previous_amount: 29 } });
  });

  it("other changes, the first sight of one and an update that came late are no upgrade", async () => {
    const same = { ...REMEMBERED, items: "pri_Pro_2900:1" };
    const later = { ...REMEMBERED, changedAt: new Date("2026-12-20T11:59:30Z") };
    for (const known of [same, null, later]) {
      const update = await setup({ known }).read("subscription.updated", subscription());
      expect(update).toMatchObject({ event: null, attributes: ACTIVE, subscription: { plan: "Pro" } });
    }
  });

  it("a debt shows on the contact without an event", async () => {
    const late = subscription({ status: "past_due" });
    const update = await setup({ subscriptions: [late] }).read("subscription.updated", late);
    expect(update).toMatchObject({ event: null, attributes: { billing_status: "past_due", billing_mrr: 29 } });
  });

  it("the last one ended: the contact is canceled and keeps what they had", async () => {
    const ended = subscription({ status: "canceled", current_billing_period: null, next_billed_at: null });
    expect(await setup({ subscriptions: [] }).read("subscription.canceled", ended)).toMatchObject({
      event: { name: "subscription_canceled", payload: { ...PRO, reason: null } },
      attributes: { ...ACTIVE, billing_status: "canceled", billing_mrr: 0 },
    });
  });

  it("one of two ended: the contact is what the other one says", async () => {
    const other = subscription({ id: "sub_2" }, [item({ product: "Basic", minor: 900 })]);
    const update = await setup({ subscriptions: [other] }).read("subscription.canceled", subscription({ status: "canceled" }));
    expect(update).toMatchObject({ event: { payload: { plan: "Pro" } }, attributes: { billing_status: "active", billing_plan: "Basic", billing_mrr: 9 } });
  });

  it("adds up the revenue of every subscription and item, per month", async () => {
    const yearly = subscription({ id: "sub_2", billing_cycle: { interval: "year", frequency: 1 } }, [item({ product: "Basic", minor: 12000 })]);
    const withSeats = subscription({ created_at: "2026-12-02T00:00:00Z" }, [item({ product: "Seats", minor: 500, quantity: 2 }), item()]);
    const trial = subscription({ id: "sub_3", status: "trialing" });
    const update = await setup({ subscriptions: [trial, yearly, withSeats] }).read("subscription.updated", withSeats);
    expect(update?.attributes).toMatchObject({ billing_plan: "Pro", billing_mrr: 49, billing_status: "active" });
  });
});

describe("prices in the customer's own currency", () => {
  const euro = subscription({ currency_code: "EUR" });
  const single = { sub_1: { ...euro, recurring_transaction_details: { totals: { subtotal: "2650" } } } };

  it("are asked of Paddle, once", async () => {
    const { read, fetch } = setup({ subscriptions: [euro], single });
    expect(await read("subscription.activated", euro)).toMatchObject({
      event: { payload: { amount: 26.5, amount_formatted: "€26.50", currency: "EUR" } },
      attributes: { billing_mrr: 26.5, billing_currency: "EUR" },
    });
    expect(fetch.mock.calls.filter(([url]) => url.includes("include=recurring_transaction_details"))).toHaveLength(1);
  });

  it("also when a country has its own price in the same currency", async () => {
    const local = subscription({}, [item({ overrides: ["USD"] })]);
    const details = { sub_1: { ...local, recurring_transaction_details: { totals: { subtotal: "900" } } } };
    expect((await setup({ subscriptions: [local], single: details }).read("subscription.activated", local))?.event).toMatchObject({
      payload: { amount: 9 },
    });
  });

  it("are what was remembered once the subscription has ended, or unknown", async () => {
    const ended = { ...euro, status: "canceled" };
    const known = { ...REMEMBERED, items: "pri_Pro_2900:1", amountMinor: 2650, currency: "EUR" };
    expect((await setup({ subscriptions: [], known }).read("subscription.canceled", ended))?.event).toMatchObject({ payload: { amount: 26.5 } });
    expect((await setup({ subscriptions: [] }).read("subscription.canceled", ended))?.event).toMatchObject({
      payload: { amount: null, amount_formatted: null, currency: "EUR" },
    });
  });
});

describe("Paddle payments and refunds", () => {
  it("a completed transaction is a payment, with tax; one of 0 is not", async () => {
    expect(await setup().read("transaction.completed", transaction({ total: "3480" }))).toEqual({
      customer: { email: "bob@x.co", name: "Bob" },
      event: { name: "payment_succeeded", payload: { ...PRO, amount: 34.8, amount_formatted: "$34.80", payment_kind: "renewal" } },
      attributes: ACTIVE,
      payment: { paymentIds: ["txn_1"], at: new Date(NOW) },
    });
    expect(await setup().read("transaction.completed", transaction({ total: "0" }))).toBeNull();
  });

  it.each([
    ["first", { origin: "web" }],
    ["first", { origin: "api" }],
    ["one_time", { origin: "web", subscription_id: null }],
    ["one_time", { origin: "api", subscription_id: null }],
    ["one_time", { origin: "subscription_charge" }],
    ["change", { origin: "subscription_update" }],
    ["renewal", { origin: "subscription_recurring" }],
    ["recovered", { origin: "subscription_recurring", payments: [{ status: "captured" }, { status: "error" }] }],
    [null, { origin: "subscription_payment_method_change" }],
    [null, { origin: "something_new" }],
  ])("says what the payment was for: %s for %o", async (kind, over) => {
    expect((await setup().read("transaction.completed", transaction(over)))?.event).toMatchObject({ payload: { payment_kind: kind } });
  });

  it("the payment that ends a trial is the first one, the next is a renewal", async () => {
    const billing_period = { starts_at: "2026-12-20T00:00:03Z", ends_at: "2027-01-20T00:00:00Z" };
    const paid = async (sub: unknown, over: Record<string, unknown> = {}) =>
      (await setup({ subscriptions: [sub] }).read("transaction.completed", transaction({ billing_period, ...over })))?.event?.payload;
    // Paddle may not have moved the subscription on yet when the webhook is read.
    const trialing = subscription({ status: "trialing", first_billed_at: null }, [item({ trial: "2026-12-20T00:00:00Z" })]);
    const billed = subscription({ first_billed_at: "2026-12-20T00:00:03Z" });
    expect(await paid(trialing)).toMatchObject({ payment_kind: "first" });
    expect(await paid(billed)).toMatchObject({ payment_kind: "first" });
    expect(await paid(billed, { payments: [{ status: "captured" }, { status: "error" }] })).toMatchObject({ payment_kind: "first" });
    const next = { billing_period: { starts_at: "2027-01-20T00:00:00Z", ends_at: "2027-02-20T00:00:00Z" } };
    expect(await paid(billed, next)).toMatchObject({ payment_kind: "renewal" });
  });

  it("a purchase without a subscription names its product, and the buyer is purchased from now (IHO-108)", async () => {
    const lines = { totals: { grand_total: "9900" }, line_items: [{ totals: { total: "400" }, product: { name: "Sticker" } }, { totals: { total: "9500" }, product: { name: "Lifetime" } }] };
    const update = await setup({ subscriptions: [] }).read("transaction.completed", transaction({ subscription_id: null, origin: "web", details: lines }));
    expect(update?.event).toMatchObject({ payload: { amount: 99, plan: "Lifetime", interval: null, interval_count: null, payment_kind: "one_time" } });
    expect(update?.attributes).toMatchObject({ billing_status: "purchased", billing_plan: "Lifetime", billing_mrr: 0, billing_currency: "USD" });
  });

  it("a purchase of someone with a live subscription keeps its billing", async () => {
    const update = await setup().read("transaction.completed", transaction({ subscription_id: null, origin: "web" }));
    expect(update?.attributes).toMatchObject({ billing_status: "active" });
  });

  it("a declined renewal carries what is due and where to pay it", async () => {
    const update = await setup().read("transaction.payment_failed", transaction({ total: "2900", balance: "1900" }));
    expect(update?.event).toEqual({
      name: "payment_failed",
      payload: { ...PRO, amount: 19, amount_formatted: "$19.00", update_url: "https://app.example.com/pay?_ptxn=txn_1" },
    });
    const noPage = await setup().read("transaction.payment_failed", transaction({ balance: "2900", checkout: { url: null } }));
    expect(noPage?.event).toMatchObject({ payload: { amount: 29, update_url: null } });
  });

  it("a card declined while the customer is there starts nothing", async () => {
    expect(await setup().read("transaction.payment_failed", transaction({ subscription_id: null, origin: "web" }))).toBeNull();
    expect(await setup().read("transaction.payment_failed", transaction({ origin: "subscription_payment_method_change" }))).toBeNull();
  });

  it("a refund counts once Paddle approved it, also of an ended subscription", async () => {
    const ended = { sub_1: subscription({ status: "canceled" }) };
    const update = await setup({ subscriptions: [], single: ended }).read("adjustment.updated", refund());
    expect(update?.event).toEqual({ name: "refund_issued", payload: { ...PRO, amount: 10, amount_formatted: "$10.00" } });
    expect(update?.payment).toEqual({ paymentIds: ["txn_1"], at: new Date(NOW) });
    expect((await setup().read("adjustment.created", refund()))?.event?.name).toBe("refund_issued");
    for (const over of [{ status: "pending_approval" }, { status: "rejected" }, { action: "credit" }, { action: "chargeback" }]) {
      expect(await setup().read("adjustment.created", refund(over))).toBeNull();
    }
  });
});

describe("Paddle's API", () => {
  it("is asked at the address of the key's account", async () => {
    const live = setup();
    await live.read("subscription.activated", subscription());
    expect(live.fetch.mock.calls.every(([url]) => url.startsWith("https://api.paddle.com/"))).toBe(true);
    const sandbox = setup();
    await sandbox.read("subscription.activated", subscription(), { apiKey: "pdl_sdbx_apikey_1" });
    expect(sandbox.fetch.mock.calls.every(([url]) => url.startsWith("https://sandbox-api.paddle.com/"))).toBe(true);
  });

  it("refusing is temporary, a record that is not there is not", async () => {
    const read = (status: number) => setup({ fail: { customers: status } }).read("subscription.activated", subscription());
    for (const status of [401, 403, 429, 500]) await expect(read(status)).rejects.toBeInstanceOf(IntegrationApiError);
    await expect(read(404)).rejects.toBeInstanceOf(UnusableWebhookError);
    await expect(setup().read("subscription.activated", subscription(), {})).rejects.toBeInstanceOf(IntegrationApiError);
  });

  it("is not asked about a webhook Senlo has no use for", async () => {
    const { read, fetch, adapter } = setup();
    expect(await read("product.updated", {})).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(adapter.identify({ event_id: "evt_1", event_type: "product.updated", data: {} })).toEqual({ id: "evt_1", type: "product.updated" });
    expect(adapter.identify({ event_type: "product.updated" })).toBeNull();
    expect(adapter.identify(null)).toBeNull();
  });
});

it("every payload has exactly the fields the event registry describes", async () => {
  const trial = subscription({ status: "trialing" });
  const updates = await Promise.all([
    setup().read("subscription.trialing", trial),
    setup().read("subscription.activated", subscription()),
    setup({ known: REMEMBERED }).read("subscription.updated", subscription()),
    setup().read("subscription.canceled", subscription({ status: "canceled" })),
    setup().read("transaction.completed", transaction()),
    setup().read("transaction.payment_failed", transaction()),
    setup().read("adjustment.created", refund()),
  ]);
  for (const update of updates) {
    const { name, payload } = update!.event!;
    expect(Object.keys(payload).sort()).toEqual(BILLING_EVENT_INFO[name as BillingEventType].fields.map((f) => f.name).sort());
  }
});
