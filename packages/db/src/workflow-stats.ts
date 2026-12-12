// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @fileoverview Writing `workflow_daily_stats`: an automation step's message
 * counters, added by the repositories in the transaction of the row they
 * count (a send log row, an SMS log row, an open or a click). A send of a
 * test run counts nothing: the statement finds no real run and inserts no
 * row. There is no backfill: steps count from the day this table exists.
 */

import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "./schema";
import { workflowDailyStats, workflowDailyUniques } from "./schema";
import type { CampaignStatCounters, CampaignStatDelta } from "./campaign-stats";

/** The database or a transaction on it: anything that runs a statement. */
type Executor = Pick<NodePgDatabase<typeof schema>, "execute">;

/** A step's counters: the triggers' ones plus unsubscribes. */
export type WorkflowStatDelta = CampaignStatDelta & { unsubscribed?: number };
type WorkflowStatKey = keyof CampaignStatCounters | "unsubscribed";

/** The run and step a message belongs to. */
export interface WorkflowStatTarget {
  executionId: number;
  nodeId: string;
  channel: "email" | "sms";
  /** The A/B test variant; empty for a step that is not an A/B test. */
  variant?: string;
}

const COUNTERS: WorkflowStatKey[] = [
  "sent",
  "delivered",
  "bounced",
  "complained",
  "failed",
  "suppressed",
  "opened",
  "clicked",
  "uniqueOpened",
  "uniqueClicked",
  "unsubscribed",
];

/**
 * What one SMS log row contributes in its current state: sent is every
 * status the provider accepted, delivered and failed the final outcome.
 * PENDING counts nothing.
 */
export function countersForMessage(status: string): CampaignStatDelta {
  switch (status) {
    case "SENT":
      return { sent: 1 };
    case "DELIVERED":
      return { sent: 1, delivered: 1 };
    case "FAILED":
      return { failed: 1 };
    default:
      return {};
  }
}

/** The message's run and step, when it has both (an automation step's send). */
export function statTarget(
  row: { workflowExecutionId?: number | null; nodeId?: string | null; variant?: string | null },
  channel: WorkflowStatTarget["channel"],
): WorkflowStatTarget | null {
  return row.workflowExecutionId && row.nodeId
    ? { executionId: row.workflowExecutionId, nodeId: row.nodeId, channel, variant: row.variant ?? "" }
    : null;
}

/**
 * Adds a delta to a step's day, creating the row on its first count; the
 * workflow and project come from the run. Nothing for a test run's message.
 */
export async function addWorkflowStats(
  tx: Executor,
  target: WorkflowStatTarget,
  day: string,
  delta: WorkflowStatDelta,
): Promise<void> {
  if (!COUNTERS.some((key) => (delta[key] ?? 0) !== 0)) return;
  const v = (key: WorkflowStatKey) => sql`${delta[key] ?? 0}::int`;

  await tx.execute(sql`
    INSERT INTO ${workflowDailyStats} (
      workflow_id, node_id, variant, day, project_id, channel,
      sent, delivered, bounced, complained, failed, suppressed,
      opened, clicked, unique_opened, unique_clicked, unsubscribed
    )
    SELECT e.workflow_id, ${target.nodeId}::text, ${target.variant ?? ""}::text, ${day}::date, w.project_id, ${target.channel}::text,
      ${v("sent")}, ${v("delivered")}, ${v("bounced")}, ${v("complained")}, ${v("failed")}, ${v("suppressed")},
      ${v("opened")}, ${v("clicked")}, ${v("uniqueOpened")}, ${v("uniqueClicked")}, ${v("unsubscribed")}
    FROM workflow_executions e
    JOIN workflows w ON w.id = e.workflow_id
    WHERE e.id = ${target.executionId} AND e.is_test = false
    ON CONFLICT (workflow_id, node_id, variant, day) DO UPDATE SET
      sent = ${workflowDailyStats}.sent + excluded.sent,
      delivered = ${workflowDailyStats}.delivered + excluded.delivered,
      bounced = ${workflowDailyStats}.bounced + excluded.bounced,
      complained = ${workflowDailyStats}.complained + excluded.complained,
      failed = ${workflowDailyStats}.failed + excluded.failed,
      suppressed = ${workflowDailyStats}.suppressed + excluded.suppressed,
      opened = ${workflowDailyStats}.opened + excluded.opened,
      clicked = ${workflowDailyStats}.clicked + excluded.clicked,
      unique_opened = ${workflowDailyStats}.unique_opened + excluded.unique_opened,
      unique_clicked = ${workflowDailyStats}.unique_clicked + excluded.unique_clicked,
      unsubscribed = ${workflowDailyStats}.unsubscribed + excluded.unsubscribed
  `);
}

/** Records that `email` opened or clicked the step's email on `day`; true the first time that day (never for a test run). */
export async function markWorkflowDailyUnique(
  tx: Executor,
  target: WorkflowStatTarget,
  day: string,
  kind: "OPEN" | "CLICK",
  email: string,
): Promise<boolean> {
  const result = await tx.execute(sql`
    INSERT INTO ${workflowDailyUniques} (workflow_id, node_id, variant, day, kind, email)
    SELECT e.workflow_id, ${target.nodeId}::text, ${target.variant ?? ""}::text, ${day}::date, ${kind}::text, ${email}::text
    FROM workflow_executions e
    WHERE e.id = ${target.executionId} AND e.is_test = false
    ON CONFLICT DO NOTHING
    RETURNING 1
  `);
  return result.rows.length > 0;
}
