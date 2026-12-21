// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ImportedCustomer } from "../types";
import type { StripeGet } from "./stripeApi";
import { billingOf, canceledBilling, cachedProductName } from "./stripeBilling";
import type { StripeCustomer, StripeList, StripeSubscription } from "./types";

type ListedSubscription = Omit<StripeSubscription, "customer"> & { customer: StripeCustomer | string };

/**
 * Every customer who has or had a subscription, with their billing as it is
 * now. All subscriptions are read first: one customer's may be on several
 * pages. A customer whose only subscriptions were never paid is left out.
 */
export async function* stripeCustomers(get: StripeGet): AsyncGenerator<ImportedCustomer> {
  const byCustomer = new Map<string, { customer: StripeCustomer; subscriptions: StripeSubscription[] }>();
  let after: string | undefined;
  for (;;) {
    const page = await get<StripeList<ListedSubscription>>("subscriptions", undefined, {
      status: "all",
      limit: "100",
      "expand[]": "data.customer",
      ...(after ? { starting_after: after } : {}),
    });
    for (const listed of page.data) {
      const customer = listed.customer;
      if (typeof customer !== "object" || customer.deleted) continue;
      const entry = byCustomer.get(customer.id) ?? { customer, subscriptions: [] };
      entry.subscriptions.push({ ...listed, customer: customer.id });
      byCustomer.set(customer.id, entry);
    }
    const last = page.data.at(-1);
    if (!page.has_more || !last) break;
    after = last.id;
  }

  const productName = cachedProductName(get);
  for (const { customer, subscriptions } of byCustomer.values()) {
    const ended = subscriptions.filter((s) => s.status === "canceled").sort((a, b) => b.created - a.created)[0];
    const attributes =
      (await billingOf(customer, subscriptions, productName)) ?? (ended ? await canceledBilling(customer, ended, productName) : null);
    if (attributes) yield { customer: { email: customer.email ?? null, name: customer.name ?? null }, attributes };
  }
}
