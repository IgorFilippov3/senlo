// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { aesGcmCipher, fixedLogRetention, ServiceHooks, type Logger, type RetentionPolicy } from "@senlo/core";
import { LogRetentionService } from "@senlo/core/server";
import type { Database } from "../client";
import * as schema from "../schema";
import { backfillCampaignStats } from "../campaign-stats";
import { EmailProviderRepository } from "../repositories/emailProviderRepository";
import { LogRetentionRepository } from "../repositories/logRetentionRepository";
import { MessageLogRepository } from "../repositories/messageLogRepository";
import { createTestDb } from "./test-db";

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const NOW = new Date("2026-12-08T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);
const PHONE = "+14155552671";

let db: Database;
let close: () => Promise<void>;
let logs: MessageLogRepository;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  logs = new MessageLogRepository(db);
});

afterEach(async () => {
  await close();
});

/** A user, a project and a contact with a phone in it; ids returned. */
async function seed() {
  const userId = `user-${Math.random().toString(36).slice(2)}`;
  await db.insert(schema.users).values({ id: userId, email: `${userId}@example.com` });
  const [project] = await db.insert(schema.projects).values({ userId, name: "Project" }).returning();
  const [contact] = await db
    .insert(schema.contacts)
    .values({ projectId: project.id, email: `${userId}@x.io`, phone: PHONE })
    .returning();
  return { userId, projectId: project.id, contactId: contact.id };
}

const age = (id: number, days: number) =>
  db.update(schema.messageLogs).set({ sentAt: daysAgo(days) }).where(eq(schema.messageLogs.id, id));

describe("message log", () => {
  it("creates a row as PENDING with its defaults", async () => {
    const { projectId, contactId } = await seed();
    const log = await logs.create({ projectId, channel: "sms", contactId, recipient: PHONE });
    expect(log).toMatchObject({
      projectId,
      channel: "sms",
      contactId,
      recipient: PHONE,
      status: "PENDING",
      providerId: null,
      providerMessageId: null,
      error: null,
      segments: null,
      workflowExecutionId: null,
      nodeId: null,
      isTest: false,
    });
    expect(log.sentAt).toBeInstanceOf(Date);
    expect(await logs.findById(log.id)).toEqual(log);
  });

  it("createOnce: a second call with the key returns the first row and adds none", async () => {
    const { projectId, contactId } = await seed();
    const data = { projectId, channel: "sms" as const, contactId, recipient: PHONE, workflowExecutionId: 7, nodeId: "sms1" };
    const first = await logs.createOnce(data, "wf-7-sms1");
    expect(first.created).toBe(true);
    await logs.update(first.log.id, { status: "SENT", providerMessageId: "SM1" });

    const again = await logs.createOnce({ ...data, recipient: "+380501234567" }, "wf-7-sms1");
    expect(again.created).toBe(false);
    expect(again.log).toMatchObject({ id: first.log.id, status: "SENT", recipient: PHONE, providerMessageId: "SM1" });
    expect(await db.select().from(schema.messageLogs)).toHaveLength(1);
    expect((await logs.findByDedupeKey("wf-7-sms1"))?.id).toBe(first.log.id);
    expect(await logs.findByDedupeKey("wf-7-other")).toBeNull();
  });

  it("a status report finds the row by the provider's message id and updates it", async () => {
    const { projectId } = await seed();
    const log = await logs.create({ projectId, channel: "sms", recipient: PHONE });
    await logs.update(log.id, { status: "SENT", providerMessageId: "SM123", segments: 2, data: { twilio_response: { sid: "SM123" } } });

    const found = await logs.findByProviderMessageId("SM123");
    expect(found).toMatchObject({ id: log.id, status: "SENT", segments: 2, data: { twilio_response: { sid: "SM123" } } });
    const failed = await logs.update(log.id, { status: "FAILED", error: "30003: unreachable" });
    expect(failed).toMatchObject({ status: "FAILED", error: "30003: unreachable", providerMessageId: "SM123" });
    expect(failed!.updatedAt.getTime()).toBeGreaterThanOrEqual(log.updatedAt.getTime());
    expect(await logs.findByProviderMessageId("SM-nope")).toBeNull();
    expect(await logs.update(999_999, { status: "SENT" })).toBeNull();
  });

  it("record: the status only moves forward, the message id is kept, data is merged", async () => {
    const { projectId } = await seed();
    const log = await logs.create({ projectId, channel: "sms", recipient: PHONE });

    const sent = await logs.record(log.id, { status: "SENT", providerMessageId: "SM1", segments: 2, data: { twilio_response: { sid: "SM1" } } });
    expect(sent).toMatchObject({ status: "SENT", providerMessageId: "SM1", segments: 2, error: null });

    const delivered = await logs.record(log.id, { status: "DELIVERED", data: { twilio_event: { MessageStatus: "delivered" } } });
    expect(delivered).toMatchObject({
      status: "DELIVERED",
      segments: 2,
      data: { twilio_response: { sid: "SM1" }, twilio_event: { MessageStatus: "delivered" } },
    });

    // Late or repeated reports change nothing: DELIVERED is final.
    for (const status of ["SENT", "FAILED", "PENDING"] as const) {
      const after = await logs.record(log.id, { status, error: "late", providerMessageId: "SM-other" });
      expect(after, status).toMatchObject({ status: "DELIVERED", error: null, providerMessageId: "SM1" });
    }
    expect(await logs.record(999_999, { status: "SENT" })).toBeNull();
  });

  it("record: a failure keeps its reason, and a callback may come before the send's own answer", async () => {
    const { projectId } = await seed();
    const failed = await logs.create({ projectId, channel: "sms", recipient: PHONE });
    await logs.record(failed.id, { status: "SENT", providerMessageId: "SM1" });
    expect(await logs.record(failed.id, { status: "FAILED", error: "Twilio error 30003" })).toMatchObject({
      status: "FAILED",
      error: "Twilio error 30003",
    });
    expect(await logs.record(failed.id, { status: "DELIVERED" })).toMatchObject({ status: "FAILED", error: "Twilio error 30003" });

    const early = await logs.create({ projectId, channel: "sms", recipient: PHONE });
    await logs.record(early.id, { status: "DELIVERED", providerMessageId: "SM2" });
    // The send's answer arrives after: it adds what it knows and leaves the status.
    expect(await logs.record(early.id, { status: "SENT", providerMessageId: "SM2", segments: 1, data: { twilio_response: { sid: "SM2" } } })).toMatchObject({
      status: "DELIVERED",
      providerMessageId: "SM2",
      segments: 1,
      data: { twilio_response: { sid: "SM2" } },
    });
    // Only data: the status stays where it is.
    expect(await logs.record(early.id, { data: { note: 1 } })).toMatchObject({ status: "DELIVERED", data: { note: 1 } });
  });

  it("lists a run's messages, oldest first", async () => {
    const { projectId } = await seed();
    const a = await logs.create({ projectId, channel: "sms", recipient: PHONE, workflowExecutionId: 7, nodeId: "s1" });
    const b = await logs.create({ projectId, channel: "sms", recipient: PHONE, workflowExecutionId: 7, nodeId: "s2" });
    await logs.create({ projectId, channel: "sms", recipient: PHONE, workflowExecutionId: 8, nodeId: "s1" });
    expect((await logs.listByExecution(7)).map((m) => [m.id, m.nodeId])).toEqual([
      [a.id, "s1"],
      [b.id, "s2"],
    ]);
    expect(await logs.listByExecution(99)).toEqual([]);
  });

  it("counts automation messages to a recipient for the frequency cap", async () => {
    const { projectId } = await seed();
    const other = await seed();
    const auto = { projectId, channel: "sms" as const, recipient: PHONE, workflowExecutionId: 7 };
    await logs.create(auto);
    await logs.create({ ...auto, status: "DELIVERED" });
    const old = await logs.create(auto);
    await age(old.id, 10);
    // Not counted: a test run, a refused send, a send outside an automation,
    // another number, another project.
    await logs.create({ ...auto, isTest: true });
    await logs.create({ ...auto, status: "FAILED" });
    await logs.create({ projectId, channel: "sms", recipient: PHONE });
    await logs.create({ ...auto, recipient: "+380501234567" });
    await logs.create({ ...auto, projectId: other.projectId });

    expect(await logs.countAutomationSends(projectId, PHONE, daysAgo(7))).toBe(2);
    expect(await logs.countAutomationSends(projectId, PHONE, daysAgo(30))).toBe(3);
    expect(await logs.countAutomationSends(projectId, PHONE, daysAgo(7), "sms")).toBe(2);
    expect(await logs.countAutomationSends(projectId, "+10000000000", daysAgo(7))).toBe(0);
  });

  it("outlives its contact and its provider, and goes with its project", async () => {
    const { userId, projectId, contactId } = await seed();
    const providers = new EmailProviderRepository(db, aesGcmCipher("test-secrets-key"));
    const provider = await providers.create({
      userId, name: "Texts", channel: "sms", type: "TWILIO", config: {}, isActive: true,
    });
    const log = await logs.create({ projectId, channel: "sms", contactId, recipient: PHONE, providerId: provider.id });

    await db.delete(schema.contacts).where(eq(schema.contacts.id, contactId));
    await providers.delete(provider.id);
    expect(await logs.findById(log.id)).toMatchObject({ contactId: null, providerId: null, recipient: PHONE });

    await db.delete(schema.projects).where(eq(schema.projects.id, projectId));
    expect(await logs.findById(log.id)).toBeNull();
  });
});

describe("message log retention", () => {
  const retentionRun = (retention: RetentionPolicy | undefined, batchSize = 2) =>
    new LogRetentionService(new LogRetentionRepository(db), new ServiceHooks({ retention }, quiet), quiet, {
      batchSize,
      now: () => NOW,
    }).run();

  it("deletes rows past the retention in batches, keeps newer ones and a young PENDING one", async () => {
    const { projectId } = await seed();
    for (let i = 0; i < 5; i++) {
      const log = await logs.create({ projectId, channel: "sms", recipient: PHONE, status: "DELIVERED" });
      await age(log.id, 40);
    }
    const fresh = await logs.create({ projectId, channel: "sms", recipient: PHONE, status: "SENT" });
    await age(fresh.id, 5);
    const stuck = await logs.create({ projectId, channel: "sms", recipient: PHONE });
    await age(stuck.id, 2);
    const stale = await logs.create({ projectId, channel: "sms", recipient: PHONE });
    await age(stale.id, 4);

    // The statistics backfill gates email rows only: this log has no counters.
    const result = await retentionRun(fixedLogRetention(30));
    expect(result).toMatchObject({ status: "not_backfilled", messageLogs: 5 });
    expect((await db.select().from(schema.messageLogs)).map((r) => r.id).sort()).toEqual([fresh.id, stuck.id, stale.id].sort());

    // A retention of one day: the sent row and the PENDING one past three days go, the young PENDING one stays.
    await backfillCampaignStats(db);
    expect(await retentionRun(fixedLogRetention(1))).toMatchObject({ status: "done", messageLogs: 2 });
    expect((await db.select().from(schema.messageLogs)).map((r) => r.id)).toEqual([stuck.id]);
  });

  it("deletes nothing without a retention, and only in the project it is for", async () => {
    const a = await seed();
    const b = await seed();
    for (const projectId of [a.projectId, b.projectId]) {
      const log = await logs.create({ projectId, channel: "sms", recipient: PHONE, status: "DELIVERED" });
      await age(log.id, 40);
    }
    expect(await retentionRun(undefined)).toMatchObject({ messageLogs: 0 });
    expect(await db.select().from(schema.messageLogs)).toHaveLength(2);

    const onlyA: RetentionPolicy = { logRetentionDays: async (projectId) => (projectId === a.projectId ? 7 : null) };
    expect(await retentionRun(onlyA)).toMatchObject({ messageLogs: 1 });
    const left = await db.select().from(schema.messageLogs);
    expect(left.map((r) => r.projectId)).toEqual([b.projectId]);
  });
});
