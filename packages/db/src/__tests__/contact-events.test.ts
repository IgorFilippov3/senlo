// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { fixedLogRetention, ServiceHooks, type Logger } from "@senlo/core";
import { LogRetentionService } from "@senlo/core/server";
import type { Database } from "../client";
import * as schema from "../schema";
import { ContactEventRepository } from "../repositories/contactEventRepository";
import { LogRetentionRepository } from "../repositories/logRetentionRepository";
import { ContactRepository } from "../repositories/contactRepository";
import { createTestDb } from "./test-db";

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const NOW = new Date("2026-11-10T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

let db: Database;
let close: () => Promise<void>;
let events: ContactEventRepository;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  events = new ContactEventRepository(db);
});

afterEach(async () => {
  await close();
});

/** A user, a project and one contact in it; ids returned. */
async function seedContact(email = "bob@x.io") {
  const userId = `user-${Math.random().toString(36).slice(2)}`;
  await db.insert(schema.users).values({ id: userId, email: `${userId}@example.com` });
  const [project] = await db.insert(schema.projects).values({ userId, name: "Project" }).returning();
  const [contact] = await db.insert(schema.contacts).values({ projectId: project.id, email }).returning();
  return { projectId: project.id, contactId: contact.id };
}

async function age(id: number, days: number) {
  await db.update(schema.contactEvents).set({ createdAt: daysAgo(days) }).where(eq(schema.contactEvents.id, id));
}

describe("contact events", () => {
  it("records an event with its payload", async () => {
    const { projectId, contactId } = await seedContact();
    const e = await events.record({ projectId, contactId, name: "trial_started", payload: { plan: "pro" } });
    expect(e).toMatchObject({ projectId, contactId, name: "trial_started", payload: { plan: "pro" }, idempotencyKey: null });
    expect(await events.listByContact(contactId)).toHaveLength(1);
  });

  it("stores an idempotency key once per project; events without a key never collide", async () => {
    const a = await seedContact();
    const b = await seedContact();

    expect(await events.record({ ...a, name: "x", payload: {}, idempotencyKey: "k1" })).not.toBeNull();
    expect(await events.record({ ...a, name: "x", payload: {}, idempotencyKey: "k1" })).toBeNull();
    expect(await events.record({ ...b, name: "x", payload: {}, idempotencyKey: "k1" })).not.toBeNull();
    expect(await events.record({ ...a, name: "x", payload: {} })).not.toBeNull();
    expect(await events.record({ ...a, name: "x", payload: {} })).not.toBeNull();

    expect(await events.findByIdempotencyKey(a.projectId, "k1")).toMatchObject({ contactId: a.contactId });
    expect(await events.findByIdempotencyKey(a.projectId, "nope")).toBeNull();
    expect(await events.listByContact(a.contactId)).toHaveLength(3);
  });

  it("answers whether a contact did an event since a time", async () => {
    const { projectId, contactId } = await seedContact();
    const e = await events.record({ projectId, contactId, name: "project_created", payload: {} });
    await age(e!.id, 5);

    expect(await events.existsSince(contactId, "project_created", daysAgo(7))).toBe(true);
    expect(await events.existsSince(contactId, "project_created", daysAgo(3))).toBe(false);
    expect(await events.existsSince(contactId, "other", daysAgo(7))).toBe(false);
  });

  it("lists the project's event names, most recently used first", async () => {
    const { projectId, contactId } = await seedContact();
    const other = await seedContact();
    const old = await events.record({ projectId, contactId, name: "old", payload: {} });
    await age(old!.id, 10);
    const mid = await events.record({ projectId, contactId, name: "mid", payload: {} });
    await age(mid!.id, 5);
    await events.record({ projectId, contactId, name: "old", payload: {} }); // used again today
    await events.record({ ...other, name: "elsewhere", payload: {} });

    expect(await events.recentNames(projectId, 10)).toEqual(["old", "mid"]);
    expect(await events.recentNames(projectId, 1)).toEqual(["old"]);
  });

  it("counts each event over the last 7 and 30 days", async () => {
    const { projectId, contactId } = await seedContact();
    const other = await seedContact();
    const add = async (name: string, days: number) => {
      const e = await events.record({ projectId, contactId, name, payload: {} });
      await age(e!.id, days);
    };
    for (const days of [1, 6, 8, 29, 31]) await add("paid", days);
    await add("old", 90);
    await events.record({ ...other, name: "elsewhere", payload: {} });

    expect(await events.eventActivity(projectId, { limit: 10, now: NOW })).toEqual([
      { name: "paid", last7Days: 2, last30Days: 4, lastSeenAt: daysAgo(1) },
      { name: "old", last7Days: 0, last30Days: 0, lastSeenAt: daysAgo(90) },
    ]);
    expect((await events.eventActivity(projectId, { limit: 1, now: NOW })).map((a) => a.name)).toEqual(["paid"]);
    expect((await events.eventActivity(projectId, { names: ["old", "nope"], limit: 10, now: NOW })).map((a) => a.name)).toEqual(["old"]);
    expect(await events.eventActivity(projectId, { names: [], limit: 10, now: NOW })).toEqual([]);
  });

  it("counts the project's events by name, most recently seen first, optionally only some names", async () => {
    const { projectId, contactId } = await seedContact();
    const other = await seedContact();
    const old = await events.record({ projectId, contactId, name: "subscription_cancel", payload: {} });
    await age(old!.id, 10);
    const mid = await events.record({ projectId, contactId, name: "trial_started", payload: {} });
    await age(mid!.id, 5);
    await events.record({ projectId, contactId, name: "subscription_cancel", payload: {} });
    await events.record({ ...other, name: "elsewhere", payload: {} });

    const all = await events.eventStats(projectId, { limit: 10 });
    expect(all.map((s) => [s.name, s.count])).toEqual([
      ["subscription_cancel", 2],
      ["trial_started", 1],
    ]);
    expect(all[0]!.lastSeenAt.getTime()).toBeGreaterThan(daysAgo(1).getTime());
    expect((await events.eventStats(projectId, { limit: 1 })).map((s) => s.name)).toEqual(["subscription_cancel"]);
    expect(
      (await events.eventStats(projectId, { names: ["trial_started", "subscription_resumed"], limit: 10 })).map((s) => s.name),
    ).toEqual(["trial_started"]);
    expect(await events.eventStats(projectId, { names: [], limit: 10 })).toEqual([]);
  });

  it("retention deletes events past the project's days, in batches, even before the stats backfill", async () => {
    const { projectId, contactId } = await seedContact();
    for (let i = 0; i < 7; i++) {
      const e = await events.record({ projectId, contactId, name: "x", payload: { i } });
      await age(e!.id, 40);
    }
    await events.record({ projectId, contactId, name: "x", payload: { fresh: true } });

    const result = await new LogRetentionService(
      new LogRetentionRepository(db),
      new ServiceHooks({ retention: fixedLogRetention(30) }, quiet),
      quiet,
      { batchSize: 3, now: () => NOW },
    ).run();

    expect(result).toMatchObject({ status: "not_backfilled", contactEvents: 7 });
    const left = await events.listByContact(contactId);
    expect(left.map((e) => e.payload)).toEqual([{ fresh: true }]);
  });

  it("events go with their contact", async () => {
    const { projectId, contactId } = await seedContact();
    await events.record({ projectId, contactId, name: "x", payload: {} });
    await db.delete(schema.contacts).where(eq(schema.contacts.id, contactId));
    expect(await events.listByContact(contactId)).toEqual([]);
  });

  it("suggests payload keys of an event name and the project's contact attributes", async () => {
    const { projectId, contactId } = await seedContact();
    await events.record({ projectId, contactId, name: "trial_started", payload: { plan: "pro", trial_ends_at: "2026-12-01" } });
    await events.record({ projectId, contactId, name: "trial_started", payload: { seats: 3 } });
    await events.record({ projectId, contactId, name: "other", payload: { secret: 1 } });
    expect(await events.payloadKeys(projectId, "trial_started", 100)).toEqual(["plan", "seats", "trial_ends_at"]);
    expect(await events.payloadKeys(projectId, "trial_started", 1)).toEqual(["seats"]);

    await db.update(schema.contacts).set({ meta: { company: "Acme", plan: "pro" } }).where(eq(schema.contacts.id, contactId));
    await db.insert(schema.contacts).values({ projectId, email: "b@x.io", meta: { plan: "free", locale_hint: "de" } });
    await db.insert(schema.contacts).values({ projectId, email: "c@x.io", meta: ["not", "an", "object"] });
    expect(await new ContactRepository(db).attributeKeys(projectId, 100)).toEqual(["company", "locale_hint", "plan"]);
  });

  it("reads the types of an event's payload fields, not their values", async () => {
    const { projectId, contactId } = await seedContact();
    const add = (name: string, payload: Record<string, unknown>) => events.record({ projectId, contactId, name, payload });
    await add("paid", { amount: 29, plan: "pro", at: "2026-12-01T10:00:00Z", day: "2026-12-01", annual: false, items: [1], extra: { a: 1 } });
    await add("paid", { amount: "29.00", coupon: null });
    await add("other", { secret: 1 });

    expect(await events.payloadFieldTypes(projectId, "paid", 100)).toEqual([
      { key: "amount", type: "number" },
      { key: "amount", type: "string" },
      { key: "annual", type: "boolean" },
      { key: "at", type: "date" },
      { key: "coupon", type: "null" },
      { key: "day", type: "date" },
      { key: "extra", type: "object" },
      { key: "items", type: "array" },
      { key: "plan", type: "string" },
    ]);
    expect((await events.payloadFieldTypes(projectId, "paid", 1)).map((f) => f.key)).toEqual(["amount", "coupon"]);
  });

  it("lists a contact's events of a name since a time, newest first", async () => {
    const { projectId, contactId } = await seedContact();
    const old = await events.record({ projectId, contactId, name: "paid", payload: { n: 1 } });
    await age(old!.id, 5);
    await events.record({ projectId, contactId, name: "paid", payload: { n: 2 } });
    await events.record({ projectId, contactId, name: "paid", payload: { n: 3 } });
    await events.record({ projectId, contactId, name: "other", payload: {} });

    expect((await events.listSince(contactId, "paid", daysAgo(1), 10)).map((e) => e.payload.n)).toEqual([3, 2]);
    expect((await events.listSince(contactId, "paid", daysAgo(10), 1)).map((e) => e.payload.n)).toEqual([3]);
  });
});
