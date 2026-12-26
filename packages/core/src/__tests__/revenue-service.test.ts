// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { minorAmount } from "../billing-events";
import type { ContactEvent } from "../domain";
import type { IRevenueRepository } from "../ports";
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

function setup() {
  const repo = {
    recordPayment: vi.fn(async (_payment: Parameters<IRevenueRepository["recordPayment"]>[0]) => true),
    recordRefund: vi.fn(async (_refund: Parameters<IRevenueRepository["recordRefund"]>[0]) => true),
  };
  return { repo, service: new RevenueService(repo) };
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
