// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Queue } from "bullmq";
import { AccessGuard } from "../access";
import { auditActor, type Caller } from "../caller";
import { FormValidationError, NotFoundError, QuotaExceededError, ValidationError } from "../errors";
import { ServiceHooks } from "../hooks";
import { consoleLogger, logError, type Logger } from "../logger";
import type { ContactChangeListener, IContactEventRepository, ISegmentRepository, IWorkflowRepository } from "../ports";
import type { SegmentJobData } from "../queue/types";
import {
  CreateSegmentSchema,
  MAX_SEGMENTS,
  SegmentRulesSchema,
  daysBefore,
  matchesSegment,
  segmentEvents,
  segmentWindows,
  type Segment,
  type SegmentChange,
  type SegmentPreview,
  type SegmentSummary,
} from "../segments";
import { parseInput } from "../validation";
import { segmentIdsOf } from "../workflow-segments";
import type { AutomationService } from "./automationService";

/** Contacts checked in one transaction. */
export const SEGMENT_BATCH = 500;

/** The most contacts a preview looks at: it answers while the user waits. */
export const SEGMENT_PREVIEW_CONTACTS = 20_000;

/** A build that got no further for this long lost its job, and is queued again. */
export const SEGMENT_BUILD_STALE_MS = 15 * 60 * 1000;

/** A change noted but not told of for this long is told of by the hourly check. */
export const SEGMENT_UNTOLD_MS = 10 * 60 * 1000;

/** How often in an hour one contact may enter (or leave) one segment before automations are no longer told: two of them may be undoing each other's work. */
export const SEGMENT_FLAPPING_LIMIT = 10;

export interface SegmentRepositories {
  segments: ISegmentRepository;
  workflows: Pick<IWorkflowRepository, "findStepsByProject">;
  contactEvents: Pick<IContactEventRepository, "listSince">;
}

/**
 * The segments of a workspace and who is in them. Every change of a contact
 * queues a check of that contact; a new segment, or one with other rules,
 * is built over all contacts; rules with a span of time are checked every
 * hour, only for those whose span has run out. Automations are told of who
 * came in and went out, except when that was no change of the contact.
 */
export class SegmentService {
  constructor(
    private readonly repos: SegmentRepositories,
    /** Without it segments cannot be made, and none is kept up to date. */
    private readonly queue: Pick<Queue<SegmentJobData>, "add"> | undefined,
    private readonly access: AccessGuard,
    private readonly hooks: ServiceHooks = ServiceHooks.none,
    private readonly logger: Logger = consoleLogger,
    /** Where entering and leaving goes as an event. Called late: automations need the segments first. */
    private readonly handleEvent: AutomationService["handleEvent"] | null = null,
  ) {}

  async list(caller: Caller, projectId: number): Promise<SegmentSummary[]> {
    await this.access.requireProject(caller, projectId, "read");
    return this.repos.segments.findByProject(projectId);
  }

  async get(caller: Caller, id: number): Promise<SegmentSummary> {
    const segment = await this.require(caller, id, "read");
    return { ...segment, memberCount: await this.repos.segments.countMembers(id) };
  }

  /** How many contacts match rules that are not saved yet. Of a large workspace only the newest contacts are looked at. */
  async preview(caller: Caller, projectId: number, rawRules: unknown): Promise<SegmentPreview> {
    await this.access.requireProject(caller, projectId, "read");
    const rules = parseInput(SegmentRulesSchema, rawRules);
    const now = new Date();
    const events = segmentEvents(rules);
    let matching = 0;
    let checked = 0;
    let beforeId: number | undefined;
    while (checked < SEGMENT_PREVIEW_CONTACTS) {
      const people = await this.repos.segments.contactsWithHistory(projectId, { events, beforeId, limit: SEGMENT_BATCH });
      checked += people.length;
      matching += people.filter(({ contact, history }) => matchesSegment(rules, contact, history, now)).length;
      if (people.length < SEGMENT_BATCH) return { matching, checked, complete: true };
      beforeId = people[people.length - 1].contact.id;
    }
    return { matching, checked, complete: false };
  }

  /** Who belongs in it is found out by the worker; nobody counts as having entered. */
  async create(caller: Caller, projectId: number, rawInput: unknown): Promise<Segment> {
    await this.access.requireProject(caller, projectId, "write");
    if (!this.queue) throw new ValidationError("This server has no worker queue for segments.");
    const input = parseInput(CreateSegmentSchema, rawInput);
    if ((await this.repos.segments.findByProject(projectId)).length >= MAX_SEGMENTS) {
      throw new ValidationError(`A workspace can have up to ${MAX_SEGMENTS} segments.`);
    }
    const segment = await this.repos.segments.create({ projectId, ...input });
    if (!segment) throw nameTaken(input.name);
    await this.queueBuild(segment);
    await this.audit(caller, "created", segment);
    return segment;
  }

  /** Other rules build it anew, silently; a new name does not. */
  async update(caller: Caller, id: number, rawInput: unknown): Promise<Segment> {
    const existing = await this.require(caller, id, "write");
    const { name, rules } = parseInput(CreateSegmentSchema, { name: existing.name, rules: existing.rules, ...(rawInput as object) });
    if (name !== existing.name) {
      const others = await this.repos.segments.findByProject(existing.projectId);
      if (others.some((s) => s.id !== id && s.name === name)) throw nameTaken(name);
    }
    const otherRules = canonical(rules) !== canonical(existing.rules);
    const segment = await this.repos.segments.update(id, { name, ...(otherRules ? { rules } : {}) });
    if (!segment) throw new NotFoundError("Segment");
    if (otherRules) await this.queueBuild(segment);
    await this.audit(caller, "updated", segment);
    return segment;
  }

  async delete(caller: Caller, id: number): Promise<void> {
    const segment = await this.require(caller, id, "write");
    const users = (await this.repos.workflows.findStepsByProject(segment.projectId)).filter(({ draft, live }) =>
      [draft, live].some((graph) => graph && segmentIdsOf(graph.nodes).includes(id)),
    );
    if (users.length > 0) {
      const names = users.map((u) => `"${u.name}"`).join(", ");
      throw new ValidationError(`${users.length === 1 ? "An automation uses" : "Automations use"} this segment: ${names}. Take it out there first.`);
    }
    await this.repos.segments.delete(id);
    await this.audit(caller, "deleted", segment);
  }

  /** Queues a check of the contact, when the project has segments. The change itself is done, so a failure is only logged. */
  readonly contactChanged: ContactChangeListener = async (projectId, contactId) => {
    if (!this.queue) return;
    try {
      if (!(await this.repos.segments.anyInProject(projectId))) return;
      await this.queue.add("contact", { type: "contact", projectId, contactId });
    } catch (error) {
      logError(this.logger, "Could not queue a contact's segments", error, { projectId, contactId });
    }
  };

  /** Whether the contact belongs in the segment right now: a condition does not wait for the worker to have noticed. */
  async includes(segmentId: number, contactId: number): Promise<boolean> {
    const segment = await this.repos.segments.findById(segmentId);
    if (!segment) throw new Error("The segment this step checks does not exist any more");
    const [person] = await this.repos.segments.contactsWithHistory(segment.projectId, {
      events: segmentEvents(segment.rules),
      contactIds: [contactId],
      limit: 1,
    });
    return person !== undefined && matchesSegment(segment.rules, person.contact, person.history, new Date());
  }

  /** The worker's side: one job of the segment queue. */
  async run(job: SegmentJobData): Promise<void> {
    switch (job.type) {
      case "contact":
        await this.refreshContact(job.projectId, job.contactId);
        return;
      case "build":
        return this.build(job.segmentId, job.revision);
      case "check":
        await this.tellUntold();
        return this.checkPassedTime();
    }
  }

  /** Checks one contact against all segments of its project. `silent` for contacts an import brings. */
  async refreshContact(projectId: number, contactId: number, { silent = false } = {}): Promise<SegmentChange[]> {
    return this.evaluate({ projectId, contactIds: [contactId], silent });
  }

  /** Checks every contact against a segment's rules. Safe to run twice; stops when the rules have changed since. */
  async build(segmentId: number, revision: number): Promise<void> {
    const segment = await this.repos.segments.findById(segmentId);
    if (!segment || segment.revision !== revision || segment.status !== "building") return;
    // Before the first contact is read: what runs out during the build is left to the next check.
    const startedAt = new Date();
    const { projectId } = segment;
    let afterId = 0;
    while (await this.repos.segments.touchBuild(segmentId, revision)) {
      const contactIds = await this.repos.segments.contactIds(projectId, { afterId, limit: SEGMENT_BATCH });
      if (contactIds.length > 0) await this.evaluate({ projectId, contactIds, segmentIds: [segmentId], silent: true });
      if (contactIds.length < SEGMENT_BATCH) {
        await this.repos.segments.finishBuild(segmentId, revision, startedAt);
        return;
      }
      afterId = contactIds[contactIds.length - 1];
    }
  }

  /** Every hour: contacts whose "in the last N days" ran out since the last check. Also queues builds that lost their job. */
  async checkPassedTime(now: Date = new Date()): Promise<void> {
    let afterId = 0;
    for (;;) {
      const segments = await this.repos.segments.listAll({ afterId, limit: 100 });
      if (segments.length === 0) return;
      afterId = segments[segments.length - 1].id;
      for (const segment of segments) {
        try {
          if (segment.status === "ready") await this.checkSegment(segment, now);
          else if (now.getTime() - segment.buildProgressAt.getTime() > SEGMENT_BUILD_STALE_MS) await this.queueBuild(segment);
        } catch (error) {
          // The next hour starts from where this one did.
          logError(this.logger, "Could not check a segment", error, { segmentId: segment.id });
        }
      }
    }
  }

  private async checkSegment({ id, projectId, revision, rules, checkedAt }: Segment, now: Date): Promise<void> {
    const windows = segmentWindows(rules);
    if (windows.length === 0 || !checkedAt) return;
    for (const { event, days } of windows) {
      const span = { event, from: daysBefore(checkedAt, days), before: daysBefore(now, days), limit: SEGMENT_BATCH };
      let afterId = 0;
      for (;;) {
        const contactIds = await (await this.repos.segments.lastDidBetween(projectId, { ...span, afterId })).map((c) => c.contactId);
        if (contactIds.length > 0) await this.evaluate({ projectId, contactIds, segmentIds: [id] });
        if (contactIds.length < SEGMENT_BATCH) break;
        afterId = contactIds[contactIds.length - 1];
      }
    }
    await this.repos.segments.markChecked(id, revision, now);
  }

  private async evaluate(options: Parameters<ISegmentRepository["evaluate"]>[0]): Promise<SegmentChange[]> {
    const changes = await this.repos.segments.evaluate(options, (segment, contact, history) =>
      matchesSegment(segment.rules, contact, history, new Date()),
    );
    for (const change of changes) if (change.id !== null) await this.tell({ ...change, id: change.id, projectId: options.projectId });
    return changes;
  }

  /** Changes whose process stopped before automations knew. */
  private async tellUntold(): Promise<void> {
    const before = new Date(Date.now() - SEGMENT_UNTOLD_MS);
    for (const change of await this.repos.segments.untoldChanges(before, SEGMENT_BATCH)) await this.tell(change);
  }

  /** The change as an event of the contact. One that could not be sent keeps its note, for the hourly check. */
  private async tell({ id, projectId, segmentId, contactId, entered }: SegmentChange & { id: number; projectId: number }): Promise<void> {
    if (!this.handleEvent) return;
    const name = entered ? "segment_entered" : "segment_exited";
    try {
      const segment = await this.repos.segments.findById(segmentId);
      const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
      const recent = (await this.repos.contactEvents.listSince(contactId, name, hourAgo, 100)).filter((e) => e.payload.segment_id === segmentId);
      if (segment && recent.length >= SEGMENT_FLAPPING_LIMIT) {
        this.logger.warn("A contact keeps entering and leaving a segment: automations are not told", { segmentId, contactId });
      } else if (segment) {
        await this.handleEvent({
          projectId,
          contactId,
          name,
          payload: { segment_id: segmentId, segment_name: segment.name },
          idempotencyKey: `senlo:segment-change:${id}`,
        });
      }
    } catch (error) {
      // The plan's limit: said again in an hour it would be the same.
      if (!(error instanceof QuotaExceededError)) {
        logError(this.logger, "Could not tell automations of a segment change", error, { segmentId, contactId });
        return;
      }
    }
    await this.repos.segments.forgetChange(id);
  }

  /** A failure is only logged: the hourly check finds a build that does not go on. */
  private async queueBuild({ id, revision }: Segment): Promise<void> {
    try {
      await this.queue?.add("build", { type: "build", segmentId: id, revision });
    } catch (error) {
      logError(this.logger, "Could not queue a segment's build", error, { segmentId: id });
    }
  }

  private async require(caller: Caller, id: number, level: "read" | "write"): Promise<Segment> {
    return this.access.requireInProject(caller, await this.repos.segments.findById(id), "Segment", level);
  }

  private audit(caller: Caller, verb: string, { id, projectId, name }: Segment) {
    return this.hooks.audit({
      actor: auditActor(caller),
      action: `segment.${verb}`,
      target: { type: "segment", id, projectId },
      details: { name },
    });
  }
}

const nameTaken = (name: string) => FormValidationError.field("name", `There is a segment named "${name}" already`);

/** The same text for the same rules: jsonb gives keys back in an order of its own. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );
}
