// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Database } from "../client";
import * as schema from "../schema";
import { LogRetentionRepository } from "../repositories/logRetentionRepository";
import { PageViewRepository } from "../repositories/pageViewRepository";
import { SiteTrackingRepository } from "../repositories/siteTrackingRepository";
import { contactOf } from "../repositories/contactRepository";
import { createTestDb } from "./test-db";

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2027-01-01T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

let db: Database;
let close: () => Promise<void>;
let views: PageViewRepository;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  views = new PageViewRepository(db);
});

afterEach(async () => {
  await close();
});

async function seed() {
  const userId = `user-${Math.random().toString(36).slice(2)}`;
  await db.insert(schema.users).values({ id: userId, email: `${userId}@example.com` });
  const [project] = await db.insert(schema.projects).values({ userId, name: "Project" }).returning();
  const [contact] = await db.insert(schema.contacts).values({ projectId: project.id, email: "anna@example.com" }).returning();
  return { projectId: project.id, contactId: contact.id };
}

const lastSeen = async (contactId: number) =>
  contactOf((await db.select().from(schema.contacts).where(eq(schema.contacts.id, contactId)))[0]).lastSeenAt;

describe("page views", () => {
  it("stores a batch and nothing for an empty one", async () => {
    const { projectId, contactId } = await seed();
    expect(await views.record([])).toBe(0);
    expect(
      await views.record([
        { projectId, contactId, path: "/pricing", createdAt: ago(HOUR) },
        { projectId, contactId, path: "/", createdAt: NOW },
      ]),
    ).toBe(2);
    const rows = await db.select().from(schema.pageViews).where(eq(schema.pageViews.contactId, contactId));
    expect(rows.map((r) => r.path).sort()).toEqual(["/", "/pricing"]);
  });

  it("counts views under the page and under any page, adding to what was there", async () => {
    const { projectId, contactId } = await seed();
    await views.record([
      { projectId, contactId, path: "/pricing", createdAt: ago(2 * HOUR) },
      { projectId, contactId, path: "/pricing", createdAt: ago(HOUR) },
      { projectId, contactId, path: "/", createdAt: ago(3 * HOUR) },
    ]);
    await views.record([{ projectId, contactId, path: "/pricing", createdAt: NOW }]);

    const stats = await db.select().from(schema.contactEventStats).where(eq(schema.contactEventStats.contactId, contactId));
    const byName = Object.fromEntries(stats.map((s) => [s.name, { count: s.count, firstAt: s.firstAt, lastAt: s.lastAt }]));
    expect(byName).toEqual({
      "page:/pricing": { count: 3, firstAt: ago(2 * HOUR), lastAt: NOW },
      "page:/": { count: 1, firstAt: ago(3 * HOUR), lastAt: ago(3 * HOUR) },
      "page:*": { count: 4, firstAt: ago(3 * HOUR), lastAt: NOW },
    });
  });

  it("goes with the contact when it is deleted", async () => {
    const { projectId, contactId } = await seed();
    await views.record([{ projectId, contactId, path: "/", createdAt: NOW }]);
    await db.delete(schema.contacts).where(eq(schema.contacts.id, contactId));
    expect(await db.select().from(schema.pageViews)).toHaveLength(0);
  });
});

describe("last seen", () => {
  it("is set the first time, then at most once an interval, and never moves back", async () => {
    const { contactId } = await seed();
    expect(await lastSeen(contactId)).toBeNull();

    await views.touchLastSeen(contactId, ago(3 * HOUR), HOUR);
    expect(await lastSeen(contactId)).toEqual(ago(3 * HOUR));

    // Within the hour: left alone.
    await views.touchLastSeen(contactId, ago(2.5 * HOUR), HOUR);
    expect(await lastSeen(contactId)).toEqual(ago(3 * HOUR));

    await views.touchLastSeen(contactId, NOW, HOUR);
    expect(await lastSeen(contactId)).toEqual(NOW);

    // A late batch from before: not earlier than what is stored.
    await views.touchLastSeen(contactId, ago(5 * HOUR), HOUR);
    expect(await lastSeen(contactId)).toEqual(NOW);
  });
});

describe("site tracking statuses", () => {
  it("keep the first time they were set", async () => {
    const { projectId } = await seed();
    const tracking = new SiteTrackingRepository(db);
    await tracking.create(projectId, "pk_aaaaaaaaaaaaaaaaaaaaaaaa", "salt");

    await tracking.markScriptSeen(projectId, ago(HOUR));
    await tracking.markScriptSeen(projectId, NOW);
    await tracking.markFirstView(projectId, NOW);
    await tracking.markFirstView(projectId, ago(HOUR));

    expect(await tracking.findByProject(projectId)).toMatchObject({ scriptSeenAt: ago(HOUR), firstViewAt: NOW });
  });
});

describe("page view retention", () => {
  it("deletes the project's views before the cut, in batches, and no one else's", async () => {
    const a = await seed();
    const b = await seed();
    const old = ago(100 * 24 * HOUR);
    await views.record([
      ...Array.from({ length: 3 }, () => ({ ...a, path: "/old", createdAt: old })),
      { ...a, path: "/new", createdAt: NOW },
      { ...b, path: "/old", createdAt: old },
    ]);
    const retention = new LogRetentionRepository(db);
    const before = ago(90 * 24 * HOUR);

    expect(await retention.deletePageViews(a.projectId, { before, limit: 2 })).toBe(2);
    expect(await retention.deletePageViews(a.projectId, { before, limit: 2 })).toBe(1);
    expect(await retention.deletePageViews(a.projectId, { before, limit: 2 })).toBe(0);

    const left = await db.select().from(schema.pageViews);
    expect(left.map((r) => `${r.projectId === a.projectId ? "a" : "b"}${r.path}`).sort()).toEqual(["a/new", "b/old"]);
  });
});
