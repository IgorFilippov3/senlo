// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { laterBilling } from "../../../billing-events";
import { IntegrationApiError, type ImportedCustomer } from "../types";
import { paddleGet, paddleList, type PaddleRequest } from "./paddleApi";
import {
  billingOf,
  cachedSubscriptionMinor,
  canceledAt,
  canceledBilling,
  isOneTimePurchase,
  LIVE_STATUSES,
  purchasedAt,
  purchasedOf,
  rememberedOf,
} from "./paddleBilling";
import type { PaddleCustomer, PaddleSubscription, PaddleTransaction } from "./types";

/** Customers asked for at a time, by their ids in the address. */
const CUSTOMERS_AT_ONCE = 50;

/**
 * Every customer who has or had a subscription, or paid for a one-time
 * purchase (IHO-108), with their billing as it is now. All subscriptions and
 * completed transactions are read first: one customer's may be on several
 * pages, and Paddle does not list them with their customers. A live
 * subscription tells the billing; otherwise the later of the last canceled
 * subscription and the last purchase (`laterBilling`).
 */
export async function* paddleCustomers(request: PaddleRequest): AsyncGenerator<ImportedCustomer> {
  const byCustomer = new Map<string, PaddleSubscription[]>();
  const status = [...LIVE_STATUSES, "canceled"].join();
  for await (const subscription of paddleList<PaddleSubscription>(request, "subscriptions", { status })) {
    const subscriptions = byCustomer.get(subscription.customer_id);
    if (subscriptions) subscriptions.push(subscription);
    else byCustomer.set(subscription.customer_id, [subscription]);
  }
  const lastPurchase = new Map<string, PaddleTransaction>();
  for await (const transaction of completedTransactions(request)) {
    if (!isOneTimePurchase(transaction)) continue;
    const id = transaction.customer_id!;
    const last = lastPurchase.get(id);
    if (!last || purchasedAt(transaction) > purchasedAt(last)) lastPurchase.set(id, transaction);
    if (!byCustomer.has(id)) byCustomer.set(id, []);
  }

  const minorOf = cachedSubscriptionMinor(paddleGet(request));
  const ids = [...byCustomer.keys()];
  for (let i = 0; i < ids.length; i += CUSTOMERS_AT_ONCE) {
    const params = { id: ids.slice(i, i + CUSTOMERS_AT_ONCE).join(), status: "active,archived" };
    for await (const customer of paddleList<PaddleCustomer>(request, "customers", params)) {
      const subscriptions = byCustomer.get(customer.id) ?? [];
      const live = subscriptions.filter((s) => s.status !== "canceled");
      const ended = subscriptions
        .filter((s) => s.status === "canceled")
        .sort((a, b) => canceledAt(b) - canceledAt(a) || Date.parse(b.created_at) - Date.parse(a.created_at))[0];
      const purchase = lastPurchase.get(customer.id);
      const attributes =
        (await billingOf(customer, live, minorOf)) ??
        laterBilling(
          ended ? { attributes: canceledBilling(customer, ended), at: canceledAt(ended) } : null,
          purchase ? { attributes: purchasedOf(customer, purchase), at: purchasedAt(purchase) } : null,
        );
      if (!attributes) continue;
      yield {
        customer: { email: customer.email ?? null, name: customer.name ?? null },
        attributes,
        subscriptions: await Promise.all(live.map(async (s) => rememberedOf(s, await minorOf(s)))),
      };
    }
  }
}

/**
 * The completed transactions. A key made before Senlo asked for
 * Transactions: Read (IHO-108) may not list them: the subscribers still come
 * in, the one-time buyers with the next connection.
 */
async function* completedTransactions(request: PaddleRequest): AsyncGenerator<PaddleTransaction> {
  try {
    yield* paddleList<PaddleTransaction>(request, "transactions", { status: "completed" });
  } catch (error) {
    if (!(error instanceof IntegrationApiError && error.notAllowed)) throw error;
  }
}
