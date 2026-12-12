// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Database } from "../client";
import * as schema from "../schema";
import { CampaignRepository } from "../repositories/campaignRepository";
import { MessageLogRepository } from "../repositories/messageLogRepository";
import { TriggeredSendLogRepository } from "../repositories/triggeredSendLogRepository";
import { WorkflowExecutionRepository } from "../repositories/workflowExecutionRepository";
import { WorkflowRepository } from "../repositories/workflowRepository";
import { createTestDb, seedCampaign } from "./test-db";

let db: Database;
let close: () => Promise<void>;
let executions: WorkflowExecutionRepository;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  executions = new WorkflowExecutionRepository(db);
});

afterEach(async () => {
  await close();
});

const MESSAGE_TYPES = ["action", "send_sms", "send_slack"];
const today = () => new Date().toISOString().slice(0, 10);

/** A live workflow (trigger → email → wait → SMS), its campaign, and two contacts. */
async function seed() {
  const { projectId, campaignId } = await seedCampaign(db);
  const [ann] = await db.insert(schema.contacts).values({ projectId, email: "ann@x.io", phone: "+38267000001" }).returning();
  const [bob] = await db.insert(schema.contacts).values({ projectId, email: "bob@x.io" }).returning();
  const [workflow] = await db.insert(schema.workflows).values({ projectId, name: "Onboarding", status: "ACTIVE" }).returning();
  const version = await new WorkflowRepository(db).publishVersion(workflow.id, {
    nodes: [
      { id: "t", type: "trigger", data: { event: "signed_up" } },
      { id: "m1", type: "action", data: { triggerId: campaignId } },
      { id: "w", type: "delay", data: {} },
      { id: "s1", type: "send_sms", data: { text: "Hi" } },
    ],
    edges: [],
  });
  const run = async (contactId: number, isTest = false) =>
    (await executions.create({
      workflowId: workflow.id,
      contactId,
      versionId: version.id,
      context: { steps: {} },
      currentNodeId: "t",
      ...(isTest ? { isTest: true } : {}),
    }))!;
  return { projectId, campaignId, workflowId: workflow.id, ann, bob, run };
}

/** A step row of the run, finished with `status`. */
async function step(runId: number, nodeId: string, status: "COMPLETED" | "FAILED" | "SKIPPED" | "PENDING") {
  const row = await executions.claimStep(runId, nodeId);
  if (status !== "PENDING") await executions.updateStepExecution(row.id, { status, completedAt: new Date() });
}

describe("automation report queries", () => {
  it("counts runs, steps and the chart over a period, without test runs", async () => {
    const { workflowId, ann, bob, run } = await seed();
    const first = await run(ann.id);
    await step(first.id, "t", "COMPLETED");
    await step(first.id, "m1", "COMPLETED");
    await step(first.id, "w", "PENDING");
    const second = await run(bob.id);
    await step(second.id, "t", "COMPLETED");
    await step(second.id, "m1", "SKIPPED");
    await executions.finish(second.id, { status: "COMPLETED", exitReason: "goal" });
    const test = await run(ann.id, true);
    await step(test.id, "m1", "COMPLETED");

    // A run that started long ago is outside a week.
    const old = await run(bob.id);
    await db
      .update(schema.workflowExecutions)
      .set({ startedAt: new Date(Date.now() - 40 * 24 * 3600 * 1000) })
      .where(eq(schema.workflowExecutions.id, old.id));

    const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    expect(await executions.getRunStats(workflowId, since)).toEqual({
      started: 2,
      running: 1,
      completed: 0,
      goal: 1,
      failed: 0,
      cancelled: 0,
    });
    expect((await executions.getRunStats(workflowId)).started).toBe(3);

    const nodes = await executions.getNodeStats(workflowId, since);
    expect(nodes.find((n) => n.nodeId === "m1")).toMatchObject({ completed: 1, skipped: 1, total: 2 });
    expect(nodes.find((n) => n.nodeId === "w")).toMatchObject({ active: 1 });

    // The goal ended the second run at its email step: that step shows it as an early exit.
    expect(nodes.find((n) => n.nodeId === "m1")?.exited).toBe(0);
    await db
      .update(schema.workflowExecutions)
      .set({ currentNodeId: "w" })
      .where(eq(schema.workflowExecutions.id, second.id));
    const withExit = await executions.getNodeStats(workflowId, since);
    expect(withExit.find((n) => n.nodeId === "w")).toMatchObject({ exited: 1, active: 1 });

    const series = await executions.getReportSeries(workflowId, { days: 7, interval: "day" }, MESSAGE_TYPES);
    expect(series).toHaveLength(8);
    const last = series[series.length - 1];
    expect(last.timestamp).toBe(`${today()}T00:00:00.000Z`);
    // Two real runs entered, one email step completed (the trigger is not a message), one goal.
    expect(last).toMatchObject({ entered: 2, sent: 1, converted: 1 });
    expect(series.reduce((sum, p) => sum + p.entered, 0)).toBe(2);

    const hourly = await executions.getReportSeries(workflowId, { days: 1, interval: "hour" }, MESSAGE_TYPES);
    expect(hourly.length).toBeGreaterThanOrEqual(24);
    expect(hourly.reduce((sum, p) => sum + p.sent, 0)).toBe(1);
  });

  it("lists the automation's email and SMS, newest first, a page at a time", async () => {
    const { projectId, campaignId, workflowId, ann, bob, run } = await seed();
    const logs = new TriggeredSendLogRepository(db);
    const sms = new MessageLogRepository(db);
    const a = await run(ann.id);
    const b = await run(bob.id);
    const test = await run(bob.id, true);
    await logs.createOnce(
      { campaignId, email: "ann@x.io", status: "SUCCESS", workflowExecutionId: a.id, nodeId: "m1" },
      `wf-${a.id}-m1`,
    );
    await logs.createOnce(
      { campaignId, email: "bob@x.io", status: "DELIVERED", workflowExecutionId: b.id, nodeId: "m1" },
      `wf-${b.id}-g2-m1`,
    );
    await logs.createOnce(
      { campaignId, email: "bob@x.io", status: "SUCCESS", workflowExecutionId: test.id, nodeId: "m1" },
      `wf-${test.id}-m1`,
    );
    await logs.create({ campaignId, email: "api@x.io", status: "SUCCESS" });
    await sms.create({
      projectId,
      channel: "sms",
      contactId: ann.id,
      recipient: "+38267000001",
      status: "SENT",
      workflowExecutionId: a.id,
      nodeId: "s1",
    });

    const all = await executions.listSentMessages(workflowId, { limit: 10 });
    expect(all.map((m) => [m.channel, m.recipient, m.nodeId])).toEqual(
      expect.arrayContaining([
        ["email", "ann@x.io", "m1"],
        ["email", "bob@x.io", "m1"],
        ["sms", "+38267000001", "s1"],
      ]),
    );
    expect(all).toHaveLength(3);
    for (let i = 1; i < all.length; i++) expect(all[i - 1].sentAt.getTime()).toBeGreaterThanOrEqual(all[i].sentAt.getTime());

    const page1 = await executions.listSentMessages(workflowId, { limit: 2 });
    const last = page1[1];
    const page2 = await executions.listSentMessages(workflowId, {
      limit: 2,
      after: { sentAt: last.sentAt, channel: last.channel, id: last.id },
    });
    expect([...page1, ...page2].map((m) => `${m.channel}-${m.id}`)).toEqual(all.map((m) => `${m.channel}-${m.id}`));

    expect(await executions.listSentMessages(workflowId, { limit: 10, channel: "sms" })).toHaveLength(1);
  });
});

describe("automation step counters", () => {
  it("counts an email step's sends, deliveries, opens and clicks, never a test run's", async () => {
    const { campaignId, workflowId, ann, bob, run } = await seed();
    const logs = new TriggeredSendLogRepository(db);
    const campaigns = new CampaignRepository(db);
    const a = await run(ann.id);
    const test = await run(bob.id, true);

    const { log } = await logs.createOnce(
      { campaignId, email: "ann@x.io", status: "PENDING", workflowExecutionId: a.id, nodeId: "m1" },
      `wf-${a.id}-m1`,
    );
    expect(log.nodeId).toBe("m1");
    await logs.update(log.id, { status: "SUCCESS" });
    await logs.update(log.id, { status: "DELIVERED" });
    await campaigns.logEvent({ campaignId, email: "ann@x.io", type: "OPEN", sendLogId: log.id });
    await campaigns.logEvent({ campaignId, email: "ann@x.io", type: "OPEN", sendLogId: log.id });
    await campaigns.logEvent({ campaignId, email: "ann@x.io", type: "CLICK", sendLogId: log.id, linkUrl: "https://x.io" });
    // An open without the send (mail from before the token carried it) counts for the trigger only.
    await campaigns.logEvent({ campaignId, email: "ann@x.io", type: "OPEN" });

    const { log: testLog } = await logs.createOnce(
      { campaignId, email: "bob@x.io", status: "SUCCESS", workflowExecutionId: test.id, nodeId: "m1" },
      `wf-${test.id}-m1`,
    );
    await campaigns.logEvent({ campaignId, email: "bob@x.io", type: "OPEN", sendLogId: testLog.id });

    const [stats] = await executions.getMessageStats(workflowId, today());
    expect(stats).toEqual({
      nodeId: "m1",
      channel: "email",
      sent: 1,
      delivered: 1,
      bounced: 0,
      complained: 0,
      failed: 0,
      opened: 2,
      clicked: 1,
      uniqueOpened: 1,
      uniqueClicked: 1,
      unsubscribed: 0,
    });

    const series = await executions.getReportSeries(workflowId, { days: 1, interval: "day" }, MESSAGE_TYPES);
    expect(series[series.length - 1]).toMatchObject({ opened: 1, clicked: 1 });
    // An unsubscribe through the step's email counts for the step.
    await campaigns.logEvent({ campaignId, email: "ann@x.io", type: "UNSUBSCRIBE", sendLogId: log.id });
    expect((await executions.getMessageStats(workflowId, today()))[0].unsubscribed).toBe(1);

    // The trigger still counts every open, the automation's and the old one.
    const [day] = await db.select().from(schema.campaignDailyStats).where(eq(schema.campaignDailyStats.campaignId, campaignId));
    expect(day.opened).toBe(4);
  });

  it("counts an SMS step as the provider reports it", async () => {
    const { projectId, workflowId, ann, run } = await seed();
    const sms = new MessageLogRepository(db);
    const a = await run(ann.id);
    const { log } = await sms.createOnce(
      { projectId, channel: "sms", contactId: ann.id, recipient: "+38267000001", workflowExecutionId: a.id, nodeId: "s1" },
      `wf-${a.id}-s1`,
    );
    await sms.record(log.id, { status: "SENT", providerMessageId: "SM1" });
    await sms.record(log.id, { status: "DELIVERED" });
    // A late SENT does not move a delivered message back.
    await sms.record(log.id, { status: "SENT" });

    const failed = await sms.create({
      projectId,
      channel: "sms",
      contactId: ann.id,
      recipient: "+38267000001",
      status: "FAILED",
      error: "Unreachable",
      workflowExecutionId: a.id,
      nodeId: "s1",
    });
    expect(failed.status).toBe("FAILED");
    await sms.create({
      projectId,
      channel: "sms",
      recipient: "+38267000001",
      status: "SENT",
      workflowExecutionId: a.id,
      nodeId: "s1",
      isTest: true,
    });

    const [stats] = await executions.getMessageStats(workflowId, today());
    expect(stats).toMatchObject({ nodeId: "s1", channel: "sms", sent: 1, delivered: 1, failed: 1 });
  });
});

describe("A/B tests", () => {
  it("keeps a test's start and winner outside the graph", async () => {
    const { workflowId } = await seed();
    expect(await executions.getAbTest(workflowId, "ab")).toBeNull();
    await executions.startAbTest(workflowId, "ab");
    const started = await executions.getAbTest(workflowId, "ab");
    expect(started).toMatchObject({ workflowId, nodeId: "ab", winner: null, winnerAt: null });
    // A second start keeps the first.
    await executions.startAbTest(workflowId, "ab");
    expect((await executions.getAbTest(workflowId, "ab"))!.startedAt.getTime()).toBe(started!.startedAt.getTime());

    const won = await executions.setAbTestWinner(workflowId, "ab", "B");
    expect(won).toMatchObject({ winner: "B" });
    expect(won.winnerAt).toBeInstanceOf(Date);
    expect((await executions.setAbTestWinner(workflowId, "ab", null)).winner).toBeNull();
    // A winner for a test no run has reached yet starts its record.
    expect((await executions.setAbTestWinner(workflowId, "other", "A")).winner).toBe("A");
    expect((await executions.listAbTests(workflowId)).map((t) => t.nodeId).sort()).toEqual(["ab", "other"]);
  });

  it("counts each variant: runs, goals, deliveries and opens, never a test run's", async () => {
    const { campaignId, workflowId, ann, bob, run } = await seed();
    const logs = new TriggeredSendLogRepository(db);
    const campaigns = new CampaignRepository(db);
    const a = await run(ann.id);
    const b = await run(bob.id);
    const test = await run(ann.id, true);

    const send = async (runId: number, variant: string, email: string) => {
      const row = await executions.claimStep(runId, "ab");
      await executions.updateStepExecution(row.id, { status: "COMPLETED", completedAt: new Date(), result: { variant } });
      const { log } = await logs.createOnce(
        { campaignId, email, status: "DELIVERED", workflowExecutionId: runId, nodeId: "ab", variant },
        `wf-${runId}-ab`,
      );
      return log;
    };
    const logA = await send(a.id, "A", "ann@x.io");
    await send(b.id, "B", "bob@x.io");
    await send(test.id, "B", "ann@x.io");
    await campaigns.logEvent({ campaignId, email: "ann@x.io", type: "OPEN", sendLogId: logA.id });
    await executions.finish(a.id, { status: "COMPLETED", exitReason: "goal" });

    const results = await executions.getAbVariantResults(workflowId);
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    expect(byId.A).toMatchObject({ nodeId: "ab", entered: 1, converted: 1, sent: 1, delivered: 1, uniqueOpened: 1 });
    expect(byId.B).toMatchObject({ nodeId: "ab", entered: 1, converted: 0, sent: 1, delivered: 1, uniqueOpened: 0 });

    // The step's totals add the variants up.
    const [step] = await executions.getMessageStats(workflowId, today());
    expect(step).toMatchObject({ nodeId: "ab", sent: 2, delivered: 2, uniqueOpened: 1 });
  });
});

describe("automations that would start on an event", () => {
  it("finds drafts and paused ones by their saved trigger, never a live one or another project's", async () => {
    const { projectId } = await seedCampaign(db);
    const other = await seedCampaign(db);
    const add = async (project: number, name: string, status: "DRAFT" | "PAUSED" | "ACTIVE", event: string) => {
      const [w] = await db.insert(schema.workflows).values({ projectId: project, name, status }).returning();
      await db.insert(schema.workflowNodes).values({ id: `t-${w.id}`, workflowId: w.id, type: "trigger", data: { event } });
      await db.insert(schema.workflowNodes).values({ id: `m-${w.id}`, workflowId: w.id, type: "action", data: { event } });
      return w;
    };
    const draft = await add(projectId, "Draft", "DRAFT", "test-ab");
    const paused = await add(projectId, "Paused", "PAUSED", "test-ab");
    await add(projectId, "Live", "ACTIVE", "test-ab");
    await add(projectId, "Other event", "DRAFT", "signed_up");
    await add(other.projectId, "Elsewhere", "DRAFT", "test-ab");

    const idle = await new WorkflowRepository(db).findIdleByTrigger(projectId, "test-ab");
    expect(idle).toEqual([
      { id: draft.id, name: "Draft", status: "DRAFT" },
      { id: paused.id, name: "Paused", status: "PAUSED" },
    ]);
  });
});
