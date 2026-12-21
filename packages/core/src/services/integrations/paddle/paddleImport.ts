// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ImportedCustomer } from "../types";
import { paddleGet, paddleList, type PaddleRequest } from "./paddleApi";
import { billingOf, cachedSubscriptionMinor, canceledBilling, LIVE_STATUSES, rememberedOf } from "./paddleBilling";
import type { PaddleCustomer, PaddleSubscription } from "./types";

/** Customers asked for at a time, by their ids in the address. */
const CUSTOMERS_AT_ONCE = 50;

/**
 * Every customer who has or had a subscription, with their billing as it is
 * now. All subscriptions are read first: one customer's may be on several
 * pages, and Paddle does not list them with their customers.
 */
export async function* paddleCustomers(request: PaddleRequest): AsyncGenerator<ImportedCustomer> {
  const byCustomer = new Map<string, PaddleSubscription[]>();
  const status = [...LIVE_STATUSES, "canceled"].join();
  for await (const subscription of paddleList<PaddleSubscription>(request, "subscriptions", { status })) {
    const subscriptions = byCustomer.get(subscription.customer_id);
    if (subscriptions) subscriptions.push(subscription);
    else byCustomer.set(subscription.customer_id, [subscription]);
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
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
      const attributes = (await billingOf(customer, live, minorOf)) ?? (ended ? canceledBilling(customer, ended) : null);
      if (!attributes) continue;
      yield {
        customer: { email: customer.email ?? null, name: customer.name ?? null },
        attributes,
        subscriptions: await Promise.all(live.map(async (s) => rememberedOf(s, await minorOf(s)))),
      };
    }
  }
}
