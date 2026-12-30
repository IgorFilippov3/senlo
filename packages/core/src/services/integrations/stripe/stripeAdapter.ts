// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { BILLING_EVENTS_OF, billingMoney, purchasedBilling, type BillingEvent, type BillingPayload } from "../../../billing-events";
import { constantTimeEqual, hmacHex } from "../../../signing";
import { IntegrationApiError, type BillingUpdate, type IntegrationFetch, type IntegrationAdapter } from "../types";
import { stripeGet, stripeRequest, type StripeGet } from "./stripeApi";
import {
  billingOf,
  cachedProductName,
  canceledBilling,
  isOneTimePurchase,
  isoDate,
  mainItem,
  paymentKind,
  purchaseProduct,
  sameItems,
  subscriptionPrice,
  type ProductName,
} from "./stripeBilling";
import { stripeCustomers } from "./stripeImport";
import { connectStripe, disconnectStripe, type StripeConfig } from "./stripeConnection";
import type { StripeCharge, StripeCheckoutSession, StripeCustomer, StripeEvent, StripeInvoice, StripeInvoicePayment, StripeItem, StripeList, StripeSubscription } from "./types";

/** What the webhook endpoint subscribes to. */
export const STRIPE_WEBHOOK_EVENTS = [
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.paused",
  "customer.subscription.trial_will_end",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "charge.refunded",
] as const;
type StripeEventType = (typeof STRIPE_WEBHOOK_EVENTS)[number];

/** How far the signed time may be from the clock, either way. Stripe signs each retry anew. */
export const STRIPE_TOLERANCE_SECONDS = 300;

type Plan = Pick<BillingPayload, "plan" | "interval" | "interval_count">;
const NO_PLAN: Plan = { plan: null, interval: null, interval_count: null };
const provider = "stripe" as const;

const isHandled = (type: string): type is StripeEventType => (STRIPE_WEBHOOK_EVENTS as readonly string[]).includes(type);

export function createStripeAdapter({
  fetch: fetchImpl,
  now = () => Date.now(),
}: { fetch?: IntegrationFetch; now?: () => number } = {}): IntegrationAdapter {
  const requestWith = (apiKey: string) => stripeRequest(apiKey, fetchImpl);

  return {
    provider,
    events: BILLING_EVENTS_OF.stripe,

    connect: async (input, webhookUrl) => ({ ...(await connectStripe(input, webhookUrl, STRIPE_WEBHOOK_EVENTS, requestWith)) }),
    disconnect: (config) => disconnectStripe(config, requestWith),

    /** `rk_live_…wXyZ`: enough to find the key in Stripe's list. */
    describe(config) {
      const { apiKey } = config as StripeConfig;
      return {
        keyHint: apiKey ? `${apiKey.slice(0, 8)}…${apiKey.slice(-4)}` : null,
        testMode: apiKey?.slice(2, 8) === "_test_",
      };
    },

    /** `Stripe-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]`: HMAC-SHA256 of `<t>.<body>`; two while a secret is being rolled. */
    async verify({ rawBody, headers }, config) {
      const { webhookSecret } = config as StripeConfig;
      const header = headers["stripe-signature"];
      if (!webhookSecret || !header) return false;
      const parts = header.split(",").map((part) => part.trim().split("=", 2));
      const timestamp = parts.find(([key]) => key === "t")?.[1] ?? "";
      if (!/^\d+$/.test(timestamp) || Math.abs(now() / 1000 - Number(timestamp)) > STRIPE_TOLERANCE_SECONDS) return false;
      const expected = await hmacHex(`${timestamp}.${rawBody}`, webhookSecret);
      return parts.some(([key, signature]) => key === "v1" && constantTimeEqual(expected, signature ?? ""));
    },

    identify(body) {
      const event = body as Partial<StripeEvent> | null;
      return typeof event?.id === "string" && typeof event.type === "string" && event.data?.object
        ? { id: event.id, type: event.type }
        : null;
    },

    customers(config) {
      const { apiKey } = config as StripeConfig;
      if (!apiKey) throw new IntegrationApiError("There is no Stripe API key. Connect Stripe again.");
      return stripeCustomers(stripeGet(requestWith(apiKey)));
    },

    async read(body, config) {
      const event = body as StripeEvent;
      if (!isHandled(event.type)) return null;
      const { apiKey } = config as StripeConfig;
      if (!apiKey) throw new IntegrationApiError("There is no Stripe API key. Connect Stripe again.");
      return new StripeReader(stripeGet(requestWith(apiKey)), now).read(event.type, event);
    },
  };
}

/** Reads one webhook: each product is asked for once. */
class StripeReader {
  private readonly productName: ProductName;

  constructor(
    private readonly get: StripeGet,
    private readonly now: () => number,
  ) {
    this.productName = cachedProductName(get);
  }

  async read(type: StripeEventType, event: StripeEvent): Promise<BillingUpdate | null> {
    const at = new Date(event.created * 1000);
    switch (type) {
      case "invoice.paid":
      case "invoice.payment_failed":
        return this.invoice(type, event.data.object as StripeInvoice, at);
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        return this.purchase(event.data.object as StripeCheckoutSession, at);
      case "charge.refunded":
        return this.refund(event.data.object as StripeCharge, at, event.data.previous_attributes);
      default:
        return this.subscription(type, event.data.object as StripeSubscription, event.data.previous_attributes);
    }
  }

  private async subscription(
    type: StripeEventType,
    subscription: StripeSubscription,
    previous: Record<string, unknown> = {},
  ): Promise<BillingUpdate> {
    const { customer, subscriptions } = await this.customer(subscription.customer);
    const billing = await billingOf(customer, subscriptions, this.productName);
    const payload = { ...subscriptionPrice(subscription.items.data), plan: await this.planName(subscription.items.data), provider };
    return {
      customer: contactOf(customer),
      event: await this.subscriptionEvent(type, subscription, previous, payload),
      // The last subscription ended: what they had stays on the contact. One
      // that was never paid for (`incomplete`) says nothing.
      attributes:
        billing ??
        (type === "customer.subscription.deleted" ? await canceledBilling(customer, subscription, this.productName) : undefined),
    };
  }

  private async subscriptionEvent(
    type: StripeEventType,
    subscription: StripeSubscription,
    previous: Record<string, unknown>,
    payload: BillingPayload,
  ): Promise<BillingEvent | null> {
    const { status, trial_end } = subscription;
    const started = (): BillingEvent | null => {
      if (status === "trialing") return { name: "trial_started", payload: { ...payload, trial_ends_at: isoDate(trial_end) } };
      return status === "active" ? { name: "subscription_started", payload } : null;
    };

    switch (type) {
      case "customer.subscription.created":
        return started();
      case "customer.subscription.trial_will_end":
        // Also sent when a trial is cut short, at once: then there is nothing left to remind of.
        return status === "trialing" && trial_end && trial_end * 1000 > this.now()
          ? { name: "trial_ending", payload: { ...payload, trial_ends_at: isoDate(trial_end) } }
          : null;
      case "customer.subscription.deleted": {
        const { feedback, reason } = subscription.cancellation_details ?? {};
        return { name: "subscription_canceled", payload: { ...payload, reason: feedback ?? reason ?? null } };
      }
      case "customer.subscription.updated": {
        // Back from `past_due` is no start: `payment_succeeded` tells it.
        if (["trialing", "incomplete", "paused"].includes(previous.status as string)) return started();
        const before = (previous.items as StripeList<StripeItem> | undefined)?.data;
        if (!before || sameItems(before, subscription.items.data)) return null;
        return {
          name: "subscription_updated",
          payload: {
            ...payload,
            previous_plan: await this.planName(before),
            previous_amount: subscriptionPrice(before).amount,
          },
        };
      }
      default:
        return null;
    }
  }

  private async invoice(
    type: "invoice.paid" | "invoice.payment_failed",
    invoice: StripeInvoice,
    at: Date,
  ): Promise<BillingUpdate | null> {
    const paid = type === "invoice.paid";
    // A trial starts with a paid invoice of 0.
    if (paid && invoice.amount_paid <= 0) return null;
    // Declined at checkout: the customer is there and sees it. Nothing has been sold yet.
    if (!paid && invoice.billing_reason === "subscription_create") return null;
    if (!invoice.customer) return null;

    const { customer, subscriptions } = await this.customer(invoice.customer);
    const id = invoice.parent?.subscription_details?.subscription;
    const subscription = id
      ? (subscriptions.find((s) => s.id === id) ?? (await this.get<StripeSubscription>("subscriptions", id)))
      : null;
    let plan = NO_PLAN;
    if (subscription) {
      const { interval, interval_count } = subscriptionPrice(subscription.items.data);
      plan = { plan: await this.planName(subscription.items.data), interval, interval_count };
    }
    const payload = { ...billingMoney(paid ? invoice.amount_paid : invoice.amount_remaining, invoice.currency), ...plan, provider };
    const kind = paid ? paymentKind(invoice, subscription) : null;
    return {
      customer: contactOf(customer),
      event: paid
        ? { name: "payment_succeeded", payload: { ...payload, payment_kind: kind } }
        : { name: "payment_failed", payload: { ...payload, update_url: invoice.hosted_invoice_url ?? null } },
      attributes: (await billingOf(customer, subscriptions, this.productName)) ?? undefined,
      ...(kind === "renewal" ? { renewalBilledAt: new Date(invoice.created * 1000) } : {}),
      ...(paid ? { payment: { paymentIds: [invoice.id], at } } : {}),
    };
  }

  /**
   * A single purchase in Checkout (`isOneTimePurchase`). The product comes
   * from the session's lines. A customer with a live subscription keeps its
   * billing; anyone else is `purchased` now (IHO-108), also after a canceled
   * subscription: this purchase is the later.
   */
  private async purchase(session: StripeCheckoutSession, at: Date): Promise<BillingUpdate | null> {
    if (!isOneTimePurchase(session)) return null;
    const [account, plan] = await Promise.all([
      session.customer ? this.customer(session.customer) : null,
      purchaseProduct(this.get, this.productName, session.id),
    ]);
    // A deleted customer says nothing: the buyer is known by what they typed.
    const customer = account && !account.customer.deleted ? account.customer : null;
    const live = customer ? await billingOf(customer, account!.subscriptions, this.productName) : null;
    return {
      customer: {
        email: customer?.email ?? session.customer_details?.email ?? null,
        name: customer?.name ?? session.customer_details?.name ?? null,
      },
      event: {
        name: "payment_succeeded",
        payload: { ...billingMoney(session.amount_total!, session.currency), ...NO_PLAN, plan, provider, payment_kind: "one_time" },
      },
      attributes:
        live ?? purchasedBilling({ plan, currency: session.currency, customerSince: isoDate(customer?.created ?? session.created) }),
      payment: { paymentIds: session.payment_intent ? [session.payment_intent] : [], at },
    };
  }

  /** A charge does not say which subscription it was for, so there is no plan in the payload. */
  private async refund(charge: StripeCharge, at: Date, previous: Record<string, unknown> = {}): Promise<BillingUpdate> {
    // The charge has the total of its refunds; this one is what was added.
    const before = typeof previous.amount_refunded === "number" ? previous.amount_refunded : 0;
    const customer = charge.customer ? await this.get<StripeCustomer>("customers", charge.customer) : null;
    return {
      customer: {
        email: customer?.email ?? charge.billing_details?.email ?? charge.receipt_email ?? null,
        name: customer?.name ?? charge.billing_details?.name ?? null,
      },
      event: { name: "refund_issued", payload: { ...billingMoney(charge.amount_refunded - before, charge.currency), ...NO_PLAN, provider } },
      payment: { paymentIds: await this.paidWith(charge.payment_intent), at },
    };
  }

  /** The ids `payment` may have had: a single purchase goes by its payment intent, an invoice by its own id. */
  private async paidWith(paymentIntent: string | null | undefined): Promise<string[]> {
    if (!paymentIntent) return [];
    const { data } = await this.get<StripeList<StripeInvoicePayment>>("invoice_payments", undefined, {
      "payment[type]": "payment_intent",
      "payment[payment_intent]": paymentIntent,
      status: "paid",
      limit: "100",
    });
    return [paymentIntent, ...data.map(({ invoice }) => invoice)];
  }

  /** The customer with the subscriptions they have now, canceled ones left out (Stripe's default). */
  private async customer(id: string): Promise<{ customer: StripeCustomer; subscriptions: StripeSubscription[] }> {
    const [customer, { data: subscriptions }] = await Promise.all([
      this.get<StripeCustomer>("customers", id),
      this.get<StripeList<StripeSubscription>>("subscriptions", undefined, { customer: id, limit: "100" }),
    ]);
    return { customer, subscriptions };
  }

  private async planName(items: readonly StripeItem[]): Promise<string | null> {
    const item = mainItem(items);
    return item ? this.productName(item.price.product) : null;
  }
}

const contactOf = (customer: StripeCustomer): BillingUpdate["customer"] => ({
  email: customer.email ?? null,
  name: customer.name ?? null,
});

export const stripeAdapter = createStripeAdapter();
