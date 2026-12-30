// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { billingMoney, monthlyAmount, purchasedBilling, type BillingAttributes, type BillingStatus, type PaymentKind } from "../../../billing-events";
import type { IntegrationSubscription } from "../../../domain";
import type { PaddleGet } from "./paddleApi";
import type { PaddleCustomer, PaddleItem, PaddleSubscription, PaddleTransaction } from "./types";

/** Of several subscriptions, the one that says most about the customer comes first. */
export const LIVE_STATUSES: readonly BillingStatus[] = ["active", "trialing", "past_due", "paused"];

/** Statuses that bring money, or should. */
const PAYING: readonly BillingStatus[] = ["active", "past_due"];

/** How far Paddle's times of one moment may be apart. */
const SAME_MOMENT_MS = 60 * 60 * 1000;

/** What a subscription costs per period, in the smallest unit of its currency, before discounts; null when unknown. */
export type SubscriptionMinor = (subscription: PaddleSubscription) => Promise<number | null>;

const itemMinor = ({ price, quantity }: PaddleItem) => Number(price.unit_price.amount) * quantity;

/** The plan is the most expensive item; the others are add-ons. */
export function planName(items: readonly PaddleItem[]): string | null {
  const main = [...items].sort((a, b) => itemMinor(b) - itemMinor(a))[0];
  return main?.product?.name ?? main?.price.name ?? null;
}

/** The plan, price and quantity of every item, to tell a change of them from any other. */
export const itemsKey = (items: readonly PaddleItem[]): string =>
  items.map(({ price, quantity }) => `${price.id}:${quantity}`).sort().join();

/**
 * Whether the items' own prices are what this customer pays. Paddle converts
 * a price to the customer's currency, or has another one for their country,
 * and the item does not say so.
 */
const hasOwnPrices = ({ items, currency_code }: PaddleSubscription) =>
  items.every(
    ({ price }) =>
      price.unit_price.currency_code === currency_code &&
      !price.unit_price_overrides?.some((o) => o.unit_price.currency_code === currency_code),
  );

/** Asks Paddle only for the subscriptions whose items do not tell, and once for each. */
export function cachedSubscriptionMinor(get: PaddleGet): SubscriptionMinor {
  const asked = new Map<string, Promise<number | null>>();
  return async (subscription) => {
    if (hasOwnPrices(subscription)) return subscription.items.reduce((sum, item) => sum + itemMinor(item), 0);
    // Nothing recurs any more, so Paddle has no such details.
    if (subscription.status === "canceled") return null;
    let minor = asked.get(subscription.id);
    if (!minor) {
      minor = get<PaddleSubscription>("subscriptions", subscription.id, { include: "recurring_transaction_details" }).then(
        ({ recurring_transaction_details: details }) => (details ? Number(details.totals.subtotal) : null),
      );
      asked.set(subscription.id, minor);
    }
    return minor;
  };
}

async function monthly(subscription: PaddleSubscription, minorOf: SubscriptionMinor): Promise<number> {
  const { amount } = billingMoney(await minorOf(subscription), subscription.currency_code);
  const { interval, frequency } = subscription.billing_cycle;
  return amount === null ? 0 : monthlyAmount(amount, subscription.currency_code, interval, frequency);
}

/**
 * The customer's billing from all the subscriptions they have; null when
 * none is left. A trial brings no revenue yet.
 */
export async function billingOf(
  customer: PaddleCustomer,
  subscriptions: readonly PaddleSubscription[],
  minorOf: SubscriptionMinor,
): Promise<BillingAttributes | null> {
  const live = subscriptions
    .filter((s) => LIVE_STATUSES.includes(s.status))
    .sort(
      (a, b) =>
        LIVE_STATUSES.indexOf(a.status) - LIVE_STATUSES.indexOf(b.status) || Date.parse(b.created_at) - Date.parse(a.created_at),
    );
  const main = live[0];
  if (!main) return null;
  // Revenue in another currency cannot be added.
  const paying = live.filter((s) => PAYING.includes(s.status) && s.currency_code === main.currency_code);
  const mrr = (await Promise.all(paying.map((s) => monthly(s, minorOf)))).reduce((sum, amount) => sum + amount, 0);
  return {
    billing_plan: planName(main.items),
    // Adding amounts in main units leaves 58.980000000000004.
    billing_mrr: monthlyAmount(mrr, main.currency_code, "month"),
    billing_currency: main.currency_code,
    billing_status: main.status,
    billing_customer_since: isoDate(customer.created_at),
  };
}

/** What stays on a contact whose last subscription ended: what they had, and no revenue. */
export function canceledBilling(customer: PaddleCustomer, subscription: PaddleSubscription): BillingAttributes {
  return {
    billing_plan: planName(subscription.items),
    billing_mrr: 0,
    billing_currency: subscription.currency_code,
    billing_status: "canceled",
    billing_customer_since: isoDate(customer.created_at),
  };
}

/** What Senlo keeps of a subscription, to tell later what a change was from. */
export const rememberedOf = (subscription: PaddleSubscription, amountMinor: number | null): IntegrationSubscription => ({
  externalId: subscription.id,
  items: itemsKey(subscription.items),
  plan: planName(subscription.items),
  amountMinor,
  currency: subscription.currency_code,
  changedAt: new Date(subscription.updated_at),
});

export function isoDate(value: string | null | undefined): string | null {
  const time = Date.parse(value ?? "");
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** When the trial ends. A trial that will not go on to a payment has no next billing date. */
export function trialEnd({ next_billed_at, items, current_billing_period }: PaddleSubscription): string | null {
  const ofItems = items.find((item) => item.trial_dates)?.trial_dates?.ends_at;
  return isoDate(next_billed_at ?? ofItems ?? current_billing_period?.ends_at);
}

/**
 * Whether a subscription that became active did so for the first time.
 * Paddle says `activated` also when a debt is paid or a pause ends: by then
 * a later period than the first paid one has begun.
 */
export function isFirstPeriod({ first_billed_at, current_billing_period, items }: PaddleSubscription): boolean {
  const period = Date.parse(current_billing_period?.starts_at ?? "");
  // A paid trial is billed when it starts, so the end of the trial counts too.
  const starts = [first_billed_at, ...items.map((item) => item.trial_dates?.ends_at)]
    .map((value) => Date.parse(value ?? ""))
    .filter((time) => !Number.isNaN(time));
  return Number.isNaN(period) || starts.length === 0 || period <= Math.max(...starts) + SAME_MOMENT_MS;
}

/**
 * What a completed transaction was for. The first payment after a trial is
 * charged by Paddle itself, as a renewal is, so the period it pays for tells
 * them apart. Null for an origin that does not say.
 */
export function paymentKind(transaction: PaddleTransaction, subscription: PaddleSubscription | null): PaymentKind | null {
  switch (transaction.origin) {
    case "web":
    case "api":
      return subscription ? "first" : "one_time";
    case "subscription_charge":
      return "one_time";
    case "subscription_update":
      return "change";
    case "subscription_recurring": {
      const period = transaction.billing_period ?? subscription?.current_billing_period;
      if (subscription && period && isFirstPeriod({ ...subscription, current_billing_period: period })) return "first";
      return transaction.payments?.some(({ status }) => status === "error") ? "recovered" : "renewal";
    }
    default:
      return null;
  }
}

/** A completed payment that no subscription is behind (IHO-108): a lifetime deal, a single product. */
export const isOneTimePurchase = (transaction: PaddleTransaction): boolean =>
  !transaction.subscription_id && !!transaction.customer_id && Number(transaction.details.totals.grand_total) > 0;

/** What a transaction sold: its most expensive line's product. */
export function purchaseName(transaction: PaddleTransaction): string | null {
  const lines = transaction.details.line_items ?? [];
  const main = [...lines].sort((a, b) => Number(b.totals?.total ?? 0) - Number(a.totals?.total ?? 0))[0];
  return main?.product?.name ?? null;
}

/** When a transaction was paid, in milliseconds; 0 when Paddle did not say. */
export const purchasedAt = (transaction: PaddleTransaction): number =>
  Date.parse(transaction.billed_at ?? transaction.created_at ?? "") || 0;

/** When a subscription ended, in milliseconds: compared with a purchase by `laterBilling`. */
export const canceledAt = (subscription: PaddleSubscription): number =>
  Date.parse(subscription.canceled_at ?? subscription.updated_at) || 0;

/** The billing of a customer whose last payment was a one-time purchase. */
export const purchasedOf = (customer: PaddleCustomer, transaction: PaddleTransaction): BillingAttributes =>
  purchasedBilling({ plan: purchaseName(transaction), currency: transaction.currency_code, customerSince: isoDate(customer.created_at) });
