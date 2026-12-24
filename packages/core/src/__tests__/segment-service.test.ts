// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { AccessGuard } from "../access";
import { FormValidationError, NotFoundError, QuotaExceededError, ValidationError } from "../errors";
import type { Logger } from "../logger";
import type { Contact } from "../domain";
import type { ISegmentRepository, WorkflowSteps } from "../ports";
import { MAX_SEGMENTS, type Segment, type SegmentChange, type SegmentSummary } from "../segments";
import { SEGMENT_BATCH, SEGMENT_BUILD_STALE_MS, SEGMENT_FLAPPING_LIMIT, SEGMENT_PREVIEW_CONTACTS, SegmentService } from "../services/segmentService";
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
function setup({ segments = [] as SegmentSummary[], contacts = 0, queued = true, addFails = false, changes = [] as SegmentChange[], untold = [] as Array<SegmentChange & { projectId: number; id: number }>, recent = 0, usedBy = [] as WorkflowSteps[] } = {}) {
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
    lastDidBetween: vi.fn(async () => [{ contactId: 7, lastAt: NOW }]),
    evaluate: vi.fn(async () => changes),
    untoldChanges: vi.fn(async () => untold),
    forgetChange: vi.fn(async (_id: number) => {}),
  } satisfies ISegmentRepository;
  const add = vi.fn(async (_name: string, _data: unknown) => {
    if (addFails) throw new Error("redis down");
    return {} as never;
  });
  const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const access = new AccessGuard({ findById: async (id: number) => (id === 1 ? ({ id: 1, userId: "alice" } as never) : null) });
  const handleEvent = vi.fn(async (_event: Record<string, unknown>) => ({ event: null, duplicate: false }));
  const service = new SegmentService(
    {
      segments: repo,
      workflows: { findStepsByProject: async () => usedBy },
      eventDefinitions: { findByProject: async () => [] },
      contacts: { attributeKeys: async () => ["billing_status"] },
      contactEvents: { eventStats: async () => [{ name: "logged_in", count: 1, lastSeenAt: NOW }], listSince: async () => Array.from({ length: recent }, () => ({ payload: { segment_id: 1 } }) as never) },
    },
    queued ? { add: add as never } : undefined,
    access,
    undefined,
    logger,
    handleEvent as never,
  );
  return { service, repo, add, logger, handleEvent };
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

  it("is not deleted while an automation uses it", async () => {
    const using = (segmentId: number) =>
      ({ id: 3, name: "Welcome to Pro", status: "ACTIVE", live: null, draft: { nodes: [{ id: "t", type: "trigger", data: { event: "segment_entered", segmentId } }], settings: {} } }) as WorkflowSteps;
    const used = setup({ segments: [segment()], usedBy: [using(1)] });
    await expect(used.service.delete("alice", 1)).rejects.toThrow(/Welcome to Pro/);
    expect(used.repo.delete).not.toHaveBeenCalled();
    const free = setup({ segments: [segment()], usedBy: [using(2)] });
    await free.service.delete("alice", 1);
    expect(free.repo.delete).toHaveBeenCalledWith(1);
  });

  it("lists the automations that use it, with what each does", async () => {
    const steps = (id: number, nodes: unknown[], live: unknown[] | null = null) =>
      ({ id, name: `A${id}`, status: live ? "ACTIVE" : "DRAFT", draft: { nodes, settings: {} }, live: live && { nodes: live, settings: {} } }) as unknown as WorkflowSteps;
    const start = (event: string, segmentId: number) => ({ id: "t", type: "trigger", data: { event, segmentId } });
    const asks = { id: "c", type: "condition", data: { conditions: { op: "and", rules: [{ source: "segment", segmentId: 1, in: true }] } } };
    const { service } = setup({
      segments: [segment()],
      usedBy: [
        steps(3, [start("segment_exited", 1), asks]),
        steps(4, [start("segment_entered", 2)]),
        // The draft has left the segment, the live version has not.
        steps(5, [start("segment_entered", 2)], [start("segment_entered", 1)]),
      ],
    });
    expect(await service.uses("alice", 1)).toEqual([
      { workflowId: 3, name: "A3", status: "DRAFT", roles: ["exited", "condition"] },
      { workflowId: 5, name: "A5", status: "ACTIVE", roles: ["entered"] },
    ]);
    await expect(service.uses("mallory", 1)).rejects.toBeInstanceOf(NotFoundError);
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
    expect(repo.lastDidBetween).toHaveBeenCalledTimes(1);
    expect(repo.lastDidBetween).toHaveBeenCalledWith(1, {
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
    repo.lastDidBetween.mockRejectedValueOnce(new Error("db down"));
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

describe("SegmentService: telling automations", () => {
  const change = (patch: Partial<SegmentChange> = {}): SegmentChange => ({ id: 9, segmentId: 1, contactId: 5, entered: true, silent: false, ...patch });

  it("sends who came in and went out as events, once, and forgets the note", async () => {
    const { service, repo, handleEvent } = setup({ segments: [segment()], changes: [change(), change({ id: 10, entered: false })] });
    await service.run({ type: "contact", projectId: 1, contactId: 5 });
    const event = { projectId: 1, contactId: 5, payload: { segment_id: 1, segment_name: "On trial" } };
    expect(handleEvent.mock.calls).toEqual([
      [{ ...event, name: "segment_entered", idempotencyKey: "senlo:segment-change:9" }],
      [{ ...event, name: "segment_exited", idempotencyKey: "senlo:segment-change:10" }],
    ]);
    expect(repo.forgetChange.mock.calls).toEqual([[9], [10]]);
  });

  it("says nothing of a silent change", async () => {
    const { service, repo, handleEvent } = setup({ segments: [segment()], changes: [change({ id: null, silent: true })] });
    await service.refreshContact(1, 5, { silent: true });
    expect(handleEvent).not.toHaveBeenCalled();
    expect(repo.forgetChange).not.toHaveBeenCalled();
  });

  it("keeps the note when that failed, and tells again within the hour", async () => {
    const { service, repo, handleEvent } = setup({ segments: [segment()], untold: [{ ...change(), id: 9, projectId: 1 }] });
    handleEvent.mockRejectedValueOnce(new Error("redis down"));
    await service.run({ type: "check" });
    expect(repo.forgetChange).not.toHaveBeenCalled();
    await service.run({ type: "check" });
    expect(repo.forgetChange).toHaveBeenCalledWith(9);
  });

  it("does not try again what the plan refused", async () => {
    const { service, repo, handleEvent } = setup({ segments: [segment()], changes: [change()] });
    handleEvent.mockRejectedValueOnce(new QuotaExceededError("limit"));
    await service.refreshContact(1, 5);
    expect(repo.forgetChange).toHaveBeenCalledWith(9);
  });

  it("stops telling of a contact who goes in and out over and over", async () => {
    const { service, handleEvent, logger } = setup({ segments: [segment()], changes: [change()], recent: SEGMENT_FLAPPING_LIMIT });
    await service.refreshContact(1, 5);
    expect(handleEvent).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it("answers whether a contact is in it from the rules, not from the worker's list", async () => {
    // Every even contact is on a trial.
    expect(await setup({ segments: [segment()], contacts: 4 }).service.includes(1, 4)).toBe(true);
    expect(await setup({ segments: [segment()], contacts: 5 }).service.includes(1, 5)).toBe(false);
    await expect(setup().service.includes(1, 5)).rejects.toThrow(/does not exist/);
  });
});

describe("SegmentService.createFromApi", () => {
  it("answers a dry run with how many match, and stores nothing", async () => {
    const { service, repo } = setup({ contacts: 10 });
    expect(await service.createFromApi("alice", 1, { name: "On trial", rules: TRIAL }, { dryRun: true })).toEqual({
      segment: null,
      preview: { matching: 5, checked: 10, complete: true },
      warnings: [],
    });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("creates it, and warns of names the workspace has never seen", async () => {
    const { service } = setup();
    const rules: ConditionGroup = {
      op: "and",
      rules: [
        { source: "history", event: "logged_in", did: true },
        { source: "history", event: "loged_in", did: false, withinDays: 14 },
        { op: "or", rules: [{ source: "contact", path: "meta.plann", operator: "exists" }, { source: "contact", path: "email", operator: "exists" }] },
      ],
    };
    const { segment: created, warnings } = await service.createFromApi("alice", 1, { name: "Quiet", rules });
    expect(created).toMatchObject({ name: "Quiet", status: "building" });
    expect(warnings).toEqual([expect.stringContaining('"loged_in"'), expect.stringContaining('"plann"')]);
  });

  it("refuses a taken name with a hint, fields it does not know, and other people", async () => {
    const { service } = setup({ segments: [segment()] });
    await expect(service.createFromApi("alice", 1, { name: "On trial", rules: TRIAL })).rejects.toMatchObject({ code: "DUPLICATE_ENTRY" });
    await expect(service.createFromApi("alice", 1, { name: "x", rules: TRIAL, colour: "red" })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.createFromApi("mallory", 1, { name: "x", rules: TRIAL })).rejects.toBeInstanceOf(NotFoundError);
  });
});
