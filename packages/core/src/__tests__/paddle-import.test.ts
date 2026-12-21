// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { createPaddleAdapter, IntegrationApiError, type ImportedCustomer } from "../services/integrations";

const customer = (id: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@x.co`, name: null, created_at: "2024-01-01T00:00:00Z", ...over });
const subscription = (id: string, customer_id: string, status = "active", over: Record<string, unknown> = {}, product = "Pro") => ({
  id,
  customer_id,
  status,
  currency_code: "USD",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  billing_cycle: { interval: "month", frequency: 1 },
  items: [{ quantity: 1, price: { id: `pri_${product}`, unit_price: { amount: "2900", currency_code: "USD" } }, product: { name: product } }],
  ...over,
});

/** Paddle's lists, subscriptions in pages of two. */
function setup(subscriptions: Array<Record<string, unknown>>, customers: Array<{ id: string }>, status = 200) {
  const fetch = vi.fn(async (url: string, _init: RequestInit) => {
    if (status !== 200) return new Response("{}", { status });
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/customers") {
      const ids = searchParams.get("id")!.split(",");
      return Response.json({ data: customers.filter((c) => ids.includes(c.id)), meta: { pagination: { has_more: false } } });
    }
    const one = pathname.split("/")[2];
    if (one) return Response.json({ data: { ...subscriptions.find((s) => s.id === one), recurring_transaction_details: { totals: { subtotal: "2650" } } } });
    const after = searchParams.get("after");
    const start = after ? subscriptions.findIndex((s) => s.id === after) + 1 : 0;
    const data = subscriptions.slice(start, start + 2);
    const next = `https://api.paddle.com/subscriptions?after=${data.at(-1)?.id}`;
    return Response.json({ data, meta: { pagination: { next, has_more: start + 2 < subscriptions.length } } });
  });
  const waits = vi.fn();
  const adapter = createPaddleAdapter({ fetch, paced: (request) => async (...args) => (waits(), request(...args)) });
  const all = async () => {
    const out: ImportedCustomer[] = [];
    for await (const c of adapter.customers!({ apiKey: "pdl_live_apikey_1" })) out.push(c);
    return out;
  };
  return { fetch, all, waits };
}

describe("importing Paddle's customers", () => {
  it("reads every page and puts a customer's subscriptions together", async () => {
    const { all, fetch, waits } = setup(
      [subscription("sub_1", "ann"), subscription("sub_2", "bob", "trialing"), subscription("sub_3", "ann", "active", { created_at: "2025-01-01T00:00:00Z" }, "Basic")],
      [customer("ann"), customer("bob")],
    );
    expect(await all()).toEqual([
      {
        customer: { email: "ann@x.co", name: null },
        attributes: { billing_plan: "Pro", billing_mrr: 58, billing_currency: "USD", billing_status: "active", billing_customer_since: "2024-01-01T00:00:00.000Z" },
        subscriptions: [expect.objectContaining({ externalId: "sub_1", plan: "Pro", amountMinor: 2900 }), expect.objectContaining({ externalId: "sub_3" })],
      },
      expect.objectContaining({ customer: { email: "bob@x.co", name: null }, attributes: expect.objectContaining({ billing_status: "trialing", billing_mrr: 0 }) }),
    ]);
    const [first, second, people] = fetch.mock.calls.map(([url]) => new URL(url).searchParams);
    expect(first!.get("status")).toBe("active,trialing,past_due,paused,canceled");
    expect(second!.get("after")).toBe("sub_2");
    // Archived customers may still pay.
    expect(people!.get("status")).toBe("active,archived");
    expect(waits).toHaveBeenCalledTimes(fetch.mock.calls.length);
  });

  it("keeps a former customer as canceled with their last plan, and has nothing to remember of them", async () => {
    const { all } = setup(
      [subscription("sub_1", "old", "canceled", {}, "Basic"), subscription("sub_2", "old", "canceled", { created_at: "2025-01-01T00:00:00Z" })],
      [customer("old", { email: null })],
    );
    expect(await all()).toEqual([
      { customer: { email: null, name: null }, attributes: expect.objectContaining({ billing_status: "canceled", billing_plan: "Basic", billing_mrr: 0 }), subscriptions: [] },
    ]);
  });

  it("asks for the price of who pays in another currency, once", async () => {
    const { all, fetch } = setup([subscription("sub_1", "ann", "active", { currency_code: "EUR" })], [customer("ann")]);
    expect((await all())[0]).toMatchObject({ attributes: { billing_mrr: 26.5, billing_currency: "EUR" }, subscriptions: [{ amountMinor: 2650, currency: "EUR" }] });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("asks for customers fifty at a time", async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `c${i}`);
    const { all, fetch } = setup(ids.map((id) => subscription(`sub_${id}`, id)), ids.map((id) => customer(id)));
    expect(await all()).toHaveLength(60);
    expect(fetch.mock.calls.filter(([url]) => url.includes("/customers"))).toHaveLength(2);
  });

  it("says when Paddle's limit stopped it", async () => {
    const error = await setup([], [], 429).all().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IntegrationApiError);
    expect((error as Error).message).toContain("limits how often");
  });
});
