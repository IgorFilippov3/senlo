// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { minorAmount } from "../billing-events";
import type { ContactEvent, Integration, RevenueAmount } from "../domain";
import type { IRevenueRepository, RevenueSum } from "../ports";
import { addUpRevenue, compareRevenue } from "../revenue";
import { EventIngestionService } from "../services/eventIngestionService";
import { RevenueService, type PaymentSource } from "../services/revenueService";

const AT = new Date("2026-12-20T12:00:00Z");
const event = (payload: Record<string, unknown>, over: Partial<ContactEvent> = {}): ContactEvent => ({
  id: 5,
  projectId: 1,
  contactId: 9,
  name: "payment_succeeded",
  payload,
  idempotencyKey: "k",
  createdAt: AT,
  ...over,
});
const PAID = { amount: 29.5, currency: "USD" };

function setup({ sums = [] as RevenueSum[], integrations = [] as Partial<Integration>[] } = {}) {
  const repo = {
    recordPayment: vi.fn(async (_payment: Parameters<IRevenueRepository["recordPayment"]>[0]) => true),
    recordRefund: vi.fn(async (_refund: Parameters<IRevenueRepository["recordRefund"]>[0]) => true),
    sums: vi.fn(async (..._args: Parameters<IRevenueRepository["sums"]>) => sums),
  };
  return { repo, service: new RevenueService(repo, { findByProject: async () => integrations as Integration[] }) };
}

describe("RevenueService", () => {
  it("looks for a click in the 7 days before the payment", async () => {
    const { service, repo } = setup();
    await service.record(event(PAID));
    expect(repo.recordPayment).toHaveBeenCalledWith({
      projectId: 1,
      contactId: 9,
      currency: "USD",
      amountMinor: 2950,
      eventKey: "key:k",
      paidAt: AT,
      clickedSince: new Date("2026-12-13T12:00:00Z"),
      provider: null,
      paymentId: null,
      testMode: false,
    });
  });

  it("goes by the service's time, id and mode", async () => {
    const { service, repo } = setup();
    const source: PaymentSource = { provider: "stripe", testMode: true, paymentIds: ["in_1"], at: new Date("2026-12-18T00:00:00Z") };
    await service.record(event(PAID), source);
    expect(repo.recordPayment).toHaveBeenCalledWith(
      expect.objectContaining({ paidAt: source.at, clickedSince: new Date("2026-12-11T00:00:00Z"), provider: "stripe", paymentId: "in_1", testMode: true }),
    );
    await service.record(event(PAID, { name: "refund_issued" }), source);
    expect(repo.recordRefund).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 2950, refundedAt: source.at, of: { provider: "stripe", paymentIds: ["in_1"] } }),
    );
  });

  it("names an event without a key by its id", async () => {
    const { service, repo } = setup();
    await service.record(event(PAID, { idempotencyKey: null, name: "refund_issued" }));
    expect(repo.recordRefund).toHaveBeenCalledWith(expect.objectContaining({ eventKey: "event:5", of: null }));
  });

  it("leaves out an ordinary renewal and nothing else", async () => {
    const { service, repo } = setup();
    await service.record(event({ ...PAID, payment_kind: "renewal" }));
    expect(repo.recordPayment).not.toHaveBeenCalled();
    for (const payment_kind of ["first", "one_time", "change", "recovered", null, "something"]) {
      await service.record(event({ ...PAID, payment_kind }));
    }
    expect(repo.recordPayment).toHaveBeenCalledTimes(6);
  });

  it("does without an amount above 0, a currency, or an event about money", async () => {
    const { service, repo } = setup();
    for (const payload of [
      {},
      { amount: 29 },
      { currency: "USD" },
      { amount: "29", currency: "USD" },
      { amount: 0, currency: "USD" },
      { amount: -5, currency: "USD" },
      { amount: 0.001, currency: "USD" },
      { amount: NaN, currency: "USD" },
      { amount: 1e30, currency: "USD" },
      { amount: 29, currency: "dollars" },
      { amount: 29, currency: null },
    ]) {
      await service.record(event(payload));
      await service.record(event(payload, { name: "refund_issued" }));
    }
    await service.record(event(PAID, { name: "payment_failed" }));
    expect(repo.recordPayment).not.toHaveBeenCalled();
    expect(repo.recordRefund).not.toHaveBeenCalled();
  });

  it("keeps whole smallest units in every currency", async () => {
    expect(minorAmount(19.99, "USD")).toBe(1999);
    expect(minorAmount(5.125, "KWD")).toBe(5125);
    expect(minorAmount(500, "JPY")).toBe(500);
    const { service, repo } = setup();
    await service.record(event({ amount: 5.12, currency: " kwd " }));
    expect(repo.recordPayment).toHaveBeenCalledWith(expect.objectContaining({ currency: "KWD", amountMinor: 5120 }));
  });
});

describe("what an automation earned", () => {
  const sum = (nodeId: string, currency: string, amountMinor: number, payments = 1, over: Partial<RevenueSum> = {}): RevenueSum => ({
    nodeId,
    variant: "",
    currency,
    amountMinor,
    payments,
    testPayments: 0,
    ...over,
  });
  const workflow = { id: 10, projectId: 1 };
  const since = new Date("2026-12-01T00:00:00Z");

  it("adds up by step, the currency with the most payments first everywhere", async () => {
    const { service, repo } = setup({
      sums: [sum("m1", "EUR", 90_000, 2), sum("m1", "USD", 2900, 1), sum("ab", "USD", 1000, 1, { variant: "A" }), sum("ab", "USD", 500, 2, { variant: "B" })],
    });
    const { total, byStep } = await service.ofAutomation(workflow, since);
    expect(repo.sums).toHaveBeenCalledWith({ workflowId: 10 }, { since, testProviders: [] });
    expect(total).toEqual({
      amounts: [
        { currency: "USD", amountMinor: 4400, payments: 4 },
        { currency: "EUR", amountMinor: 90_000, payments: 2 },
      ],
      testMode: false,
      connected: false,
    });
    // The step had more payments in euros, but the report leads with dollars.
    expect(byStep.get("m1")?.map((a) => a.currency)).toEqual(["USD", "EUR"]);
    expect(byStep.get("ab")).toEqual([{ currency: "USD", amountMinor: 1500, payments: 3 }]);
  });

  it("shows test payments only of a service that is connected with a test key", async () => {
    const stripe = (apiKey: string, over: Partial<Integration> = {}) => ({ provider: "stripe", status: "active", config: { apiKey }, ...over }) as Partial<Integration>;
    const paddle = { provider: "paddle", status: "error", config: { apiKey: "pdl_live_apikey_1" } } as Partial<Integration>;
    const seen = async (integrations: Partial<Integration>[], testPayments = 0) => {
      const { service, repo } = setup({ integrations, sums: [sum("m1", "USD", 2900, 1, { testPayments })] });
      const { total } = await service.ofAutomation(workflow, since);
      return { testProviders: repo.sums.mock.calls[0]![1].testProviders, connected: total.connected, testMode: total.testMode };
    };
    expect(await seen([stripe("rk_test_1"), paddle], 1)).toEqual({ testProviders: ["stripe"], connected: true, testMode: true });
    expect(await seen([stripe("rk_live_1")])).toEqual({ testProviders: [], connected: true, testMode: false });
    expect(await seen([])).toEqual({ testProviders: [], connected: false, testMode: false });
    // Being connected, or with a key Senlo cannot read: no events come.
    expect(await seen([stripe("rk_test_1", { status: "pending" })])).toMatchObject({ testProviders: [], connected: false });
    expect(await seen([stripe("rk_test_1", { configUnreadable: true })])).toMatchObject({ testProviders: [], connected: false });
  });

  it("adds up all automations of a workspace", async () => {
    const { service, repo } = setup({ sums: [sum("m1", "USD", 2900), sum("m2", "USD", 100, 1, { testPayments: 1 })] });
    expect(await service.ofProject(1, since)).toEqual({
      amounts: [{ currency: "USD", amountMinor: 3000, payments: 2 }],
      testMode: true,
      connected: false,
    });
    expect(repo.sums).toHaveBeenCalledWith({ projectId: 1 }, { since, testProviders: [] });
  });

  it("adds up the variants over the whole test", async () => {
    const { service, repo } = setup({
      sums: [sum("m1", "USD", 100), sum("ab", "USD", 1000, 1, { variant: "A" }), sum("ab", "EUR", 700, 1, { variant: "B" }), sum("ab", "USD", 500, 2, { variant: "B" })],
    });
    const variants = await service.ofVariants(workflow);
    expect(repo.sums).toHaveBeenCalledWith({ workflowId: 10 }, { testProviders: [] });
    expect([...variants.keys()]).toEqual(["ab"]);
    expect(variants.get("ab")?.get("A")).toEqual([{ currency: "USD", amountMinor: 1000, payments: 1 }]);
    expect(variants.get("ab")?.get("B")?.map((a) => a.currency)).toEqual(["USD", "EUR"]);
  });
});

describe("sorting by revenue", () => {
  const of = (amounts: Record<string, number>): RevenueAmount[] =>
    Object.entries(amounts).map(([currency, amountMinor]) => ({ currency, amountMinor, payments: 1 }));

  it("goes by the first currency, then the next, then nothing, then what cannot earn", () => {
    const rows = [null, of({}), of({ EUR: 99_900 }), of({ USD: 100 }), of({ USD: 200 }), of({ USD: 200, EUR: 100 })];
    const shuffled = [rows[3], rows[0], rows[5], rows[2], rows[1], rows[4]] as Array<RevenueAmount[] | null>;
    expect(shuffled.sort((a, b) => compareRevenue(a, b, ["USD", "EUR"]))).toEqual(rows);
  });

  it("breaks a tie of currencies the same way each time", () => {
    expect(addUpRevenue(of({ USD: 1, EUR: 1 })).map((a) => a.currency)).toEqual(["EUR", "USD"]);
    expect(addUpRevenue([])).toEqual([]);
  });
});

describe("a payment the app sends again", () => {
  it("is counted from the stored event, and starts nothing", async () => {
    const stored = event(PAID);
    const automation = { handleEvent: vi.fn() };
    const revenue = { record: vi.fn(async (_event: ContactEvent) => {}) };
    const service = new EventIngestionService(
      { findById: async () => ({ id: 9, email: "ada@x.co" }) } as never,
      { findByIdempotencyKey: async () => stored },
      {} as never,
      automation as never,
      undefined,
      revenue,
    );
    const result = await service.ingest(1, { event: "payment_succeeded", email: "ada@x.co", payload: PAID, idempotencyKey: "k" });
    expect(result.duplicate).toBe(true);
    expect(revenue.record).toHaveBeenCalledWith(stored);
    expect(automation.handleEvent).not.toHaveBeenCalled();
  });
});
