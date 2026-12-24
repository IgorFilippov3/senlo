// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, asc, count, eq, gt, gte, inArray, lt, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  segmentEvents,
  type ConditionGroup,
  type ContactHistory,
  type ISegmentRepository,
  type Segment,
  type SegmentChange,
  type SegmentSummary,
} from "@senlo/core";
import * as schema from "../schema";
import { contactEventStats, contacts, segmentMembers, segments } from "../schema";
import { contactOf } from "./contactRepository";

/** Segments (`segments`) and who is in them (`segment_members`). */
export class SegmentRepository implements ISegmentRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  private toEntity(row: typeof segments.$inferSelect): Segment {
    return { ...row, rules: row.rules as ConditionGroup, status: row.status as Segment["status"] };
  }

  async findByProject(projectId: number): Promise<SegmentSummary[]> {
    const [rows, counts] = await Promise.all([
      this.db.select().from(segments).where(eq(segments.projectId, projectId)).orderBy(asc(segments.name)),
      this.db
        .select({ id: segmentMembers.segmentId, members: count() })
        .from(segmentMembers)
        .innerJoin(segments, eq(segments.id, segmentMembers.segmentId))
        .where(eq(segments.projectId, projectId))
        .groupBy(segmentMembers.segmentId),
    ]);
    const membersOf = new Map(counts.map((c) => [c.id, c.members]));
    return rows.map((row) => ({ ...this.toEntity(row), memberCount: membersOf.get(row.id) ?? 0 }));
  }

  async findById(id: number): Promise<Segment | null> {
    const [row] = await this.db.select().from(segments).where(eq(segments.id, id));
    return row ? this.toEntity(row) : null;
  }

  async anyInProject(projectId: number): Promise<boolean> {
    const [row] = await this.db.select({ id: segments.id }).from(segments).where(eq(segments.projectId, projectId)).limit(1);
    return Boolean(row);
  }

  async listAll({ afterId, limit }: { afterId: number; limit: number }): Promise<Segment[]> {
    const rows = await this.db.select().from(segments).where(gt(segments.id, afterId)).orderBy(asc(segments.id)).limit(limit);
    return rows.map((row) => this.toEntity(row));
  }

  async create({ projectId, name, rules }: Pick<Segment, "projectId" | "name" | "rules">): Promise<Segment | null> {
    const [row] = await this.db
      .insert(segments)
      .values({ projectId, name, rules })
      .onConflictDoNothing({ target: [segments.projectId, segments.name] })
      .returning();
    return row ? this.toEntity(row) : null;
  }

  async update(id: number, { name, rules }: { name?: string; rules?: ConditionGroup }): Promise<Segment | null> {
    const now = new Date();
    const [row] = await this.db
      .update(segments)
      .set({
        name,
        updatedAt: now,
        ...(rules && { rules, status: "building", revision: sql`${segments.revision} + 1`, buildProgressAt: now }),
      })
      .where(eq(segments.id, id))
      .returning();
    return row ? this.toEntity(row) : null;
  }

  async delete(id: number): Promise<void> {
    await this.db.delete(segments).where(eq(segments.id, id));
  }

  async touchBuild(id: number, revision: number): Promise<boolean> {
    const rows = await this.db
      .update(segments)
      .set({ buildProgressAt: new Date() })
      .where(and(eq(segments.id, id), eq(segments.revision, revision), eq(segments.status, "building")))
      .returning({ id: segments.id });
    return rows.length > 0;
  }

  async finishBuild(id: number, revision: number, checkedAt: Date): Promise<void> {
    await this.db
      .update(segments)
      .set({ status: "ready", checkedAt })
      .where(and(eq(segments.id, id), eq(segments.revision, revision), eq(segments.status, "building")));
  }

  async markChecked(id: number, revision: number, checkedAt: Date): Promise<void> {
    await this.db
      .update(segments)
      .set({ checkedAt })
      .where(and(eq(segments.id, id), eq(segments.revision, revision), eq(segments.status, "ready")));
  }

  async contactIds(projectId: number, { afterId, limit }: { afterId: number; limit: number }): Promise<number[]> {
    const rows = await this.db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.projectId, projectId), gt(contacts.id, afterId)))
      .orderBy(asc(contacts.id))
      .limit(limit);
    return rows.map((row) => row.id);
  }

  async contactIdsByLastEvent(
    projectId: number,
    { event, from, before, afterId, limit }: { event: string; from: Date; before: Date; afterId: number; limit: number },
  ): Promise<number[]> {
    const rows = await this.db
      .select({ id: contactEventStats.contactId })
      .from(contactEventStats)
      .where(
        and(
          eq(contactEventStats.projectId, projectId),
          eq(contactEventStats.name, event),
          gte(contactEventStats.lastAt, from),
          lt(contactEventStats.lastAt, before),
          gt(contactEventStats.contactId, afterId),
        ),
      )
      .orderBy(asc(contactEventStats.contactId))
      .limit(limit);
    return rows.map((row) => row.id);
  }

  async evaluate(
    { projectId, contactIds, segmentIds, silent = false }: Parameters<ISegmentRepository["evaluate"]>[0],
    matches: Parameters<ISegmentRepository["evaluate"]>[1],
  ): Promise<SegmentChange[]> {
    if (contactIds.length === 0 || segmentIds?.length === 0) return [];
    return this.db.transaction(async (tx) => {
      // Always in the same order, or two batches could wait for each other.
      // NO KEY: events of the contact may be stored meanwhile.
      const people = await tx
        .select()
        .from(contacts)
        .where(and(eq(contacts.projectId, projectId), inArray(contacts.id, [...contactIds])))
        .orderBy(asc(contacts.id))
        .for("no key update");
      if (people.length === 0) return [];
      // Read under the locks: what an evaluation before this one did is seen.
      const found = (
        await tx
          .select()
          .from(segments)
          .where(and(eq(segments.projectId, projectId), segmentIds && inArray(segments.id, [...segmentIds])))
      ).map((row) => this.toEntity(row));
      if (found.length === 0) return [];

      const ids = people.map((p) => p.id);
      const events = [...new Set(found.flatMap((s) => segmentEvents(s.rules)))];
      const stats = events.length
        ? await tx
            .select()
            .from(contactEventStats)
            .where(and(inArray(contactEventStats.contactId, ids), inArray(contactEventStats.name, events)))
        : [];
      const members = await tx
        .select({ segmentId: segmentMembers.segmentId, contactId: segmentMembers.contactId })
        .from(segmentMembers)
        .where(
          and(
            inArray(segmentMembers.contactId, ids),
            inArray(
              segmentMembers.segmentId,
              found.map((s) => s.id),
            ),
          ),
        );

      const histories = new Map<number, Map<string, { count: number; lastAt: Date }>>();
      for (const { contactId, name, count, lastAt } of stats) {
        if (!histories.has(contactId)) histories.set(contactId, new Map());
        histories.get(contactId)!.set(name, { count, lastAt });
      }
      const inside = new Set(members.map((m) => `${m.segmentId}:${m.contactId}`));
      const nothing: ContactHistory = new Map();

      const changes: SegmentChange[] = [];
      for (const segment of found) {
        const entered: number[] = [];
        const left: number[] = [];
        for (const row of people) {
          const belongs = matches(segment, contactOf(row), histories.get(row.id) ?? nothing);
          if (belongs !== inside.has(`${segment.id}:${row.id}`)) (belongs ? entered : left).push(row.id);
        }
        if (entered.length === 0 && left.length === 0) continue;

        // Held to the end: from here the rules cannot change. If they have, the new build decides.
        const [now] = await tx
          .select({ revision: segments.revision, status: segments.status })
          .from(segments)
          .where(eq(segments.id, segment.id))
          .for("share");
        if (now?.revision !== segment.revision) continue;

        if (entered.length > 0) {
          await tx
            .insert(segmentMembers)
            .values(entered.map((contactId) => ({ segmentId: segment.id, contactId })))
            .onConflictDoNothing();
        }
        if (left.length > 0) {
          await tx
            .delete(segmentMembers)
            .where(and(eq(segmentMembers.segmentId, segment.id), inArray(segmentMembers.contactId, left)));
        }
        const quiet = silent || now.status === "building";
        const change = (enters: boolean) => (contactId: number) => ({ segmentId: segment.id, contactId, entered: enters, silent: quiet });
        changes.push(...entered.map(change(true)), ...left.map(change(false)));
      }
      return changes;
    });
  }
}
