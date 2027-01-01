// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { ANY_PAGE, pageStatName, type IPageViewRepository, type PageView } from "@senlo/core";
import * as schema from "../schema";
import { contactEventStats, contacts, pageViews } from "../schema";

/** Page views of recognised visitors (`page_views`) and the contact's last visit. */
export class PageViewRepository implements IPageViewRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  /**
   * Stores the views and counts them in `contact_event_stats`, once under
   * the page (`page:/pricing`) and once under any page (`page:*`), in one
   * transaction: segments read those counters, so they never disagree with
   * the views.
   */
  async record(views: Array<Pick<PageView, "projectId" | "contactId" | "path" | "createdAt">>): Promise<number> {
    if (views.length === 0) return 0;
    const counters = new Map<string, { projectId: number; contactId: number; name: string; count: number; firstAt: Date; lastAt: Date }>();
    for (const v of views) {
      for (const name of [pageStatName(v.path), pageStatName(ANY_PAGE)]) {
        const key = `${v.contactId}\u0000${name}`;
        const c = counters.get(key);
        if (c) {
          c.count += 1;
          if (v.createdAt > c.lastAt) c.lastAt = v.createdAt;
          if (v.createdAt < c.firstAt) c.firstAt = v.createdAt;
        } else {
          counters.set(key, { projectId: v.projectId, contactId: v.contactId, name, count: 1, firstAt: v.createdAt, lastAt: v.createdAt });
        }
      }
    }
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .insert(pageViews)
        .values(views.map((v) => ({ projectId: v.projectId, contactId: v.contactId, path: v.path, createdAt: v.createdAt })))
        .returning({ id: pageViews.id });
      await tx
        .insert(contactEventStats)
        .values([...counters.values()])
        .onConflictDoUpdate({
          target: [contactEventStats.contactId, contactEventStats.name],
          set: {
            count: sql`${contactEventStats.count} + excluded.count`,
            firstAt: sql`LEAST(${contactEventStats.firstAt}, excluded.first_at)`,
            lastAt: sql`GREATEST(${contactEventStats.lastAt}, excluded.last_at)`,
          },
        });
      return rows.length;
    });
  }

  async touchLastSeen(contactId: number, at: Date, minIntervalMs: number): Promise<void> {
    const stale = new Date(at.getTime() - minIntervalMs);
    await this.db
      .update(contacts)
      .set({ lastSeenAt: at })
      .where(and(eq(contacts.id, contactId), or(isNull(contacts.lastSeenAt), lt(contacts.lastSeenAt, stale))));
  }
}
