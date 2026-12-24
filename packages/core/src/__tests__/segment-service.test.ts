// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { AccessGuard } from "../access";
import { FormValidationError, NotFoundError, ValidationError } from "../errors";
import type { Logger } from "../logger";
import type { Contact } from "../domain";
import type { ISegmentRepository } from "../ports";
import { MAX_SEGMENTS, type Segment, type SegmentSummary } from "../segments";
import { SEGMENT_BATCH, SEGMENT_BUILD_STALE_MS, SEGMENT_PREVIEW_CONTACTS, SegmentService } from "../services/segmentService";
import type { ConditionGroup } from "../workflow-conditions";

const NOW = new Date("2026-12-24T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const before = (ms: number) => new Date(NOW.getTime() - ms);
const TRIAL: ConditionGroup = { op: "and", rules: [{ source: "contact", path: "billing_status", operator: "eq", value: "trialing" }] };
const IDLE: ConditionGroup = { op: "and", rules: [{ source: "history", event: "logged_in", did: false, withinDays: 14 }] };

const segment = (patch: Partial<Segment> = {}): SegmentSummary => ({
  id: 1,
  projectId: 1,
  name: "On trial",
  rules: TRIAL,
  status: "ready",
  revision: 1,
  buildProgressAt: before(HOUR),
  checkedAt: before(HOUR),
  createdAt: before(HOUR),
  updatedAt: before(HOUR),
  memberCount: 0,
  ...patch,
});

/** alice owns project 1. */
function setup({ segments = [] as SegmentSummary[], contacts = 0, queued = true, addFails = false } = {}) {
  const repo = {
    findByProject: vi.fn(async () => segments),
    findById: vi.fn(async (id: number) => segments.find((s) => s.id === id) ?? null),
    countMembers: vi.fn(async () => 12),
    ofContact: vi.fn(async () => []),
    // Every other contact is on a trial.
    contactsWithHistory: vi.fn(async (_projectId: number, { beforeId = contacts + 1, limit }: { beforeId?: number; limit: number }) =>
      Array.from({ length: Math.min(limit, beforeId - 1) }, (_, i) => {
        const id = beforeId - 1 - i;
        const meta = { billing_status: id % 2 ? "active" : "trialing" };
        return { contact: { id, projectId: 1, email: `c${id}@x.io`, meta } as unknown as Contact, history: new Map() };
      }),
    ),
    anyInProject: vi.fn(async () => segments.length > 0),
    listAll: vi.fn(async ({ afterId }: { afterId: number }) => segments.filter((s) => s.id > afterId)),
    create: vi.fn(async (data) => (segments.some((s) => s.name === data.name) ? null : segment({ ...data, status: "building" }))),
    update: vi.fn(async (id, data) => segment({ id, ...data, ...(data.rules ? { status: "building", revision: 2 } : {}) })),
    delete: vi.fn(async () => {}),
    touchBuild: vi.fn(async () => true),
    finishBuild: vi.fn(async () => {}),
    markChecked: vi.fn(async () => {}),
    contactIds: vi.fn(async (_projectId: number, { afterId, limit }: { afterId: number; limit: number }) =>
      Array.from({ length: Math.min(limit, Math.max(0, contacts - afterId)) }, (_, i) => afterId + i + 1),
    ),
    contactIdsByLastEvent: vi.fn(async () => [7]),
    evaluate: vi.fn(async () => []),
  } satisfies ISegmentRepository;
  const add = vi.fn(async (_name: string, _data: unknown) => {
    if (addFails) throw new Error("redis down");
    return {} as never;
  });
  const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const access = new AccessGuard({ findById: async (id: number) => (id === 1 ? ({ id: 1, userId: "alice" } as never) : null) });
  const service = new SegmentService({ segments: repo }, queued ? { add: add as never } : undefined, access, undefined, logger);
  return { service, repo, add, logger };
}

describe("SegmentService: making segments", () => {
  it("stores one and queues its build", async () => {
    const { service, repo, add } = setup();
    await service.create("alice", 1, { name: " On trial ", rules: TRIAL });
    expect(repo.create).toHaveBeenCalledWith({ projectId: 1, name: "On trial", rules: TRIAL });
    expect(add).toHaveBeenCalledWith("build", { type: "build", segmentId: 1, revision: 1 });
  });

  it("refuses a taken name, bad rules, one too many, and a server with no worker", async () => {
    const input = { name: "On trial", rules: TRIAL };
    await expect(setup({ segments: [segment()] }).service.create("alice", 1, input)).rejects.toBeInstanceOf(FormValidationError);
    await expect(setup().service.create("alice", 1, { name: "x", rules: {} })).rejects.toBeInstanceOf(FormValidationError);
    const full = Array.from({ length: MAX_SEGMENTS }, (_, i) => segment({ id: i + 1, name: `s${i}` }));
    await expect(setup({ segments: full }).service.create("alice", 1, input)).rejects.toBeInstanceOf(ValidationError);
    await expect(setup({ queued: false }).service.create("alice", 1, input)).rejects.toBeInstanceOf(ValidationError);
  });

  it("builds again for other rules only", async () => {
    const { service, repo, add } = setup({ segments: [segment()] });
    // The same rules with their keys in another order, as jsonb returns them.
    await service.update("alice", 1, { name: "Trials", rules: { rules: [{ value: "trialing", path: "billing_status", operator: "eq", source: "contact" }], op: "and" } });
    expect(repo.update).toHaveBeenLastCalledWith(1, { name: "Trials" });
    expect(add).not.toHaveBeenCalled();
    await service.update("alice", 1, { rules: IDLE });
    expect(repo.update).toHaveBeenLastCalledWith(1, { name: "On trial", rules: IDLE });
    expect(add).toHaveBeenCalledWith("build", { type: "build", segmentId: 1, revision: 2 });
  });

  it("does not take the name of another one", async () => {
    const { service } = setup({ segments: [segment(), segment({ id: 2, name: "Paying" })] });
    await expect(service.update("alice", 1, { name: "Paying" })).rejects.toBeInstanceOf(FormValidationError);
  });

  it("says how many are in it", async () => {
    expect(await setup({ segments: [segment()] }).service.get("alice", 1)).toMatchObject({ name: "On trial", memberCount: 12 });
  });

  it("is closed to others", async () => {
    const { service, repo } = setup({ segments: [segment()] });
    for (const call of [
      () => service.list("mallory", 1),
      () => service.get("mallory", 1),
      () => service.create("mallory", 1, { name: "x", rules: TRIAL }),
      () => service.update("mallory", 1, { name: "x" }),
      () => service.delete("mallory", 1),
      () => service.preview("mallory", 1, TRIAL),
      () => service.get("alice", 9),
    ]) {
      await expect(call()).rejects.toBeInstanceOf(NotFoundError);
    }
    expect(repo.delete).not.toHaveBeenCalled();
  });
});

describe("SegmentService: trying rules out", () => {
  it("counts who matches, page by page, and saves nothing", async () => {
    const { service, repo } = setup({ contacts: SEGMENT_BATCH + 4 });
    expect(await service.preview("alice", 1, TRIAL)).toEqual({ matching: SEGMENT_BATCH / 2 + 2, checked: SEGMENT_BATCH + 4, complete: true });
    expect(repo.contactsWithHistory).toHaveBeenCalledTimes(2);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("stops at the newest contacts of a large workspace", async () => {
    const { service } = setup({ contacts: SEGMENT_PREVIEW_CONTACTS + 1000 });
    expect(await service.preview("alice", 1, TRIAL)).toMatchObject({ checked: SEGMENT_PREVIEW_CONTACTS, complete: false });
  });

  it("refuses rules that are not finished", async () => {
    await expect(setup().service.preview("alice", 1, { op: "and", rules: [] })).rejects.toBeInstanceOf(FormValidationError);
  });
});

describe("SegmentService: keeping them up to date", () => {
  it("queues a changed contact, only where there are segments, and never fails the change", async () => {
    const some = setup({ segments: [segment()] });
    await some.service.contactChanged(1, 5);
    expect(some.add).toHaveBeenCalledWith("contact", { type: "contact", projectId: 1, contactId: 5 });

    const none = setup();
    await none.service.contactChanged(1, 5);
    expect(none.add).not.toHaveBeenCalled();

    const down = setup({ segments: [segment()], addFails: true });
    await down.service.contactChanged(1, 5);
    expect(down.logger.error).toHaveBeenCalled();
  });

  it("builds over all contacts in batches, silently, then is ready", async () => {
    const { service, repo } = setup({ segments: [segment({ status: "building" })], contacts: SEGMENT_BATCH + 3 });
    await service.run({ type: "build", segmentId: 1, revision: 1 });
    const sizes = (repo.evaluate.mock.calls as unknown as Array<[{ contactIds: number[]; silent: boolean; segmentIds: number[] }]>).map(([o]) => {
      expect(o).toMatchObject({ segmentIds: [1], silent: true });
      return o.contactIds.length;
    });
    expect(sizes).toEqual([SEGMENT_BATCH, 3]);
    expect(repo.finishBuild).toHaveBeenCalledWith(1, 1, expect.any(Date));
  });

  it("drops a build of rules that were changed, before it or during it", async () => {
    const changed = setup({ segments: [segment({ status: "building", revision: 2 })], contacts: 3 });
    await changed.service.run({ type: "build", segmentId: 1, revision: 1 });
    const during = setup({ segments: [segment({ status: "building" })], contacts: 3 });
    during.repo.touchBuild.mockResolvedValue(false);
    await during.service.run({ type: "build", segmentId: 1, revision: 1 });
    for (const { repo } of [changed, during]) {
      expect(repo.evaluate).not.toHaveBeenCalled();
      expect(repo.finishBuild).not.toHaveBeenCalled();
    }
  });

  it("checks every hour only those whose days ran out since the last time", async () => {
    const { service, repo } = setup({ segments: [segment(), segment({ id: 2, rules: IDLE })] });
    await service.checkPassedTime(NOW);
    const fortnight = 14 * 24 * HOUR;
    expect(repo.contactIdsByLastEvent).toHaveBeenCalledTimes(1);
    expect(repo.contactIdsByLastEvent).toHaveBeenCalledWith(1, {
      event: "logged_in",
      from: before(fortnight + HOUR),
      before: before(fortnight),
      afterId: 0,
      limit: SEGMENT_BATCH,
    });
    expect(repo.evaluate).toHaveBeenCalledWith({ projectId: 1, contactIds: [7], segmentIds: [2] }, expect.any(Function));
    expect(repo.markChecked.mock.calls).toEqual([[2, 1, NOW]]);
  });

  it("goes on after a failure, and leaves that segment's hour for the next time", async () => {
    const { service, repo, logger } = setup({ segments: [segment({ rules: IDLE }), segment({ id: 2, rules: IDLE })] });
    repo.contactIdsByLastEvent.mockRejectedValueOnce(new Error("db down"));
    await service.checkPassedTime(NOW);
    expect(repo.markChecked.mock.calls).toEqual([[2, 1, NOW]]);
    expect(logger.error).toHaveBeenCalled();
  });

  it("queues a build again that lost its job", async () => {
    const { service, add } = setup({
      segments: [
        segment({ status: "building", buildProgressAt: before(SEGMENT_BUILD_STALE_MS + 1) }),
        segment({ id: 2, status: "building", buildProgressAt: before(1000) }),
      ],
    });
    await service.checkPassedTime(NOW);
    expect(add.mock.calls).toEqual([["build", { type: "build", segmentId: 1, revision: 1 }]]);
  });
});
