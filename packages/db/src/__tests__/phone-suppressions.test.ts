// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Database } from "../client";
import * as schema from "../schema";
import { ContactRepository } from "../repositories/contactRepository";
import { PhoneSuppressionRepository } from "../repositories/phoneSuppressionRepository";
import { createTestDb } from "./test-db";

const PHONE = "+14155552671";

let db: Database;
let close: () => Promise<void>;
let suppressions: PhoneSuppressionRepository;
let contacts: ContactRepository;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  suppressions = new PhoneSuppressionRepository(db);
  contacts = new ContactRepository(db);
});

afterEach(async () => {
  await close();
});

async function project() {
  const userId = `user-${Math.random().toString(36).slice(2)}`;
  await db.insert(schema.users).values({ id: userId, email: `${userId}@example.com` });
  const [row] = await db.insert(schema.projects).values({ userId, name: "Project" }).returning();
  return row.id;
}

describe("phone suppressions", () => {
  it("blocks a number in its project only", async () => {
    const a = await project();
    const b = await project();
    const added = await suppressions.add({ projectId: a, phone: PHONE, reason: "OPT_OUT", detail: "Twilio error 21610" });
    expect(added).toMatchObject({ projectId: a, phone: PHONE, reason: "OPT_OUT", detail: "Twilio error 21610" });
    expect(await suppressions.find(a, PHONE)).toMatchObject({ reason: "OPT_OUT" });
    expect(await suppressions.find(b, PHONE)).toBeNull();
    expect(await suppressions.find(a, "+380501234567")).toBeNull();
    expect((await suppressions.findByProject(a)).map((s) => s.phone)).toEqual([PHONE]);
    expect(await suppressions.findByProject(b)).toEqual([]);
  });

  it("keeps one row per number: a later block replaces the reason", async () => {
    const a = await project();
    await suppressions.add({ projectId: a, phone: PHONE, reason: "INVALID" });
    await suppressions.add({ projectId: a, phone: PHONE, reason: "OPT_OUT", detail: "Twilio error 30630" });
    expect(await db.select().from(schema.phoneSuppressions)).toHaveLength(1);
    expect(await suppressions.find(a, PHONE)).toMatchObject({ reason: "OPT_OUT", detail: "Twilio error 30630" });
  });

  it("removes a block, or only a block of one reason", async () => {
    const a = await project();
    await suppressions.add({ projectId: a, phone: PHONE, reason: "INVALID" });
    // An opt-in lifts an opt-out, not an invalid number.
    expect(await suppressions.remove(a, PHONE, "OPT_OUT")).toBe(false);
    expect(await suppressions.find(a, PHONE)).not.toBeNull();
    expect(await suppressions.remove(a, PHONE)).toBe(true);
    expect(await suppressions.find(a, PHONE)).toBeNull();
    expect(await suppressions.remove(a, PHONE)).toBe(false);
  });

  it("goes with its project", async () => {
    const a = await project();
    await suppressions.add({ projectId: a, phone: PHONE, reason: "OPT_OUT" });
    await db.delete(schema.projects).where(eq(schema.projects.id, a));
    expect(await db.select().from(schema.phoneSuppressions)).toEqual([]);
  });
});

describe("a contact's SMS opt-out", () => {
  it("is off until set, is apart from the email unsubscribe, and survives an upsert that does not name it", async () => {
    const projectId = await project();
    const created = await contacts.upsert({ projectId, email: "ann@x.io", phone: PHONE });
    expect(created).toMatchObject({ smsOptedOut: false, smsOptedOutAt: null, unsubscribed: false });

    const at = new Date("2026-12-08T10:00:00Z");
    const out = await contacts.update(created.id, { smsOptedOut: true, smsOptedOutAt: at });
    expect(out).toMatchObject({ smsOptedOut: true, smsOptedOutAt: at, unsubscribed: false });

    const renamed = await contacts.upsert({ projectId, email: "ann@x.io", name: "Ann" });
    expect(renamed).toMatchObject({ name: "Ann", smsOptedOut: true, smsOptedOutAt: at });

    const back = await contacts.upsert({ projectId, email: "ann@x.io", smsOptedOut: false, smsOptedOutAt: null });
    expect(back).toMatchObject({ smsOptedOut: false, smsOptedOutAt: null });

    await contacts.unsubscribe(created.id);
    expect(await contacts.findById(created.id)).toMatchObject({ unsubscribed: true, smsOptedOut: false });
  });

  it("a contact can be created opted out", async () => {
    const projectId = await project();
    const at = new Date("2026-12-08T10:00:00Z");
    expect(await contacts.upsert({ projectId, email: "bob@x.io", smsOptedOut: true, smsOptedOutAt: at })).toMatchObject({
      smsOptedOut: true,
      smsOptedOutAt: at,
    });
  });
});
