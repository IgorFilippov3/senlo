// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema";
import { systemState } from "./schema";

/** `system_state` key: the event log from before `contact_event_stats` was counted. */
export const CONTACT_EVENT_STATS_BACKFILL_KEY = "contact_event_stats_backfill";

/**
 * Counts the events that came before `contact_event_stats` existed, once.
 * Run by `pnpm db:upgrade-automations`, after `db:push`. Events may come in
 * while it runs or before it did: those are in the log too, so the larger
 * count is the full one. What retention had deleted by then is not known.
 */
export async function backfillContactEventStats(
  db: NodePgDatabase<typeof schema>,
  { log = () => {} }: { log?: (message: string) => void } = {},
): Promise<{ status: "done"; rows: number } | { status: "already_done" }> {
  const [done] = await db
    .select({ key: systemState.key })
    .from(systemState)
    .where(eq(systemState.key, CONTACT_EVENT_STATS_BACKFILL_KEY));
  if (done) return { status: "already_done" };

  const rows = await db.transaction(async (tx) => {
    const result = (await tx.execute(sql`
      WITH written AS (
        INSERT INTO contact_event_stats AS s (contact_id, project_id, name, count, first_at, last_at)
        SELECT contact_id, project_id, name, count(*)::int, min(created_at), max(created_at)
        FROM contact_events
        GROUP BY contact_id, project_id, name
        ORDER BY contact_id, name
        ON CONFLICT (contact_id, name) DO UPDATE SET
          count = GREATEST(s.count, excluded.count),
          first_at = LEAST(s.first_at, excluded.first_at),
          last_at = GREATEST(s.last_at, excluded.last_at)
        RETURNING 1
      )
      SELECT count(*)::int AS n FROM written
    `)) as unknown as { rows: Array<{ n: number }> };
    const written = Number(result.rows[0]?.n ?? 0);
    await tx
      .insert(systemState)
      .values({ key: CONTACT_EVENT_STATS_BACKFILL_KEY, value: { at: new Date().toISOString(), rows: written } })
      .onConflictDoNothing();
    return written;
  });
  log(`contact_event_stats: ${rows} row(s) from the event log`);
  return { status: "done", rows };
}
