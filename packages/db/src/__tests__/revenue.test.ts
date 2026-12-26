// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { fixedLogRetention, ServiceHooks, type ContactEvent, type Logger } from "@senlo/core";
import { LogRetentionService, RevenueService, type PaymentSource } from "@senlo/core/server";
import type { Database } from "../client";
import * as schema from "../schema";
import { backfillCampaignStats } from "../campaign-stats";
import { CampaignRepository } from "../repositories/campaignRepository";
import { ContactEventRepository } from "../repositories/contactEventRepository";
import { LogRetentionRepository } from "../repositories/logRetentionRepository";
import { RevenueRepository } from "../repositories/revenueRepository";
import { TriggeredSendLogRepository } from "../repositories/triggeredSendLogRepository";
import { WorkflowExecutionRepository } from "../repositories/workflowExecutionRepository";
import { WorkflowRepository } from "../repositories/workflowRepository";
import { createTestDb, seedCampaign } from "./test-db";

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const DAY = 24 * 60 * 60 * 1000;
const CLICK = new Date("2026-12-01T10:00:00Z");
const after = (ms: number) => new Date(CLICK.getTime() + ms);

let db: Database;
let close: () => Promise<void>;
let revenue: RevenueService;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  revenue = new RevenueService(new RevenueRepository(db), { findByProject: async () => [] });
});

afterEach(async () => {
  await close();
});

/** A project with a contact, whose clicks, payments and refunds are made at will. */
async function seed() {
  const { projectId, campaignId } = await seedCampaign(db);
  const [ann] = await db.insert(schema.contacts).values({ projectId, email: "ann@x.io" }).returning();
  const executions = new WorkflowExecutionRepository(db);
  const logs = new TriggeredSendLogRepository(db);

  const automation = async (name = "Trial") => {
    const [workflow] = await db.insert(schema.workflows).values({ projectId, name, status: "ACTIVE" }).returning();
    const version = await new WorkflowRepository(db).publishVersion(workflow.id, {
      nodes: [{ id: "t", type: "trigger", data: {} }],
      edges: [],
    });
    const run = async (isTest = false) =>
      (await executions.create({
        workflowId: workflow.id,
        contactId: ann.id,
        versionId: version.id,
        context: { steps: {} },
        currentNodeId: "t",
        ...(isTest ? { isTest: true } : {}),
      }))!;
    return { workflowId: workflow.id, run };
  };

  const lastClick = async () =>
    (await db.select().from(schema.workflowLastClicks).where(eq(schema.workflowLastClicks.contactId, ann.id)))[0];

  let sends = 0;
  /** A click at `at` in an email of the run's step; without a step, in a trigger's own email. */
  const click = async (at: Date, step?: { runId: number; nodeId?: string; variant?: string }) => {
    const { log } = await logs.createOnce(
      {
        campaignId,
        email: ann.email,
        status: "DELIVERED",
        ...(step ? { workflowExecutionId: step.runId, nodeId: step.nodeId ?? "m1", variant: step.variant } : {}),
      },
      `send-${projectId}-${++sends}`,
    );
    const before = await lastClick();
    await new CampaignRepository(db).logEvent({ campaignId, email: ann.email, type: "CLICK", linkUrl: "https://x.io", sendLogId: log.id });
    const written = await lastClick();
    // The click was made now. If it counted, it is moved to its time.
    if (written && written.clickedAt.getTime() !== before?.clickedAt.getTime()) {
      await db.update(schema.workflowLastClicks).set({ clickedAt: at }).where(eq(schema.workflowLastClicks.contactId, ann.id));
    }
  };

  let events = 0;
  const event = (name: string, amount: number, over: Partial<ContactEvent> = {}): ContactEvent => ({
    id: ++events,
    projectId,
    contactId: ann.id,
    name,
    payload: { amount, currency: "USD" },
    idempotencyKey: `k${events}`,
    createdAt: after(DAY),
    ...over,
  });
  const pay = (amount: number, over?: Partial<ContactEvent>, source?: PaymentSource) =>
    revenue.record(event("payment_succeeded", amount, over), source);
  const refund = (amount: number, over?: Partial<ContactEvent>, source?: PaymentSource) =>
    revenue.record(event("refund_issued", amount, { createdAt: after(2 * DAY), ...over }), source);

  return { projectId, campaignId, ann, automation, click, lastClick, event, pay, refund };
}

const rows = () => db.select().from(schema.workflowRevenue).orderBy(asc(schema.workflowRevenue.id));
const amounts = async () => (await rows()).map((r) => r.amountMinor);
const from = (paymentId: string, over: Partial<PaymentSource> = {}): PaymentSource => ({
  provider: "stripe",
  testMode: false,
  paymentIds: [paymentId],
  at: after(DAY),
  ...over,
});

describe("the last click", () => {
  it("is of a real run's email only: not a trigger's, not a test run's", async () => {
    const { automation, click, lastClick } = await seed();
    const { workflowId, run } = await automation();
    await click(CLICK);
    await click(CLICK, { runId: (await run(true)).id });
    expect(await lastClick()).toBeUndefined();

    const real = await run();
    await click(CLICK, { runId: real.id, nodeId: "ab", variant: "B" });
    expect(await lastClick()).toMatchObject({ workflowId, nodeId: "ab", variant: "B", executionId: real.id, clickedAt: CLICK });

    // Neither takes the automation's place.
    await click(after(DAY));
    await click(after(DAY), { runId: (await run(true)).id });
    expect(await lastClick()).toMatchObject({ workflowId, clickedAt: CLICK });
  });

  it("outlives the send log, and so does the revenue", async () => {
    const { automation, click, campaignId, pay } = await seed();
    await click(CLICK, { runId: (await (await automation()).run()).id });
    await db.update(schema.triggeredSendLogs).set({ sentAt: after(-5 * DAY) });
    await db.update(schema.campaignEvents).set({ occurredAt: CLICK });
    await backfillCampaignStats(db);
    const clean = () =>
      new LogRetentionService(new LogRetentionRepository(db), new ServiceHooks({ retention: fixedLogRetention(7) }, quiet), quiet, {
        now: () => after(100 * DAY),
      }).run();
    await clean();
    expect(await db.select().from(schema.triggeredSendLogs).where(eq(schema.triggeredSendLogs.campaignId, campaignId))).toEqual([]);

    await pay(29);
    expect(await amounts()).toEqual([2900]);
    await clean();
    expect(await amounts()).toEqual([2900]);
  });
});

describe("a payment", () => {
  it("goes to the later of two clicks", async () => {
    const { automation, click, pay } = await seed();
    const trial = await automation("Trial");
    const dunning = await automation("Dunning");
    await click(CLICK, { runId: (await trial.run()).id, nodeId: "m1" });
    await click(after(1000), { runId: (await dunning.run()).id, nodeId: "ab", variant: "A" });
    await pay(29.5);
    expect(await rows()).toMatchObject([
      { workflowId: dunning.workflowId, nodeId: "ab", variant: "A", currency: "USD", amountMinor: 2950, paidAt: after(DAY), refundOf: null },
    ]);
  });

  it("counts up to exactly 7 days after the click, and not before it", async () => {
    const { automation, click, pay } = await seed();
    await click(CLICK, { runId: (await (await automation()).run()).id });
    await pay(1, { createdAt: after(7 * DAY + 1) });
    await pay(2, { createdAt: after(-1) });
    expect(await amounts()).toEqual([]);
    await pay(3, { createdAt: after(7 * DAY) });
    await pay(4, { createdAt: after(0) });
    expect(await amounts()).toEqual([300, 400]);
  });

  it("without a click counts for nobody", async () => {
    const { pay, automation } = await seed();
    await automation();
    await pay(29);
    expect(await rows()).toEqual([]);
  });

  it("counts once, also when the event was forgotten and stored again", async () => {
    const { automation, click, event, projectId, ann } = await seed();
    await click(CLICK, { runId: (await (await automation()).run()).id });
    const paid = event("payment_succeeded", 29);
    await revenue.record(paid);
    await revenue.record(paid);

    const log = new ContactEventRepository(db);
    const data = { projectId, contactId: ann.id, name: "payment_succeeded", payload: { amount: 10, currency: "USD" }, idempotencyKey: "again" };
    const first = (await log.record(data))!;
    await revenue.record(first, from("in_1"));
    await log.forget(first.id);
    const second = (await log.record(data))!;
    expect(second.id).not.toBe(first.id);
    await revenue.record(second, from("in_1"));

    expect(await amounts()).toEqual([2900, 1000]);
  });

  it("stays within its project", async () => {
    const a = await seed();
    const b = await seed();
    await a.click(CLICK, { runId: (await (await a.automation()).run()).id });
    // Another project's contact, and this contact under another project.
    await b.pay(29);
    await a.pay(29, { projectId: b.projectId });
    expect(await rows()).toEqual([]);
    // The same key in two projects is two events.
    await b.click(CLICK, { runId: (await (await b.automation()).run()).id });
    await a.pay(29, { idempotencyKey: "same" });
    await b.pay(29, { idempotencyKey: "same" });
    expect((await rows()).map((r) => r.projectId)).toEqual([a.projectId, b.projectId]);
  });

  it("that is an ordinary renewal is left out", async () => {
    const { automation, click, pay } = await seed();
    await click(CLICK, { runId: (await (await automation()).run()).id });
    await pay(29, { payload: { amount: 29, currency: "USD", payment_kind: "renewal" } });
    expect(await rows()).toEqual([]);
  });

  it("notes the service, its id and the test mode, but no key in the clear", async () => {
    const { automation, click, pay } = await seed();
    await click(CLICK, { runId: (await (await automation()).run()).id });
    await pay(29, { idempotencyKey: "ann@x.io-1" }, from("in_1", { testMode: true }));
    const [row] = await rows();
    expect(row).toMatchObject({ provider: "stripe", paymentId: "in_1", testMode: true });
    expect(JSON.stringify(row)).not.toContain("ann@x.io");
  });
});

describe("a refund", () => {
  async function clicked() {
    const s = await seed();
    await s.click(CLICK, { runId: (await (await s.automation()).run()).id, nodeId: "ab", variant: "B" });
    return s;
  }

  it("is taken off its payment, on the payment's date, and never more than is left", async () => {
    const { pay, refund } = await clicked();
    await pay(29, {}, from("in_1", { testMode: true }));
    await refund(10, {}, from("in_1", { at: after(30 * DAY) }));
    await refund(10, { idempotencyKey: "twice" }, from("in_1"));
    await refund(10, { idempotencyKey: "twice" }, from("in_1"));
    await refund(29, {}, from("in_1"));
    await refund(5, {}, from("in_1"));

    const [payment, ...refunds] = await rows();
    expect(refunds.map((r) => r.amountMinor)).toEqual([-1000, -1000, -900]);
    const { workflowId, paidAt } = payment;
    for (const r of refunds) {
      expect(r).toMatchObject({ refundOf: payment.id, paidAt, workflowId, nodeId: "ab", variant: "B", testMode: true });
    }
  });

  it("of a payment that was not counted changes nothing", async () => {
    const { pay, refund } = await clicked();
    await pay(29, {}, from("in_1"));
    await refund(29, {}, from("in_renewal"));
    await refund(29, {}, from("x", { paymentIds: [] }));
    await refund(29, {}, from("in_1", { provider: "paddle" }));
    // The user's own app knows nothing of Stripe's payments.
    await refund(29);
    expect(await amounts()).toEqual([2900]);
  });

  it("finds the payment by any of its ids", async () => {
    const { pay, refund } = await clicked();
    await pay(29, {}, from("in_1"));
    await refund(29, {}, from("pi_1", { paymentIds: ["pi_1", "in_1"] }));
    expect(await amounts()).toEqual([2900, -2900]);
  });

  it("of the user's own app goes to the last payment in its currency with something left", async () => {
    const { pay, refund } = await clicked();
    await pay(10, { createdAt: after(1000) });
    await pay(20, { createdAt: after(2000) });
    await pay(30, { createdAt: after(3000), payload: { amount: 30, currency: "EUR" } });
    await refund(20);
    await refund(5);
    const [ten, twenty, , ...refunds] = await rows();
    expect(refunds).toMatchObject([
      { amountMinor: -2000, refundOf: twenty.id },
      { amountMinor: -500, refundOf: ten.id },
    ]);
    // Nothing was paid in this currency, or not yet.
    await refund(5, { payload: { amount: 5, currency: "GBP" } });
    await refund(5, { createdAt: after(500) });
    expect(await rows()).toHaveLength(5);
  });
});

describe("the sums of an automation", () => {
  it("are by step, variant and currency, refunds taken off, in the period", async () => {
    const { automation, click, pay, refund } = await seed();
    const { workflowId, run } = await automation();
    const other = await automation("Other");
    const repo = new RevenueRepository(db);
    const sums = async (since?: Date) =>
      (await repo.sums({ workflowId }, { since, testProviders: [] })).sort((a, b) => a.nodeId.localeCompare(b.nodeId) || a.currency.localeCompare(b.currency));

    await click(CLICK, { runId: (await other.run()).id });
    await pay(99);
    // One run, two of its emails: a contact is in an automation once at a time.
    const { id: runId } = await run();
    await click(CLICK, { runId, nodeId: "ab", variant: "A" });
    await pay(10, { createdAt: after(1000) });
    await click(after(2000), { runId, nodeId: "m1" });
    await pay(29.5, {}, from("in_1"));
    await pay(20, {}, from("in_2"));
    await pay(7, { payload: { amount: 7, currency: "EUR" } });
    await refund(20, {}, from("in_2"));

    const m1 = [
      { nodeId: "m1", variant: "", currency: "EUR", amountMinor: 700, payments: 1, testPayments: 0 },
      // The refunded payment is still a payment.
      { nodeId: "m1", variant: "", currency: "USD", amountMinor: 2950, payments: 2, testPayments: 0 },
    ];
    expect(await sums()).toEqual([{ nodeId: "ab", variant: "A", currency: "USD", amountMinor: 1000, payments: 1, testPayments: 0 }, ...m1]);
    // Refunded later, and yet it is the payment's day that counts.
    expect(await sums(after(DAY))).toEqual(m1);
    expect(await sums(after(DAY + 1))).toEqual([]);
  });

  it("add up to a workspace's, without another workspace's", async () => {
    const a = await seed();
    const b = await seed();
    await a.click(CLICK, { runId: (await (await a.automation("One")).run()).id, nodeId: "m1" });
    await a.pay(10);
    await a.click(after(1000), { runId: (await (await a.automation("Two")).run()).id, nodeId: "m2" });
    await a.pay(20);
    await b.click(CLICK, { runId: (await (await b.automation()).run()).id });
    await b.pay(40);
    const sums = await new RevenueRepository(db).sums({ projectId: a.projectId }, { testProviders: [] });
    expect(sums.map((s) => s.amountMinor).sort((x, y) => x - y)).toEqual([1000, 2000]);
  });

  it("have test payments only of the services asked for", async () => {
    const { automation, click, pay } = await seed();
    const { workflowId, run } = await automation();
    await click(CLICK, { runId: (await run()).id });
    await pay(1);
    await pay(2, {}, from("in_1", { testMode: true }));
    await pay(4, {}, from("txn_1", { provider: "paddle", testMode: true }));
    await pay(8, {}, from("in_2"));
    const sums = async (testProviders: Array<"stripe" | "paddle">) => {
      const [row] = await new RevenueRepository(db).sums({ workflowId }, { testProviders });
      return [row.amountMinor, row.payments, row.testPayments];
    };
    expect(await sums([])).toEqual([900, 2, 0]);
    expect(await sums(["stripe"])).toEqual([1100, 3, 1]);
    expect(await sums(["stripe", "paddle"])).toEqual([1500, 4, 2]);
  });
});

describe("deleting", () => {
  it("a contact leaves the sums and nothing that leads to the person", async () => {
    const { automation, click, pay, refund, lastClick, ann } = await seed();
    await click(CLICK, { runId: (await (await automation()).run()).id });
    await pay(29, {}, from("in_1"));
    await db.delete(schema.contacts).where(eq(schema.contacts.id, ann.id));
    expect(await lastClick()).toBeUndefined();
    expect(await rows()).toMatchObject([{ amountMinor: 2900, contactId: null }]);
    // Its refund still finds it: the service says which payment it was.
    await refund(29, {}, from("in_1"));
    expect(await amounts()).toEqual([2900, -2900]);
  });

  it("an automation or a project takes its revenue along", async () => {
    const { automation, click, pay, refund, projectId } = await seed();
    const one = await automation("One");
    const two = await automation("Two");
    await click(CLICK, { runId: (await one.run()).id });
    await pay(29, {}, from("in_1"));
    await refund(9, {}, from("in_1"));
    await click(CLICK, { runId: (await two.run()).id });
    await pay(10, {}, from("in_2"));

    await db.delete(schema.workflows).where(eq(schema.workflows.id, one.workflowId));
    expect(await amounts()).toEqual([1000]);
    await db.delete(schema.projects).where(eq(schema.projects.id, projectId));
    expect(await rows()).toEqual([]);
  });
});
