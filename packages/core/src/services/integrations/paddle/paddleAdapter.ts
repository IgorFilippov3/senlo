// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { BILLING_EVENTS_OF, billingMoney, type BillingAttributes, type BillingEvent, type BillingPayload } from "../../../billing-events";
import type { IntegrationSubscription } from "../../../domain";
import { constantTimeEqual, hmacHex } from "../../../signing";
import { IntegrationApiError, type BillingUpdate, type IntegrationFetch, type IntegrationAdapter, type KnownSubscription } from "../types";
import { createPacer, isSandboxKey, PADDLE_LONG_TIMEOUT_MS, paddleGet, paddleRequest, type PaddleGet } from "./paddleApi";
import {
  billingOf,
  cachedSubscriptionMinor,
  canceledBilling,
  isFirstPeriod,
  isOneTimePurchase,
  itemsKey,
  LIVE_STATUSES,
  paymentKind,
  planName,
  purchasedOf,
  purchaseName,
  rememberedOf,
  trialEnd,
  type SubscriptionMinor,
} from "./paddleBilling";
import { connectPaddle, disconnectPaddle, type PaddleConfig } from "./paddleConnection";
import { paddleCustomers } from "./paddleImport";
import type { PaddleAdjustment, PaddleCustomer, PaddleEvent, PaddleSubscription, PaddleTransaction } from "./types";

/**
 * What the notification destination subscribes to. `subscription.updated`
 * comes with every change of status too, `past_due` and `paused` included.
 */
export const PADDLE_WEBHOOK_EVENTS = [
  "subscription.trialing",
  "subscription.activated",
  "subscription.updated",
  "subscription.canceled",
  "transaction.completed",
  "transaction.payment_failed",
  "adjustment.created",
  "adjustment.updated",
] as const;
type PaddleEventType = (typeof PADDLE_WEBHOOK_EVENTS)[number];

/** How far the signed time may be from the clock, either way. */
export const PADDLE_TOLERANCE_SECONDS = 300;

type Plan = Pick<BillingPayload, "plan" | "interval" | "interval_count">;
const NO_PLAN: Plan = { plan: null, interval: null, interval_count: null };
const provider = "paddle" as const;

const isHandled = (type: string): type is PaddleEventType => (PADDLE_WEBHOOK_EVENTS as readonly string[]).includes(type);

export function createPaddleAdapter({
  fetch: fetchImpl,
  now = () => Date.now(),
  paced = createPacer(),
}: { fetch?: IntegrationFetch; now?: () => number; paced?: ReturnType<typeof createPacer> } = {}): IntegrationAdapter {
  const requestWith = (apiKey: string) => paddleRequest(apiKey, fetchImpl, PADDLE_LONG_TIMEOUT_MS);

  return {
    provider,
    // Paddle does not tell that a trial is about to end. An automation can
    // wait for the date in `trial_started`; asking Paddle for the trials
    // every hour would use up the limit of requests all workspaces share.
    events: BILLING_EVENTS_OF.paddle,

    connect: async (input, webhookUrl) => ({ ...(await connectPaddle(input, webhookUrl, PADDLE_WEBHOOK_EVENTS, requestWith)) }),
    disconnect: (config) => disconnectPaddle(config, requestWith),

    /** `pdl_live_…wXyZ`: enough to find the key in Paddle's list. */
    describe(config) {
      const { apiKey } = config as PaddleConfig;
      return {
        keyHint: apiKey ? `${apiKey.slice(0, 9)}…${apiKey.slice(-4)}` : null,
        testMode: !!apiKey && isSandboxKey(apiKey),
      };
    },

    customers: (config) => paddleCustomers(paced(requestWith(keyOf(config)))),

    /** `Paddle-Signature: ts=<unix seconds>;h1=<hex>[;h1=<hex>]`: HMAC-SHA256 of `<ts>:<body>`; several while a secret is being replaced. */
    async verify({ rawBody, headers }, config) {
      const { webhookSecret } = config as PaddleConfig;
      const header = headers["paddle-signature"];
      if (!webhookSecret || !header) return false;
      const parts = header.split(";").map((part) => part.trim().split("=", 2));
      const timestamp = parts.find(([key]) => key === "ts")?.[1] ?? "";
      if (!/^\d+$/.test(timestamp) || Math.abs(now() / 1000 - Number(timestamp)) > PADDLE_TOLERANCE_SECONDS) return false;
      const expected = await hmacHex(`${timestamp}:${rawBody}`, webhookSecret);
      return parts.some(([key, signature]) => key === "h1" && constantTimeEqual(expected, signature ?? ""));
    },

    identify(body) {
      const event = body as Partial<PaddleEvent> | null;
      return typeof event?.event_id === "string" && typeof event.event_type === "string" && event.data
        ? { id: event.event_id, type: event.event_type }
        : null;
    },

    async read(body, config, known) {
      const event = body as PaddleEvent;
      if (!isHandled(event.event_type)) return null;
      return new PaddleReader(paddleGet(paddleRequest(keyOf(config), fetchImpl)), known).read(event.event_type, event.data, new Date(event.occurred_at));
    },
  };
}

function keyOf(config: Record<string, unknown>): string {
  const { apiKey } = config as PaddleConfig;
  if (!apiKey) throw new IntegrationApiError("There is no Paddle API key. Connect Paddle again.");
  return apiKey;
}

/** Reads one webhook: each price is asked for once. */
class PaddleReader {
  private readonly minorOf: SubscriptionMinor;

  constructor(
    private readonly get: PaddleGet,
    private readonly known: KnownSubscription,
  ) {
    this.minorOf = cachedSubscriptionMinor(get);
  }

  async read(type: PaddleEventType, data: unknown, at: Date): Promise<BillingUpdate | null> {
    switch (type) {
      case "transaction.completed":
        return this.paid(data as PaddleTransaction, at);
      case "transaction.payment_failed":
        return this.declined(data as PaddleTransaction);
      case "adjustment.created":
      case "adjustment.updated":
        return this.refund(data as PaddleAdjustment, at);
      default:
        return this.subscription(type, data as PaddleSubscription);
    }
  }

  private async subscription(type: PaddleEventType, subscription: PaddleSubscription): Promise<BillingUpdate> {
    const [{ customer, subscriptions }, before, ownMinor] = await Promise.all([
      this.customer(subscription.customer_id),
      this.known(subscription.id),
      this.minorOf(subscription),
    ]);
    // Paddle no longer tells the price of an ended one.
    const amountMinor = ownMinor ?? (before?.items === itemsKey(subscription.items) ? before.amountMinor : null);
    const now = rememberedOf(subscription, amountMinor);
    const payload: BillingPayload = { ...billingMoney(amountMinor, subscription.currency_code), ...planOf(subscription), provider };
    return {
      customer: contactOf(customer),
      ...subscriptionEvent(type, subscription, payload, before, now),
      attributes:
        (await billingOf(customer, subscriptions, this.minorOf)) ??
        (subscription.status === "canceled" ? canceledBilling(customer, subscription) : undefined),
      subscription: now,
    };
  }

  private async paid(transaction: PaddleTransaction, at: Date): Promise<BillingUpdate | null> {
    const { grand_total } = transaction.details.totals;
    // A trial starts with a transaction of 0, and so does a change of the card.
    if (!(Number(grand_total) > 0)) return null;
    const update = await this.money(
      transaction,
      grand_total,
      (payload, subscription) => ({
        name: "payment_succeeded",
        payload: {
          ...payload,
          // A one-time purchase names its product; a subscription's payment names its plan (`money`).
          ...(subscription ? {} : { plan: purchaseName(transaction) }),
          payment_kind: paymentKind(transaction, subscription),
        },
      }),
      // IHO-108: with no live subscription, who bought once is purchased from now, also after a canceled one.
      (customer) => (isOneTimePurchase(transaction) ? purchasedOf(customer, transaction) : undefined),
    );
    return update && { ...update, payment: { paymentIds: [transaction.id], at } };
  }

  private async declined(transaction: PaddleTransaction): Promise<BillingUpdate | null> {
    // Declined at checkout: the customer is there and sees it. A purchase has no subscription until it is paid.
    if (!transaction.subscription_id || transaction.origin === "subscription_payment_method_change") return null;
    const { balance, grand_total } = transaction.details.totals;
    return this.money(transaction, Number(balance) > 0 ? balance! : grand_total, (payload) => ({
      name: "payment_failed",
      payload: { ...payload, update_url: transaction.checkout?.url ?? null },
    }));
  }

  /** Paddle approves most refunds later: until then no money goes back, and it may refuse. */
  private async refund(adjustment: PaddleAdjustment, at: Date): Promise<BillingUpdate | null> {
    if (adjustment.action !== "refund" || adjustment.status !== "approved") return null;
    const update = await this.money(adjustment, adjustment.totals.total, (payload) => ({ name: "refund_issued", payload }));
    return update && { ...update, payment: { paymentIds: [adjustment.transaction_id], at } };
  }

  private async money(
    { customer_id, subscription_id, currency_code }: Pick<PaddleTransaction, "customer_id" | "subscription_id" | "currency_code">,
    minor: string,
    event: (payload: BillingPayload, subscription: PaddleSubscription | null) => BillingEvent,
    /** The billing when the customer has no live subscription; none by default (the contact keeps what it has). */
    withoutLive: (customer: PaddleCustomer) => BillingAttributes | undefined = () => undefined,
  ): Promise<BillingUpdate | null> {
    if (!customer_id) return null;
    const { customer, subscriptions } = await this.customer(customer_id);
    const subscription = subscription_id
      ? (subscriptions.find((s) => s.id === subscription_id) ?? (await this.get<PaddleSubscription>("subscriptions", subscription_id)))
      : null;
    return {
      customer: contactOf(customer),
      event: event(
        { ...billingMoney(minor, currency_code), ...(subscription ? planOf(subscription) : NO_PLAN), provider },
        subscription,
      ),
      attributes: (await billingOf(customer, subscriptions, this.minorOf)) ?? withoutLive(customer),
    };
  }

  /** The customer with the subscriptions they have now, canceled ones left out. */
  private async customer(id: string): Promise<{ customer: PaddleCustomer; subscriptions: PaddleSubscription[] }> {
    const [customer, subscriptions] = await Promise.all([
      this.get<PaddleCustomer>("customers", id),
      this.get<PaddleSubscription[]>("subscriptions", undefined, { customer_id: id, status: LIVE_STATUSES.join(), per_page: "200" }),
    ]);
    return { customer, subscriptions };
  }
}

function subscriptionEvent(
  type: PaddleEventType,
  subscription: PaddleSubscription,
  payload: BillingPayload,
  before: IntegrationSubscription | null,
  now: IntegrationSubscription,
): Pick<BillingUpdate, "event" | "eventKey"> {
  switch (type) {
    case "subscription.trialing":
      return { event: { name: "trial_started", payload: { ...payload, trial_ends_at: trialEnd(subscription) } } };
    case "subscription.activated":
      return { event: isFirstPeriod(subscription) ? { name: "subscription_started", payload } : null };
    case "subscription.canceled":
      // Paddle does not say why.
      return { event: { name: "subscription_canceled", payload: { ...payload, reason: null } } };
    case "subscription.updated":
      // Seen for the first time, or late: there is nothing to compare with.
      if (!before || before.changedAt > now.changedAt || before.items === now.items) return { event: null };
      return {
        event: {
          name: "subscription_updated",
          payload: {
            ...payload,
            previous_plan: before.plan,
            previous_amount: billingMoney(before.amountMinor, before.currency).amount,
          },
        },
        // Paddle may send several updates for one change, at once.
        eventKey: `${now.externalId}:after:${before.changedAt.toISOString()}`,
      };
    default:
      return { event: null };
  }
}

const planOf = ({ items, billing_cycle }: PaddleSubscription): Plan => ({
  plan: planName(items),
  interval: billing_cycle.interval,
  interval_count: billing_cycle.frequency,
});

const contactOf = (customer: PaddleCustomer): BillingUpdate["customer"] => ({
  email: customer.email ?? null,
  name: customer.name ?? null,
});

export const paddleAdapter = createPaddleAdapter();
