// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { matchesSegment, type ConditionGroup, type Segment } from "@senlo/core";
import type { Database } from "../client";
import * as schema from "../schema";
import { ContactDirectoryRepository } from "../repositories/contactDirectoryRepository";
import { ContactRepository } from "../repositories/contactRepository";
import { ContactEventRepository } from "../repositories/contactEventRepository";
import { SegmentRepository } from "../repositories/segmentRepository";
import { createTestDb, seedCampaign } from "./test-db";

const TRIAL: ConditionGroup = { op: "and", rules: [{ source: "contact", path: "billing_status", operator: "eq", value: "trialing" }] };
const ACTIVE: ConditionGroup = { op: "and", rules: [{ source: "history", event: "logged_in", did: true, withinDays: 14 }] };

let db: Database;
let close: () => Promise<void>;
let repo: SegmentRepository;
let contacts: ContactRepository;
let projectId: number;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  repo = new SegmentRepository(db);
  contacts = new ContactRepository(db);
  ({ projectId } = await seedCampaign(db));
});

afterEach(async () => {
  await close();
});

const person = async (email: string, meta: Record<string, unknown> = {}, project = projectId) =>
  (await contacts.create({ projectId: project, email, meta })).id;
const evaluate = (contactIds: number[], options: { segmentIds?: number[]; silent?: boolean } = {}) =>
  repo.evaluate({ projectId, contactIds, ...options }, (s, contact, history) => matchesSegment(s.rules, contact, history, new Date()));
const make = async (name: string, rules: ConditionGroup, ready = true): Promise<Segment> => {
  const segment = (await repo.create({ projectId, name, rules }))!;
  if (ready) await repo.finishBuild(segment.id, segment.revision, new Date());
  return segment;
};
const members = async () => Object.fromEntries((await repo.findByProject(projectId)).map((s) => [s.name, s.memberCount]));

describe("segments", () => {
  it("are created building, by names of their own", async () => {
    const segment = await make("On trial", TRIAL, false);
    expect(segment).toMatchObject({ projectId, name: "On trial", rules: TRIAL, status: "building", revision: 1, checkedAt: null });
    expect(await repo.create({ projectId, name: "On trial", rules: ACTIVE })).toBeNull();
    expect(await repo.anyInProject(projectId)).toBe(true);
    expect(await repo.anyInProject(projectId + 1)).toBe(false);
  });

  it("start over with other rules, not with another name", async () => {
    const { id } = await make("On trial", TRIAL);
    expect(await repo.update(id, { name: "Trials" })).toMatchObject({ name: "Trials", status: "ready", revision: 1 });
    expect(await repo.update(id, { rules: ACTIVE })).toMatchObject({ name: "Trials", rules: ACTIVE, status: "building", revision: 2 });
    // The build of the first rules is over.
    expect(await repo.touchBuild(id, 1)).toBe(false);
    await repo.finishBuild(id, 1, new Date());
    expect((await repo.findById(id))?.status).toBe("building");
    expect(await repo.touchBuild(id, 2)).toBe(true);
  });
});

describe("evaluating contacts", () => {
  it("puts in who belongs and takes out who does not, and says it once", async () => {
    const segment = await make("On trial", TRIAL);
    const ann = await person("ann@x.io", { billing_status: "trialing" });
    const bob = await person("bob@x.io");
    const entered = { id: expect.any(Number), segmentId: segment.id, contactId: ann, entered: true, silent: false };
    expect(await evaluate([ann, bob])).toEqual([entered]);
    expect(await evaluate([ann, bob])).toEqual([]);
    expect(await members()).toEqual({ "On trial": 1 });

    await contacts.mergeAttributes(ann, { billing_status: "active" });
    expect(await evaluate([ann])).toEqual([{ ...entered, entered: false }]);
    expect(await members()).toEqual({ "On trial": 0 });
  });

  it("reads what each contact did", async () => {
    await make("Active", ACTIVE);
    const ann = await person("ann@x.io");
    const bob = await person("bob@x.io");
    await new ContactEventRepository(db).record({ projectId, contactId: ann, name: "logged_in", payload: {} });
    expect((await evaluate([ann, bob])).map((c) => c.contactId)).toEqual([ann]);
  });

  it("is silent while the segment is built, and when asked to be", async () => {
    const building = await make("New", TRIAL, false);
    const ready = await make("Old", TRIAL);
    const ann = await person("ann@x.io", { billing_status: "trialing" });
    const bob = await person("bob@x.io", { billing_status: "trialing" });
    const silent = Object.fromEntries((await evaluate([ann])).map((c) => [c.segmentId, c.silent]));
    expect(silent).toEqual({ [building.id]: true, [ready.id]: false });
    expect((await evaluate([bob], { silent: true })).every((c) => c.silent)).toBe(true);
  });

  it("keeps a note of a change until it is forgotten, and none of a silent one", async () => {
    await make("On trial", TRIAL);
    const ann = await person("ann@x.io", { billing_status: "trialing" });
    const bob = await person("bob@x.io", { billing_status: "trialing" });
    const [change] = await evaluate([ann]);
    expect(await evaluate([bob], { silent: true })).toMatchObject([{ id: null, silent: true }]);
    const later = new Date(Date.now() + 60_000);
    expect(await repo.untoldChanges(later, 10)).toEqual([{ ...change, projectId }]);
    expect(await repo.untoldChanges(new Date(0), 10)).toEqual([]);
    await repo.forgetChange(change.id!);
    expect(await repo.untoldChanges(later, 10)).toEqual([]);
  });

  it("looks only at the segments asked for, and never at another project's contacts", async () => {
    const one = await make("One", TRIAL);
    await make("Two", TRIAL);
    const ann = await person("ann@x.io", { billing_status: "trialing" });
    const other = await seedCampaign(db);
    const stranger = await person("eve@x.io", { billing_status: "trialing" }, other.projectId);
    expect((await evaluate([ann, stranger], { segmentIds: [one.id] })).map((c) => c.contactId)).toEqual([ann]);
    expect(await members()).toEqual({ One: 1, Two: 0 });
  });

  it("forgets deleted contacts and segments", async () => {
    const { id } = await make("On trial", TRIAL);
    const ann = await person("ann@x.io", { billing_status: "trialing" });
    const bob = await person("bob@x.io", { billing_status: "trialing" });
    await evaluate([ann, bob]);
    await contacts.delete(ann);
    expect(await members()).toEqual({ "On trial": 1 });
    await repo.delete(id);
    expect(await db.select().from(schema.segmentMembers)).toEqual([]);
  });
});

it("shows who is in a segment, and which segments a contact is in", async () => {
  const trial = await make("On trial", TRIAL);
  const same = await make("Also on trial", TRIAL);
  const ann = await person("ann@x.io", { billing_status: "trialing" });
  const bob = await person("bob@x.io", { billing_status: "trialing" });
  const eve = await person("eve@x.io");
  await evaluate([ann, bob, eve]);
  const directory = new ContactDirectoryRepository(db);
  expect((await directory.list(projectId, { segmentId: trial.id, limit: 10 })).map((c) => c.id)).toEqual([bob, ann]);
  expect(await directory.count(projectId, { segmentId: trial.id })).toBe(2);
  expect(await directory.count(projectId, { segmentId: trial.id, search: "ann" })).toBe(1);
  expect(await repo.countMembers(trial.id)).toBe(2);
  expect(await repo.ofContact(ann)).toEqual([
    { id: same.id, name: "Also on trial" },
    { id: trial.id, name: "On trial" },
  ]);
  expect(await repo.ofContact(eve)).toEqual([]);
});

it("reads contacts with what they did, newest first", async () => {
  const ann = await person("ann@x.io");
  const bob = await person("bob@x.io");
  const events = new ContactEventRepository(db);
  await events.record({ projectId, contactId: ann, name: "logged_in", payload: {} });
  await events.record({ projectId, contactId: ann, name: "other", payload: {} });
  const [first, second] = await repo.contactsWithHistory(projectId, { events: ["logged_in"], limit: 10 });
  expect([first.contact.id, second.contact.id]).toEqual([bob, ann]);
  expect(first.history.size).toBe(0);
  expect([...second.history]).toEqual([["logged_in", { count: 1, lastAt: expect.any(Date) }]]);
  expect(await repo.contactsWithHistory(projectId, { events: [], beforeId: bob, limit: 10 })).toHaveLength(1);
  expect((await repo.contactsWithHistory(projectId, { events: [], contactIds: [ann], limit: 10 })).map((p) => p.contact.id)).toEqual([ann]);
});

it("finds contacts by when they last did something, in pages", async () => {
  const at = (day: number) => new Date(`2026-12-${String(day).padStart(2, "0")}T00:00:00Z`);
  const ids: number[] = [];
  for (const day of [1, 2, 3, 4]) {
    const contactId = await person(`c${day}@x.io`);
    ids.push(contactId);
    await db.insert(schema.contactEventStats).values({ contactId, projectId, name: "logged_in", count: 1, firstAt: at(day), lastAt: at(day) });
  }
  const span = { event: "logged_in", from: at(2), before: at(4) };
  expect(await repo.lastDidBetween(projectId, { ...span, afterId: 0, limit: 10 })).toEqual([
    { contactId: ids[1], lastAt: at(2) },
    { contactId: ids[2], lastAt: at(3) },
  ]);
  expect(await repo.lastDidBetween(projectId, { ...span, afterId: 0, limit: 1 })).toMatchObject([{ contactId: ids[1] }]);
  expect(await repo.lastDidBetween(projectId, { ...span, afterId: ids[1], limit: 1 })).toMatchObject([{ contactId: ids[2] }]);
  expect(await repo.contactIds(projectId, { afterId: ids[0], limit: 2 })).toEqual([ids[1], ids[2]]);
});
