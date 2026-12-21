// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { createStripeAdapter, type ImportedCustomer } from "../services/integrations";

const at = (iso: string) => Date.parse(iso) / 1000;
const customer = (id: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@x.co`, name: null, created: at("2024-01-01T00:00:00Z"), ...over });
const subscription = (id: string, owner: unknown, status: string, created = 1, product = "prod_pro") => ({
  id,
  customer: owner,
  status,
  currency: "usd",
  created,
  items: { data: [{ quantity: 1, price: { id: `price_${product}`, product, currency: "usd", unit_amount: 2900, recurring: { interval: "month", interval_count: 1 } } }] },
});

/** Stripe's list of subscriptions in pages of two, newest first. */
function setup(subscriptions: unknown[]) {
  const fetch = vi.fn(async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.startsWith("/v1/products/")) return Response.json({ name: pathname.endsWith("prod_pro") ? "Pro" : "Basic" });
    const after = searchParams.get("starting_after");
    const start = after ? subscriptions.findIndex((s) => (s as { id: string }).id === after) + 1 : 0;
    return Response.json({ data: subscriptions.slice(start, start + 2), has_more: start + 2 < subscriptions.length });
  });
  const adapter = createStripeAdapter({ fetch });
  const all = async () => {
    const out: ImportedCustomer[] = [];
    for await (const c of adapter.customers!({ apiKey: "rk_test_1" })) out.push(c);
    return out;
  };
  return { fetch, all };
}

describe("importing Stripe's customers", () => {
  it("reads every page and puts a customer's subscriptions together", async () => {
    const ann = customer("ann");
    const { all, fetch } = setup([
      subscription("sub_1", ann, "active", 3),
      subscription("sub_2", customer("bob"), "trialing", 2),
      subscription("sub_3", ann, "active", 1, "prod_basic"),
    ]);
    const customers = await all();
    expect(customers).toEqual([
      {
        customer: { email: "ann@x.co", name: null },
        attributes: { billing_plan: "Pro", billing_mrr: 58, billing_currency: "USD", billing_status: "active", billing_customer_since: "2024-01-01T00:00:00.000Z" },
      },
      expect.objectContaining({ customer: { email: "bob@x.co", name: null }, attributes: expect.objectContaining({ billing_status: "trialing", billing_mrr: 0 }) }),
    ]);
    const listed = fetch.mock.calls.map(([url]) => url as string).filter((url) => url.includes("/subscriptions"));
    expect(listed).toHaveLength(2);
    expect(new URL(listed[0]!).searchParams.get("status")).toBe("all");
    expect(new URL(listed[0]!).searchParams.get("expand[]")).toBe("data.customer");
    expect(new URL(listed[1]!).searchParams.get("starting_after")).toBe("sub_2");
  });

  it("keeps a former customer as canceled with their last plan, and leaves out who never paid or was deleted", async () => {
    const { all } = setup([
      subscription("sub_1", customer("old"), "canceled", 2, "prod_basic"),
      subscription("sub_2", customer("old"), "canceled", 1),
      subscription("sub_3", customer("never"), "incomplete_expired"),
      subscription("sub_4", { id: "gone", deleted: true }, "active"),
      subscription("sub_5", "cus_not_expanded", "active"),
    ]);
    expect(await all()).toEqual([
      expect.objectContaining({
        customer: { email: "old@x.co", name: null },
        attributes: expect.objectContaining({ billing_status: "canceled", billing_plan: "Basic", billing_mrr: 0 }),
      }),
    ]);
  });

  it("passes a customer without an email on, for the import to count", async () => {
    const { all } = setup([subscription("sub_1", customer("x", { email: null }), "active")]);
    expect((await all())[0]!.customer).toEqual({ email: null, name: null });
  });
});
