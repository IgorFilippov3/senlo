// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, count, desc, eq, gte, inArray, lte, max, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { ContactEvent, EventActivity, EventStat, IContactEventRepository, PayloadFieldType } from "@senlo/core";
import * as schema from "../schema";
import { contactEvents, contactEventStats } from "../schema";

type Row = typeof contactEvents.$inferSelect;

/** The automation event log (`contact_events`), and what outlives it: each contact's counts per event (`contact_event_stats`). */
export class ContactEventRepository implements IContactEventRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  private map(row: Row): ContactEvent {
    return {
      id: row.id,
      projectId: row.projectId,
      contactId: row.contactId,
      name: row.name,
      payload: (row.payload as Record<string, unknown> | null) ?? {},
      idempotencyKey: row.idempotencyKey,
      createdAt: row.createdAt,
    };
  }

  async record(data: {
    projectId: number;
    contactId: number;
    name: string;
    payload: Record<string, unknown>;
    idempotencyKey?: string | null;
  }): Promise<ContactEvent | null> {
    // The unique (project_id, idempotency_key) decides a race between two
    // requests with one key: only the insert that wins returns a row.
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(contactEvents)
        .values({
          projectId: data.projectId,
          contactId: data.contactId,
          name: data.name,
          payload: data.payload,
          idempotencyKey: data.idempotencyKey ?? null,
        })
        .onConflictDoNothing({ target: [contactEvents.projectId, contactEvents.idempotencyKey] })
        .returning();
      if (!row) return null;
      const { projectId, contactId, name, createdAt } = row;
      await tx
        .insert(contactEventStats)
        .values({ projectId, contactId, name, count: 1, firstAt: createdAt, lastAt: createdAt })
        .onConflictDoUpdate({
          target: [contactEventStats.contactId, contactEventStats.name],
          set: {
            count: sql`${contactEventStats.count} + 1`,
            // Of two events at once, the later one may be written first.
            lastAt: sql`GREATEST(${contactEventStats.lastAt}, excluded.last_at)`,
          },
        });
      return this.map(row);
    });
  }

  async findByIdempotencyKey(projectId: number, idempotencyKey: string): Promise<ContactEvent | null> {
    const [row] = await this.db
      .select()
      .from(contactEvents)
      .where(and(eq(contactEvents.projectId, projectId), eq(contactEvents.idempotencyKey, idempotencyKey)))
      .limit(1);
    return row ? this.map(row) : null;
  }

  async forget(id: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx.delete(contactEvents).where(eq(contactEvents.id, id)).returning();
      if (!row) return;
      const same = and(eq(contactEventStats.contactId, row.contactId), eq(contactEventStats.name, row.name));
      // Sent again it is counted again. The times stay: the contact did do it.
      await tx.update(contactEventStats).set({ count: sql`${contactEventStats.count} - 1` }).where(same);
      await tx.delete(contactEventStats).where(and(same, lte(contactEventStats.count, 0)));
    });
  }

  async existsSince(contactId: number, name: string, since: Date): Promise<boolean> {
    const [row] = await this.db
      .select({ name: contactEventStats.name })
      .from(contactEventStats)
      .where(
        and(
          eq(contactEventStats.contactId, contactId),
          eq(contactEventStats.name, name),
          gte(contactEventStats.lastAt, since),
        ),
      );
    return Boolean(row);
  }

  async listSince(contactId: number, name: string, since: Date, limit: number): Promise<ContactEvent[]> {
    const rows = await this.db
      .select()
      .from(contactEvents)
      .where(
        and(eq(contactEvents.contactId, contactId), eq(contactEvents.name, name), gte(contactEvents.createdAt, since)),
      )
      .orderBy(desc(contactEvents.createdAt), desc(contactEvents.id))
      .limit(limit);
    return rows.map((r) => this.map(r));
  }

  async payloadKeys(projectId: number, name: string, sample: number): Promise<string[]> {
    const result = (await this.db.execute(sql`
      SELECT DISTINCT k AS key
      FROM (
        SELECT payload FROM ${contactEvents}
        WHERE project_id = ${projectId} AND name = ${name} AND jsonb_typeof(payload) = 'object'
        ORDER BY id DESC
        LIMIT ${sample}
      ) e, jsonb_object_keys(e.payload) AS k
      ORDER BY 1
      LIMIT 200
    `)) as unknown as { rows: Array<{ key: string }> };
    return result.rows.map((r) => r.key);
  }

  async payloadFieldTypes(projectId: number, name: string, sample: number): Promise<PayloadFieldType[]> {
    // The values stay in the database: only their types are read.
    const result = (await this.db.execute(sql`
      SELECT DISTINCT f.key AS key,
        CASE
          WHEN jsonb_typeof(f.value) = 'string'
            AND f.value #>> '{}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}.*)?$' THEN 'date'
          ELSE jsonb_typeof(f.value)
        END AS type
      FROM (
        SELECT payload FROM ${contactEvents}
        WHERE project_id = ${projectId} AND name = ${name} AND jsonb_typeof(payload) = 'object'
        ORDER BY id DESC
        LIMIT ${sample}
      ) e, jsonb_each(e.payload) AS f
      ORDER BY 1, 2
      LIMIT 500
    `)) as unknown as { rows: PayloadFieldType[] };
    return result.rows.map(({ key, type }) => ({ key, type }));
  }

  async eventStats(projectId: number, options: { names?: string[]; limit: number }): Promise<EventStat[]> {
    if (options.names && options.names.length === 0) return [];
    const last = max(contactEvents.createdAt);
    const rows = await this.db
      .select({ name: contactEvents.name, count: count(), last })
      .from(contactEvents)
      .where(
        options.names
          ? and(eq(contactEvents.projectId, projectId), inArray(contactEvents.name, options.names))
          : eq(contactEvents.projectId, projectId),
      )
      .groupBy(contactEvents.name)
      .orderBy(desc(last), contactEvents.name)
      .limit(options.limit);
    return rows.map((r) => ({ name: r.name, count: Number(r.count), lastSeenAt: r.last as Date }));
  }

  async eventActivity(
    projectId: number,
    options: { names?: string[]; limit: number; now: Date },
  ): Promise<EventActivity[]> {
    if (options.names && options.names.length === 0) return [];
    const last = max(contactEvents.createdAt);
    const within = (days: number) => {
      const since = new Date(options.now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
      return sql<number>`(count(*) FILTER (WHERE ${contactEvents.createdAt} >= ${since}::timestamptz))::int`;
    };
    const rows = await this.db
      .select({ name: contactEvents.name, last7Days: within(7), last30Days: within(30), last })
      .from(contactEvents)
      .where(
        options.names
          ? and(eq(contactEvents.projectId, projectId), inArray(contactEvents.name, options.names))
          : eq(contactEvents.projectId, projectId),
      )
      .groupBy(contactEvents.name)
      .orderBy(desc(last), contactEvents.name)
      .limit(options.limit);
    return rows.map(({ last: lastSeenAt, ...r }) => ({ ...r, lastSeenAt: lastSeenAt as Date }));
  }

  /** A contact's events, newest first (its automation history). */
  async listByContact(contactId: number, limit = 100): Promise<ContactEvent[]> {
    const rows = await this.db
      .select()
      .from(contactEvents)
      .where(eq(contactEvents.contactId, contactId))
      .orderBy(desc(contactEvents.createdAt), desc(contactEvents.id))
      .limit(limit);
    return rows.map((r) => this.map(r));
  }
}
