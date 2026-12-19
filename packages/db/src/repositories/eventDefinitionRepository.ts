// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, asc, eq, isNull, lt, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { EventDefinition, EventField, IEventDefinitionRepository } from "@senlo/core";
import * as schema from "../schema";
import { eventDefinitions } from "../schema";

const byName = (projectId: number, name: string) =>
  and(eq(eventDefinitions.projectId, projectId), eq(eventDefinitions.name, name));

/** The events a project described (`event_definitions`). */
export class EventDefinitionRepository implements IEventDefinitionRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  private toEntity(row: typeof eventDefinitions.$inferSelect): EventDefinition {
    return {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      source: row.source as EventDefinition["source"],
      description: row.description,
      fields: row.fields as EventField[],
      lastSeenAt: row.lastSeenAt,
      createdAt: row.createdAt,
    };
  }

  async findByProject(projectId: number): Promise<EventDefinition[]> {
    const rows = await this.db
      .select()
      .from(eventDefinitions)
      .where(eq(eventDefinitions.projectId, projectId))
      .orderBy(asc(eventDefinitions.name));
    return rows.map((row) => this.toEntity(row));
  }

  async findByName(projectId: number, name: string): Promise<EventDefinition | null> {
    const [row] = await this.db.select().from(eventDefinitions).where(byName(projectId, name));
    return row ? this.toEntity(row) : null;
  }

  async create(
    data: Pick<EventDefinition, "projectId" | "name" | "source"> &
      Partial<Pick<EventDefinition, "description" | "fields" | "lastSeenAt">>,
  ): Promise<EventDefinition | null> {
    // The unique (project_id, name) decides a race: only the insert that wins returns a row.
    const [row] = await this.db
      .insert(eventDefinitions)
      .values({
        projectId: data.projectId,
        name: data.name,
        source: data.source,
        description: data.description ?? null,
        fields: data.fields ?? [],
        lastSeenAt: data.lastSeenAt ?? null,
      })
      .onConflictDoNothing({ target: [eventDefinitions.projectId, eventDefinitions.name] })
      .returning();
    return row ? this.toEntity(row) : null;
  }

  async update(
    projectId: number,
    name: string,
    data: Partial<Pick<EventDefinition, "source" | "description" | "fields">>,
  ): Promise<EventDefinition | null> {
    const { source, description, fields } = data;
    // Drizzle refuses an empty SET.
    if (source === undefined && description === undefined && fields === undefined) {
      return this.findByName(projectId, name);
    }
    const [row] = await this.db
      .update(eventDefinitions)
      .set({ source, description, fields })
      .where(byName(projectId, name))
      .returning();
    return row ? this.toEntity(row) : null;
  }

  async delete(projectId: number, name: string): Promise<boolean> {
    const rows = await this.db
      .delete(eventDefinitions)
      .where(byName(projectId, name))
      .returning({ id: eventDefinitions.id });
    return rows.length > 0;
  }

  async markSeen(projectId: number, name: string, at: Date, minIntervalMs: number): Promise<void> {
    await this.db
      .update(eventDefinitions)
      .set({ lastSeenAt: at })
      .where(
        and(
          byName(projectId, name),
          or(
            isNull(eventDefinitions.lastSeenAt),
            lt(eventDefinitions.lastSeenAt, new Date(at.getTime() - minIntervalMs)),
          ),
        ),
      );
  }
}
