// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, eq, isNull } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { ISiteTrackingRepository, SiteTracking } from "@senlo/core";
import * as schema from "../schema";
import { siteTracking } from "../schema";

/** Website tracking settings (`site_tracking`). */
export class SiteTrackingRepository implements ISiteTrackingRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  private toEntity(row: typeof siteTracking.$inferSelect): SiteTracking {
    return {
      projectId: row.projectId,
      key: row.key,
      identitySalt: row.identitySalt,
      domains: row.domains as string[],
      scriptSeenAt: row.scriptSeenAt,
      firstViewAt: row.firstViewAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async findByProject(projectId: number): Promise<SiteTracking | null> {
    const [row] = await this.db.select().from(siteTracking).where(eq(siteTracking.projectId, projectId));
    return row ? this.toEntity(row) : null;
  }

  async findByKey(key: string): Promise<SiteTracking | null> {
    const [row] = await this.db.select().from(siteTracking).where(eq(siteTracking.key, key));
    return row ? this.toEntity(row) : null;
  }

  async create(projectId: number, key: string, identitySalt: string): Promise<SiteTracking> {
    // Two first looks at once: the primary key lets one insert win, the other reads what it wrote.
    const [row] = await this.db
      .insert(siteTracking)
      .values({ projectId, key, identitySalt })
      .onConflictDoNothing({ target: siteTracking.projectId })
      .returning();
    if (row) return this.toEntity(row);
    const existing = await this.findByProject(projectId);
    if (!existing) throw new Error(`site_tracking row for project ${projectId} vanished`);
    return existing;
  }

  async setKey(projectId: number, key: string): Promise<SiteTracking | null> {
    const [row] = await this.db
      .update(siteTracking)
      .set({ key, updatedAt: new Date() })
      .where(eq(siteTracking.projectId, projectId))
      .returning();
    return row ? this.toEntity(row) : null;
  }

  async setIdentitySalt(projectId: number, identitySalt: string): Promise<SiteTracking | null> {
    const [row] = await this.db
      .update(siteTracking)
      .set({ identitySalt, updatedAt: new Date() })
      .where(eq(siteTracking.projectId, projectId))
      .returning();
    return row ? this.toEntity(row) : null;
  }

  async setDomains(projectId: number, domains: string[]): Promise<SiteTracking | null> {
    const [row] = await this.db
      .update(siteTracking)
      .set({ domains, updatedAt: new Date() })
      .where(eq(siteTracking.projectId, projectId))
      .returning();
    return row ? this.toEntity(row) : null;
  }

  async markScriptSeen(projectId: number, at: Date): Promise<void> {
    await this.db
      .update(siteTracking)
      .set({ scriptSeenAt: at })
      .where(and(eq(siteTracking.projectId, projectId), isNull(siteTracking.scriptSeenAt)));
  }

  async markFirstView(projectId: number, at: Date): Promise<void> {
    await this.db
      .update(siteTracking)
      .set({ firstViewAt: at })
      .where(and(eq(siteTracking.projectId, projectId), isNull(siteTracking.firstViewAt)));
  }
}
