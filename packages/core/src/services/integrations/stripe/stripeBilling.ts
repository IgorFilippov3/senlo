// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { billingMoney, monthlyAmount, type BillingAttributes, type BillingPayload, type BillingStatus, type PaymentKind } from "../../../billing-events";
import { IntegrationApiError } from "../types";
import type { StripeGet } from "./stripeApi";
import type { StripeCheckoutSession, StripeCustomer, StripeInvoice, StripeItem, StripeLineItem, StripeList, StripeSubscription } from "./types";

/** The name of a product, by its id. */
export type ProductName = (productId: string) => Promise<string | null>;

/** Of several subscriptions, the one that says most about the customer comes first. The rest of Stripe's statuses are not a subscription yet, or no more. */
const LIVE: Partial<Record<StripeSubscription["status"], BillingStatus>> = {
  active: "active",
  trialing: "trialing",
  past_due: "past_due",
  unpaid: "past_due",
  paused: "paused",
};
const LIVE_ORDER = ["active", "trialing", "past_due", "paused"];

/** Statuses that bring money, or should. */
const PAYING: readonly BillingStatus[] = ["active", "past_due"];

/** What the item costs per its period, in the smallest unit; null when that depends on usage or on tiers. */
function itemMinor({ price, quantity }: StripeItem): number | null {
  if (price.recurring?.usage_type === "metered") return null;
  const unit = price.unit_amount_decimal ?? price.unit_amount;
  return unit === null || unit === undefined ? null : Number(unit) * (quantity ?? 1);
}

/** The plan is the most expensive item; the others are add-ons. */
export function mainItem(items: readonly StripeItem[]): StripeItem | undefined {
  return [...items].sort((a, b) => (itemMinor(b) ?? -1) - (itemMinor(a) ?? -1))[0];
}

/** The subscription's price per period, add-ons of the same period included, before discounts and tax. */
export function subscriptionPrice(items: readonly StripeItem[]): Pick<BillingPayload, "amount" | "amount_formatted" | "currency" | "interval" | "interval_count"> {
  const main = mainItem(items);
  const period = main?.price.recurring;
  const same = items.filter(
    ({ price: { recurring } }) => recurring?.interval === period?.interval && recurring?.interval_count === period?.interval_count,
  );
  const known = same.map(itemMinor).filter((minor) => minor !== null);
  return {
    ...billingMoney(known.length > 0 ? known.reduce((sum, minor) => sum + minor, 0) : null, main?.price.currency),
    interval: period?.interval ?? null,
    interval_count: period?.interval_count ?? null,
  };
}

/** Whether the plan, the price or the quantity differ. Stripe lists `items` as changed on every renewal too, for their dates. */
export function sameItems(a: readonly StripeItem[], b: readonly StripeItem[]): boolean {
  const key = (items: readonly StripeItem[]) =>
    items.map(({ price, quantity }) => `${price.id}:${quantity ?? 1}`).sort().join();
  return key(a) === key(b);
}

function monthly(subscription: StripeSubscription, currency: string): number {
  return subscription.items.data.reduce((sum, item) => {
    const period = item.price.recurring;
    const { amount } = billingMoney(itemMinor(item), item.price.currency);
    if (amount === null || !period || item.price.currency !== currency) return sum;
    return sum + monthlyAmount(amount, currency, period.interval, period.interval_count);
  }, 0);
}

const liveStatus = (s: StripeSubscription) => LIVE[s.status];

/**
 * The customer's billing from all the subscriptions they have; null when
 * they have none that counts. A trial brings no revenue yet.
 */
export async function billingOf(
  customer: StripeCustomer,
  subscriptions: readonly StripeSubscription[],
  productName: ProductName,
): Promise<BillingAttributes | null> {
  const live = subscriptions
    .filter(liveStatus)
    .sort((a, b) => LIVE_ORDER.indexOf(liveStatus(a)!) - LIVE_ORDER.indexOf(liveStatus(b)!) || b.created - a.created);
  const main = live[0];
  if (!main) return null;
  const plan = mainItem(main.items.data);
  const mrr = live.filter((s) => PAYING.includes(liveStatus(s)!)).reduce((sum, s) => sum + monthly(s, main.currency), 0);
  return {
    billing_plan: plan ? await productName(plan.price.product) : null,
    // Adding amounts in main units leaves 58.980000000000004.
    billing_mrr: monthlyAmount(mrr, main.currency, "month"),
    billing_currency: main.currency.toUpperCase(),
    billing_status: liveStatus(main)!,
    billing_customer_since: isoDate(customer.created),
  };
}

export function isoDate(seconds: number | null | undefined): string | null {
  return seconds === null || seconds === undefined ? null : new Date(seconds * 1000).toISOString();
}

/**
 * What a paid invoice was for. The first payment after a trial has the
 * `billing_reason` of a renewal: what tells it is a line that starts when
 * the trial ends. Null for a reason that does not say.
 */
export function paymentKind(invoice: StripeInvoice, subscription: StripeSubscription | null): PaymentKind | null {
  const trialEnd = subscription?.trial_end;
  const afterTrial = !!trialEnd && !!invoice.lines?.data.some(({ period }) => period?.start === trialEnd);
  switch (invoice.billing_reason) {
    case "subscription_create":
      return "first";
    case "subscription_cycle":
      if (afterTrial) return "first";
      return (invoice.attempt_count ?? 0) > 1 ? "recovered" : "renewal";
    case "subscription_update":
      // A trial ended early is an update of the subscription.
      return afterTrial ? "first" : "change";
    case "subscription_threshold":
      // Usage, charged ahead of the renewal once there is enough of it.
      return "renewal";
    case "quote_accept":
      return subscription ? "first" : "one_time";
    case "manual":
      return "one_time";
    default:
      return null;
  }
}

/** What stays on a contact whose last subscription ended: what they had, and no revenue. */
export async function canceledBilling(
  customer: StripeCustomer,
  subscription: StripeSubscription,
  productName: ProductName,
): Promise<BillingAttributes> {
  const plan = mainItem(subscription.items.data);
  return {
    billing_plan: plan ? await productName(plan.price.product) : null,
    billing_mrr: 0,
    billing_currency: subscription.currency.toUpperCase(),
    billing_status: "canceled",
    billing_customer_since: isoDate(customer.created),
  };
}

/** Product names asked for once each. */
export function cachedProductName(get: StripeGet): ProductName {
  const names = new Map<string, Promise<string | null>>();
  return (id) => {
    let name = names.get(id);
    if (!name) {
      name = get<{ name?: string | null }>("products", id).then((product) => product.name ?? null);
      names.set(id, name);
    }
    return name;
  };
}

/**
 * A paid one-time purchase that no invoice tells (IHO-108). With an invoice,
 * and for a subscription, `invoice.paid` tells the same payment. Unpaid: the
 * money is on its way, `async_payment_succeeded` comes with it.
 */
export function isOneTimePurchase(session: StripeCheckoutSession): boolean {
  if (session.mode !== "payment" || session.invoice || session.invoice_creation?.enabled) return false;
  return session.payment_status === "paid" && !!session.amount_total;
}

/** When a subscription ended, or was asked to: compared with a purchase by `laterBilling`. */
export const endedAt = (subscription: StripeSubscription): number =>
  subscription.ended_at ?? subscription.canceled_at ?? subscription.created;

/**
 * What a Checkout session sold: its most expensive line's name. Null when
 * the key may not read sessions (connected before the permission was asked
 * for, IHO-108) or there are no lines: the purchase still counts, unnamed.
 */
export async function purchaseProduct(get: StripeGet, productName: ProductName, sessionId: string): Promise<string | null> {
  try {
    const { data } = await get<StripeList<StripeLineItem>>("checkout/sessions", `${sessionId}/line_items`, { limit: "100" });
    const main = [...data].sort((a, b) => (b.amount_total ?? 0) - (a.amount_total ?? 0))[0];
    if (!main) return null;
    return main.description || (main.price?.product ? await productName(main.price.product) : null);
  } catch (error) {
    if (error instanceof IntegrationApiError && error.notAllowed) return null;
    throw error;
  }
}
