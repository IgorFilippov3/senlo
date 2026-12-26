// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @fileoverview Writing `workflow_last_clicks` in the transaction of the
 * click. As with `workflow-stats.ts`, the workflow comes from the run, and a
 * test run's click finds no real run and writes nothing.
 */

import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "./schema";
import { workflowLastClicks } from "./schema";
import type { WorkflowStatTarget } from "./workflow-stats";

/** Notes the click as the last one of the run's contact, unless a later one is there. */
export async function saveLastClick(
  tx: Pick<NodePgDatabase<typeof schema>, "execute">,
  target: WorkflowStatTarget,
  clickedAt: Date,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO ${workflowLastClicks} (contact_id, project_id, workflow_id, node_id, variant, execution_id, clicked_at)
    SELECT c.id, w.project_id, w.id, ${target.nodeId}::text, ${target.variant ?? ""}::text, e.id, ${clickedAt.toISOString()}::timestamptz
    FROM workflow_executions e
    JOIN workflows w ON w.id = e.workflow_id
    JOIN contacts c ON c.id = e.contact_id AND c.project_id = w.project_id
    WHERE e.id = ${target.executionId} AND e.is_test = false
    ON CONFLICT (contact_id) DO UPDATE SET
      workflow_id = excluded.workflow_id,
      node_id = excluded.node_id,
      variant = excluded.variant,
      execution_id = excluded.execution_id,
      clicked_at = excluded.clicked_at
    WHERE ${workflowLastClicks}.clicked_at <= excluded.clicked_at
  `);
}
