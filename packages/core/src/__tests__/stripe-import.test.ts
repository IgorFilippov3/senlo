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

const purchase = (id: string, owner: unknown, created: number, over: Record<string, unknown> = {}) => ({
  id,
  created,
  status: "complete",
  mode: "payment",
  payment_status: "paid",
  customer: owner,
  customer_details: { email: "guest@x.co", name: "Guest" },
  currency: "usd",
  amount_total: 9900,
  invoice: null,
  invoice_creation: { enabled: false },
  ...over,
});

/** Stripe's lists of subscriptions and of Checkout sessions in pages of two, newest first. */
function setup(subscriptions: unknown[], sessions: unknown[] = [], sessionsStatus = 200) {
  const fetch = vi.fn(async (url: string) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/v1/checkout/sessions" && sessionsStatus !== 200) return new Response("{}", { status: sessionsStatus });
    if (pathname.startsWith("/v1/products/")) return Response.json({ name: pathname.endsWith("prod_pro") ? "Pro" : "Basic" });
    if (pathname.endsWith("/line_items")) return Response.json({ data: [{ description: `Bought in ${pathname.split("/")[4]}`, amount_total: 9900 }] });
    const list = pathname === "/v1/checkout/sessions" ? sessions : subscriptions;
    const after = searchParams.get("starting_after");
    const start = after ? list.findIndex((s) => (s as { id: string }).id === after) + 1 : 0;
    return Response.json({ data: list.slice(start, start + 2), has_more: start + 2 < list.length });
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

  describe("one-time purchases (IHO-108)", () => {
    it("brings in who only bought once, as purchased with their last product", async () => {
      const { all, fetch } = setup([], [purchase("cs_2", customer("ann"), 20), purchase("cs_1", customer("ann"), 10)]);
      expect(await all()).toEqual([
        {
          customer: { email: "ann@x.co", name: null },
          attributes: { billing_plan: "Bought in cs_2", billing_mrr: 0, billing_currency: "USD", billing_status: "purchased", billing_customer_since: "2024-01-01T00:00:00.000Z" },
        },
      ]);
      const listed = fetch.mock.calls.map(([url]) => new URL(url as string)).find((url) => url.pathname === "/v1/checkout/sessions")!;
      expect(listed.searchParams.get("status")).toBe("complete");
      expect(listed.searchParams.get("expand[]")).toBe("data.customer");
    });

    it("a live subscription wins over a purchase", async () => {
      const ann = customer("ann");
      const { all } = setup([subscription("sub_1", ann, "active", 1)], [purchase("cs_1", ann, 50)]);
      expect((await all())[0]!.attributes).toMatchObject({ billing_status: "active", billing_plan: "Pro" });
    });

    it("between a canceled subscription and a purchase the later wins", async () => {
      const bought = setup([{ ...subscription("sub_1", customer("ann"), "canceled", 1), ended_at: 10 }], [purchase("cs_1", customer("ann"), 20)]);
      expect((await bought.all())[0]!.attributes).toMatchObject({ billing_status: "purchased" });
      const left = setup([{ ...subscription("sub_1", customer("ann"), "canceled", 1), ended_at: 30 }], [purchase("cs_1", customer("ann"), 20)]);
      expect((await left.all())[0]!.attributes).toMatchObject({ billing_status: "canceled", billing_plan: "Pro" });
    });

    it("a guest joins the customer with the same email, or comes in by the email they typed", async () => {
      const { all } = setup(
        [subscription("sub_1", customer("ann"), "active", 1)],
        [
          purchase("cs_1", null, 20, { customer_details: { email: "ANN@x.co", name: "Ann" } }),
          purchase("cs_2", null, 30),
          purchase("cs_3", null, 10),
        ],
      );
      const customers = await all();
      expect(customers).toHaveLength(2);
      expect(customers[0]).toMatchObject({ customer: { email: "ann@x.co" }, attributes: { billing_status: "active" } });
      expect(customers[1]).toEqual({
        customer: { email: "guest@x.co", name: "Guest" },
        attributes: expect.objectContaining({ billing_status: "purchased", billing_plan: "Bought in cs_2", billing_customer_since: "1970-01-01T00:00:10.000Z" }),
      });
    });

    it("still brings in the subscribers when the key may not read sessions; other errors stop it", async () => {
      const allowed = setup([subscription("sub_1", customer("ann"), "active")], [], 403);
      expect(await allowed.all()).toEqual([expect.objectContaining({ customer: { email: "ann@x.co", name: null } })]);
      const down = setup([subscription("sub_1", customer("ann"), "active")], [], 500);
      await expect(down.all()).rejects.toThrow("error (500)");
    });

    it("leaves out sessions that paid nothing, are not complete, or have an invoice", async () => {
      const { all } = setup(
        [],
        [
          purchase("cs_1", customer("a"), 1, { payment_status: "unpaid" }),
          purchase("cs_2", customer("b"), 1, { invoice: "in_1" }),
          purchase("cs_3", customer("c"), 1, { mode: "subscription" }),
          purchase("cs_4", customer("d"), 1, { amount_total: 0 }),
        ],
      );
      expect(await all()).toEqual([]);
    });
  });
});
