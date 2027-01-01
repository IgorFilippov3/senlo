// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ContactTimelineCursor } from "@senlo/core";
import type { Database } from "../client";
import * as schema from "../schema";
import { ContactDirectoryRepository } from "../repositories/contactDirectoryRepository";
import { createTestDb, seedCampaign } from "./test-db";

let db: Database;
let close: () => Promise<void>;
let directory: ContactDirectoryRepository;
let projectId: number;
let campaignId: number;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  directory = new ContactDirectoryRepository(db);
  ({ projectId, campaignId } = await seedCampaign(db));
});

afterEach(async () => {
  await close();
});

const add = async (email: string, extra: Partial<typeof schema.contacts.$inferInsert> = {}) => {
  const [row] = await db.insert(schema.contacts).values({ projectId, email, ...extra }).returning();
  return row;
};

describe("the list of contacts", () => {
  it("is newest first, a page at a time", async () => {
    const [a, b, c] = [await add("a@x.io"), await add("b@x.io"), await add("c@x.io")];
    expect((await directory.list(projectId, { limit: 2 })).map((r) => r.id)).toEqual([c.id, b.id]);
    expect((await directory.list(projectId, { limit: 2, beforeId: b.id })).map((r) => r.id)).toEqual([a.id]);
    expect(await directory.count(projectId)).toBe(3);
  });

  it("searches the email and the name, whatever the case, with % and _ as letters", async () => {
    await add("ann@x.io", { name: "Ann Lee" });
    await add("bob_1@x.io");
    await add("bobby@x.io");
    const find = async (search: string) => (await directory.list(projectId, { search, limit: 10 })).map((r) => r.email).sort();
    expect(await find("LEE")).toEqual(["ann@x.io"]);
    expect(await find("bob")).toEqual(["bob_1@x.io", "bobby@x.io"]);
    expect(await find("bob_")).toEqual(["bob_1@x.io"]);
    expect(await find("%")).toEqual([]);
    expect(await directory.count(projectId, { search: "bob" })).toBe(2);
  });

  it("says who gets no email and why, and leaves other workspaces out", async () => {
    await add("ok@x.io", { meta: { billing_plan: "Pro" } });
    await add("left@x.io", { unsubscribed: true });
    await add("gone@x.io", { unsubscribed: true });
    await db.insert(schema.suppressions).values({ projectId, email: "gone@x.io", reason: "BOUNCE" });
    const other = await seedCampaign(db);
    await db.insert(schema.contacts).values({ projectId: other.projectId, email: "ok@x.io" });
    await db.insert(schema.suppressions).values({ projectId: other.projectId, email: "ok@x.io", reason: "SPAM" });

    const byEmail = Object.fromEntries((await directory.list(projectId, { limit: 10 })).map((r) => [r.email, r]));
    expect(Object.keys(byEmail)).toHaveLength(3);
    expect(byEmail["ok@x.io"]).toMatchObject({ block: null, meta: { billing_plan: "Pro" } });
    expect(byEmail["left@x.io"].block).toBe("UNSUBSCRIBE");
    expect(byEmail["gone@x.io"].block).toBe("BOUNCE");
  });
});

describe("a contact's timeline", () => {
  const minute = (n: number) => new Date(Date.UTC(2026, 11, 24, 10, n));

  it("puts events, emails, texts and runs in one list, newest first", async () => {
    const contact = await add("ann@x.io");
    const [event] = await db
      .insert(schema.contactEvents)
      .values({ projectId, contactId: contact.id, name: "trial_started", payload: { plan: "Pro" }, createdAt: minute(1) })
      .returning();
    const [workflow] = await db.insert(schema.workflows).values({ projectId, name: "Trial onboarding" }).returning();
    const [run] = await db
      .insert(schema.workflowExecutions)
      .values({ workflowId: workflow.id, contactId: contact.id, status: "COMPLETED", exitReason: "goal", startedAt: minute(2) })
      .returning();
    const [email] = await db
      .insert(schema.triggeredSendLogs)
      .values({ campaignId, email: "ann@x.io", status: "DELIVERED", workflowExecutionId: run.id, sentAt: minute(3) })
      .returning();
    await db.insert(schema.campaignEvents).values({ campaignId, email: "ann@x.io", type: "OPEN", sendLogId: email.id });
    const [sms] = await db
      .insert(schema.messageLogs)
      .values({ projectId, channel: "sms", contactId: contact.id, recipient: "+14155552671", status: "FAILED", error: "no route", sentAt: minute(4) })
      .returning();

    const { entries } = await directory.timeline(contact, { limit: 10 });
    expect(entries).toEqual([
      { kind: "message", channel: "sms", id: sms.id, at: minute(4), name: null, recipient: "+14155552671", status: "FAILED", error: "no route", opened: false, clicked: false, runId: null },
      { kind: "message", channel: "email", id: email.id, at: minute(3), name: "Campaign", recipient: "ann@x.io", status: "DELIVERED", error: null, opened: true, clicked: false, runId: run.id },
      { kind: "run", id: run.id, at: minute(2), workflowId: workflow.id, workflowName: "Trial onboarding", status: "COMPLETED", exitReason: "goal", isTest: false },
      { kind: "event", id: event.id, at: minute(1), name: "trial_started", payload: { plan: "Pro" } },
    ]);
  });

  it("goes page by page without losing or repeating entries of one moment", async () => {
    const contact = await add("ann@x.io");
    const at = minute(5);
    await db.insert(schema.contactEvents).values(
      Array.from({ length: 5 }, (_, i) => ({ projectId, contactId: contact.id, name: `e${i}`, createdAt: at })),
    );
    await db.insert(schema.triggeredSendLogs).values(
      Array.from({ length: 4 }, () => ({ campaignId, email: "ann@x.io", status: "SUCCESS", sentAt: at })),
    );
    const seen: string[] = [];
    let after: ContactTimelineCursor | undefined;
    for (let page = 0; page < 10; page++) {
      const { entries, last } = await directory.timeline(contact, { limit: 2, after });
      seen.push(...entries.map((e) => `${e.kind}-${e.id}`));
      if (!last) break;
      after = last;
    }
    expect(seen).toHaveLength(9);
    expect(new Set(seen).size).toBe(9);
  });

  it("folds a day of page views into one entry, most viewed pages first", async () => {
    const contact = await add("ann@x.io");
    const bob = await add("bob@x.io");
    const view = (path: string, at: Date, contactId = contact.id) => ({ projectId, contactId, path, createdAt: at });
    const dayBefore = (n: number) => new Date(Date.UTC(2026, 11, 23, 22, n));
    await db.insert(schema.pageViews).values([
      view("/docs", minute(1)),
      view("/pricing", minute(2)),
      view("/pricing", minute(7)),
      view("/", dayBefore(0)),
      view("/pricing", minute(3), bob.id),
    ]);
    const [event] = await db
      .insert(schema.contactEvents)
      .values({ projectId, contactId: contact.id, name: "signed_up", createdAt: minute(5) })
      .returning();

    const { entries } = await directory.timeline(contact, { limit: 10 });
    const day = (d: Date) => Math.floor(d.getTime() / 86_400_000);
    expect(entries).toEqual([
      { kind: "visit", id: day(minute(0)), at: minute(7), views: 3, pages: [{ path: "/pricing", count: 2 }, { path: "/docs", count: 1 }] },
      { kind: "event", id: event.id, at: minute(5), name: "signed_up", payload: {} },
      { kind: "visit", id: day(dayBefore(0)), at: dayBefore(0), views: 1, pages: [{ path: "/", count: 1 }] },
    ]);
  });

  it("pages through days of visits with the rest", async () => {
    const contact = await add("ann@x.io");
    await db.insert(schema.pageViews).values(
      Array.from({ length: 4 }, (_, i) => ({ projectId, contactId: contact.id, path: "/", createdAt: new Date(Date.UTC(2026, 11, 20 + i, 9)) })),
    );
    await db.insert(schema.contactEvents).values({ projectId, contactId: contact.id, name: "e", createdAt: new Date(Date.UTC(2026, 11, 21, 12)) });
    const seen: string[] = [];
    let after: ContactTimelineCursor | undefined;
    for (let page = 0; page < 10; page++) {
      const { entries, last } = await directory.timeline(contact, { limit: 2, after });
      seen.push(...entries.map((e) => e.kind));
      if (!last) break;
      after = last;
    }
    expect(seen).toEqual(["visit", "visit", "event", "visit", "visit"]);
  });

  it("shows only this contact's, and only this workspace's emails to the address", async () => {
    const contact = await add("ann@x.io");
    const bob = await add("bob@x.io");
    await db.insert(schema.contactEvents).values({ projectId, contactId: bob.id, name: "signed_up" });
    const other = await seedCampaign(db);
    await db.insert(schema.triggeredSendLogs).values([
      { campaignId, email: "bob@x.io", status: "SUCCESS" },
      { campaignId: other.campaignId, email: "ann@x.io", status: "SUCCESS" },
    ]);
    expect(await directory.timeline(contact, { limit: 10 })).toEqual({ entries: [], last: null });
  });
});
