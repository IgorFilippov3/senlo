// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { laterBilling, purchasedBilling, type BillingAttributes } from "../../../billing-events";
import { IntegrationApiError, type ImportedCustomer } from "../types";
import type { StripeGet } from "./stripeApi";
import { billingOf, canceledBilling, cachedProductName, endedAt, isOneTimePurchase, isoDate, purchaseProduct } from "./stripeBilling";
import type { StripeCheckoutSession, StripeCustomer, StripeList, StripeSubscription } from "./types";

type ListedSubscription = Omit<StripeSubscription, "customer"> & { customer: StripeCustomer | string };
type ListedSession = Omit<StripeCheckoutSession, "customer"> & { customer?: StripeCustomer | string | null };

/** Who bought, as the import gathers them: a Stripe customer, or a guest of Checkout known by email. */
interface Buyer {
  customer: StripeCustomer | null;
  email: string | null;
  name: string | null;
  subscriptions: StripeSubscription[];
  /** The latest paid one-time purchase, and when the first one was (a guest's "customer since"). */
  lastPurchase: StripeCheckoutSession | null;
  firstPurchaseAt: number | null;
}

const emailKey = (email: string | null | undefined) => (email ? email.trim().toLowerCase() : null);

/** Every item of a list, page after page (`starting_after` the last id). */
async function* pages<T extends { id: string }>(get: StripeGet, resource: "subscriptions" | "checkout/sessions", params: Record<string, string>) {
  let after: string | undefined;
  for (;;) {
    const page = await get<StripeList<T>>(resource, undefined, { ...params, limit: "100", ...(after ? { starting_after: after } : {}) });
    yield* page.data;
    const last = page.data.at(-1);
    if (!page.has_more || !last) return;
    after = last.id;
  }
}

/**
 * Every customer who has or had a subscription, or paid for a one-time
 * purchase in Checkout (IHO-108), with their billing as it is now. All
 * subscriptions and sessions are read first: one customer's may be on
 * several pages. A guest of Checkout (no Stripe customer) joins the
 * customer with the same email, if there is one. A live subscription tells
 * the billing; otherwise the later of the last ended subscription and the
 * last purchase (`laterBilling`). A customer whose only subscriptions were
 * never paid is left out.
 */
export async function* stripeCustomers(get: StripeGet): AsyncGenerator<ImportedCustomer> {
  const byCustomer = new Map<string, Buyer>();
  const byEmail = new Map<string, Buyer>();
  const buyerOf = (customer: StripeCustomer): Buyer => {
    let buyer = byCustomer.get(customer.id);
    if (!buyer) {
      buyer = { customer, email: customer.email ?? null, name: customer.name ?? null, subscriptions: [], lastPurchase: null, firstPurchaseAt: null };
      byCustomer.set(customer.id, buyer);
      const key = emailKey(customer.email);
      if (key && !byEmail.has(key)) byEmail.set(key, buyer);
    }
    return buyer;
  };

  for await (const listed of pages<ListedSubscription>(get, "subscriptions", { status: "all", "expand[]": "data.customer" })) {
    const customer = listed.customer;
    if (typeof customer !== "object" || customer.deleted) continue;
    buyerOf(customer).subscriptions.push({ ...listed, customer: customer.id });
  }

  for await (const listed of oneTimeSessions(get)) {
    const session = { ...listed, customer: typeof listed.customer === "object" ? (listed.customer?.id ?? null) : (listed.customer ?? null) };
    if (!isOneTimePurchase(session)) continue;
    let buyer: Buyer | undefined;
    if (typeof listed.customer === "object" && listed.customer && !listed.customer.deleted) buyer = buyerOf(listed.customer);
    else {
      const key = emailKey(session.customer_details?.email);
      if (!key) continue;
      buyer = byEmail.get(key);
      if (!buyer) {
        buyer = { customer: null, email: session.customer_details?.email ?? null, name: session.customer_details?.name ?? null, subscriptions: [], lastPurchase: null, firstPurchaseAt: null };
        byEmail.set(key, buyer);
      }
    }
    if (!buyer.lastPurchase || session.created > buyer.lastPurchase.created) buyer.lastPurchase = session;
    if (buyer.firstPurchaseAt === null || session.created < buyer.firstPurchaseAt) buyer.firstPurchaseAt = session.created;
  }

  const productName = cachedProductName(get);
  const buyers = new Set([...byCustomer.values(), ...byEmail.values()]);
  for (const buyer of buyers) {
    const attributes = await billingNow(get, buyer, productName);
    if (attributes) yield { customer: { email: buyer.email, name: buyer.name }, attributes };
  }
}

/**
 * The paid Checkout sessions. A key connected before Senlo asked for
 * Checkout Sessions: Read (IHO-108) may not list them: the subscribers still
 * come in, the one-time buyers with the next connection.
 */
async function* oneTimeSessions(get: StripeGet): AsyncGenerator<ListedSession> {
  try {
    yield* pages<ListedSession>(get, "checkout/sessions", { status: "complete", "expand[]": "data.customer" });
  } catch (error) {
    if (!(error instanceof IntegrationApiError && error.notAllowed)) throw error;
  }
}

async function billingNow(get: StripeGet, buyer: Buyer, productName: ReturnType<typeof cachedProductName>): Promise<BillingAttributes | null> {
  const { customer, subscriptions, lastPurchase, firstPurchaseAt } = buyer;
  const live = customer ? await billingOf(customer, subscriptions, productName) : null;
  if (live) return live;

  const ended = subscriptions.filter((s) => s.status === "canceled").sort((a, b) => endedAt(b) - endedAt(a))[0];
  const canceled = ended && customer ? { attributes: await canceledBilling(customer, ended, productName), at: endedAt(ended) } : null;
  const purchased = lastPurchase
    ? {
        attributes: purchasedBilling({
          plan: await purchaseProduct(get, productName, lastPurchase.id),
          currency: lastPurchase.currency,
          customerSince: isoDate(customer?.created ?? firstPurchaseAt ?? lastPurchase.created),
        }),
        at: lastPurchase.created,
      }
    : null;
  return laterBilling(canceled, purchased);
}
