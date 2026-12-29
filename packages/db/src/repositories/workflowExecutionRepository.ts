import { eq, and, sql, lt, asc, desc, isNotNull, isNull, max } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "../schema";
import {
  CompleteStep,
  ExecutionContext,
  ExecutionExitReason,
  NewWorkflowExecution,
  IWorkflowExecutionRepository,
  WorkflowExecution,
  WorkflowStepExecution,
  WorkflowNodeStats,
  WorkflowRunFilter,
  WorkflowRunStats,
  WorkflowRunSummary,
  WorkflowReportPeriod,
  WorkflowReportPoint,
  WorkflowSentFilter,
  WorkflowSentMessage,
  WorkflowMessageStats,
  WorkflowAbTestState,
  WorkflowAbVariantResult,
} from "@senlo/core";

/** How a run ends early, before the end of its branch: what a step's "exited" counts. */
const EARLY_EXIT_REASONS = ["goal", "cancelled_api", "cancelled_user", "unsubscribed", "suppressed"] as const;

export class WorkflowExecutionRepository implements IWorkflowExecutionRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  private mapToExecution(
    row: typeof schema.workflowExecutions.$inferSelect,
  ): WorkflowExecution {
    const context = (row.context ?? {}) as Partial<ExecutionContext>;
    return {
      ...row,
      status: row.status as WorkflowExecution["status"],
      context: { ...context, steps: context.steps ?? {} },
    };
  }

  async create(data: NewWorkflowExecution): Promise<WorkflowExecution | null> {
    // The partial unique index on (workflow_id, contact_id) WHERE RUNNING
    // turns the second of two racing entries into no row.
    const [row] = await this.db
      .insert(schema.workflowExecutions)
      .values({
        workflowId: data.workflowId,
        contactId: data.contactId,
        status: "RUNNING",
        versionId: data.versionId,
        context: data.context,
        currentNodeId: data.currentNodeId,
        goalEvent: data.goalEvent ?? null,
        isTest: data.isTest ?? false,
        wakeAt: new Date(),
      })
      // A test run is outside the index's predicate, so it never conflicts.
      .onConflictDoNothing()
      .returning();
    return row ? this.mapToExecution(row) : null;
  }

  async findById(id: number): Promise<WorkflowExecution | null> {
    const [row] = await this.db
      .select()
      .from(schema.workflowExecutions)
      .where(eq(schema.workflowExecutions.id, id));
    return row ? this.mapToExecution(row) : null;
  }

  async findRunningByContact(
    workflowId: number,
    contactId: number,
  ): Promise<WorkflowExecution | null> {
    const [row] = await this.db
      .select()
      .from(schema.workflowExecutions)
      .where(
        and(
          eq(schema.workflowExecutions.workflowId, workflowId),
          eq(schema.workflowExecutions.contactId, contactId),
          eq(schema.workflowExecutions.status, "RUNNING"),
          eq(schema.workflowExecutions.isTest, false),
        ),
      );
    return row ? this.mapToExecution(row) : null;
  }

  async moveCursor(
    id: number,
    { from, to, wakeAt, completeStep }: { from: string; to: string; wakeAt: Date; completeStep?: CompleteStep },
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (completeStep) await completeStepRow(tx, completeStep);
      const moved = await tx
        .update(schema.workflowExecutions)
        .set({ currentNodeId: to, wakeAt, updatedAt: new Date() })
        .where(
          and(
            eq(schema.workflowExecutions.id, id),
            eq(schema.workflowExecutions.status, "RUNNING"),
            eq(schema.workflowExecutions.currentNodeId, from),
          ),
        )
        .returning({ id: schema.workflowExecutions.id });
      return moved.length > 0;
    });
  }

  async finish(
    id: number,
    end: {
      status: Exclude<WorkflowExecution["status"], "RUNNING">;
      exitReason: ExecutionExitReason;
      from?: string;
      completeStep?: CompleteStep;
    },
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (end.completeStep) await completeStepRow(tx, end.completeStep);
      const now = new Date();
      const ended = await tx
        .update(schema.workflowExecutions)
        .set({ status: end.status, exitReason: end.exitReason, completedAt: now, wakeAt: null, waitingEvent: null, updatedAt: now })
        .where(
          and(
            eq(schema.workflowExecutions.id, id),
            eq(schema.workflowExecutions.status, "RUNNING"),
            end.from !== undefined ? eq(schema.workflowExecutions.currentNodeId, end.from) : undefined,
          ),
        )
        .returning({ id: schema.workflowExecutions.id });
      return ended.length > 0;
    });
  }

  async findDue(before: Date, limit: number): Promise<Array<{ id: number; currentNodeId: string; generation: number }>> {
    // Picked through (status, wake_at).
    const rows = await this.db
      .select({
        id: schema.workflowExecutions.id,
        currentNodeId: schema.workflowExecutions.currentNodeId,
        generation: schema.workflowExecutions.generation,
      })
      .from(schema.workflowExecutions)
      .where(
        and(
          eq(schema.workflowExecutions.status, "RUNNING"),
          lt(schema.workflowExecutions.wakeAt, before),
          isNotNull(schema.workflowExecutions.currentNodeId),
        ),
      )
      .orderBy(asc(schema.workflowExecutions.wakeAt))
      .limit(limit);
    return rows.map((r) => ({ id: r.id, currentNodeId: r.currentNodeId!, generation: r.generation }));
  }

  async findWaiting(contactId: number, eventName: string): Promise<WorkflowExecution[]> {
    const rows = await this.db
      .select()
      .from(schema.workflowExecutions)
      .where(
        and(
          eq(schema.workflowExecutions.contactId, contactId),
          eq(schema.workflowExecutions.waitingEvent, eventName),
          eq(schema.workflowExecutions.status, "RUNNING"),
        ),
      );
    return rows.map((r) => this.mapToExecution(r));
  }

  async findByGoal(contactId: number, eventName: string): Promise<WorkflowExecution[]> {
    const rows = await this.db
      .select()
      .from(schema.workflowExecutions)
      .where(
        and(
          eq(schema.workflowExecutions.contactId, contactId),
          eq(schema.workflowExecutions.goalEvent, eventName),
          eq(schema.workflowExecutions.status, "RUNNING"),
        ),
      );
    return rows.map((r) => this.mapToExecution(r));
  }

  async startWait(id: number, { nodeId, event, wakeAt }: { nodeId: string; event: string; wakeAt: Date }): Promise<boolean> {
    const rows = await this.db
      .update(schema.workflowExecutions)
      .set({ waitingEvent: event, wakeAt, updatedAt: new Date() })
      .where(
        and(
          eq(schema.workflowExecutions.id, id),
          eq(schema.workflowExecutions.status, "RUNNING"),
          eq(schema.workflowExecutions.currentNodeId, nodeId),
          isNull(schema.workflowExecutions.waitingEvent),
        ),
      )
      .returning({ id: schema.workflowExecutions.id });
    return rows.length > 0;
  }

  async resolveWait(id: number, { nodeId, event }: { nodeId: string; event: string }): Promise<boolean> {
    const rows = await this.db
      .update(schema.workflowExecutions)
      .set({ waitingEvent: null, updatedAt: new Date() })
      .where(
        and(
          eq(schema.workflowExecutions.id, id),
          eq(schema.workflowExecutions.status, "RUNNING"),
          eq(schema.workflowExecutions.currentNodeId, nodeId),
          eq(schema.workflowExecutions.waitingEvent, event),
        ),
      )
      .returning({ id: schema.workflowExecutions.id });
    return rows.length > 0;
  }

  async restart(
    id: number,
    data: { versionId: number; context: ExecutionContext; currentNodeId: string; goalEvent: string | null },
  ): Promise<WorkflowExecution | null> {
    const now = new Date();
    const [row] = await this.db
      .update(schema.workflowExecutions)
      .set({
        versionId: data.versionId,
        context: data.context,
        currentNodeId: data.currentNodeId,
        goalEvent: data.goalEvent,
        generation: sql`${schema.workflowExecutions.generation} + 1`,
        waitingEvent: null,
        wakeAt: now,
        startedAt: now,
        updatedAt: now,
      })
      .where(and(eq(schema.workflowExecutions.id, id), eq(schema.workflowExecutions.status, "RUNNING")))
      .returning();
    return row ? this.mapToExecution(row) : null;
  }

  async cancel(id: number, exitReason: ExecutionExitReason): Promise<boolean> {
    const now = new Date();
    const rows = await this.db
      .update(schema.workflowExecutions)
      .set({ status: "CANCELLED", exitReason, completedAt: now, wakeAt: null, waitingEvent: null, updatedAt: now })
      .where(and(eq(schema.workflowExecutions.id, id), eq(schema.workflowExecutions.status, "RUNNING")))
      .returning({ id: schema.workflowExecutions.id });
    return rows.length > 0;
  }

  async listRuns(workflowId: number, filter: WorkflowRunFilter): Promise<WorkflowRunSummary[]> {
    const w = schema.workflowExecutions;
    const rows = await this.db
      .select({ run: w, contactEmail: schema.contacts.email })
      .from(w)
      .leftJoin(schema.contacts, eq(schema.contacts.id, w.contactId))
      .where(
        and(
          eq(w.workflowId, workflowId),
          filter.includeTests ? undefined : eq(w.isTest, false),
          filter.status ? eq(w.status, filter.status) : undefined,
          filter.contactId !== undefined ? eq(w.contactId, filter.contactId) : undefined,
          filter.beforeId !== undefined ? lt(w.id, filter.beforeId) : undefined,
        ),
      )
      .orderBy(desc(w.id))
      .limit(filter.limit);
    return rows.map((r) => mapSummary(r.run, { contactEmail: r.contactEmail }));
  }

  async listContactRuns(contactId: number, limit: number): Promise<WorkflowRunSummary[]> {
    const w = schema.workflowExecutions;
    const rows = await this.db
      .select({ run: w, workflowName: schema.workflows.name, contactEmail: schema.contacts.email })
      .from(w)
      .innerJoin(schema.workflows, eq(schema.workflows.id, w.workflowId))
      .leftJoin(schema.contacts, eq(schema.contacts.id, w.contactId))
      .where(eq(w.contactId, contactId))
      .orderBy(desc(w.id))
      .limit(limit);
    return rows.map((r) => mapSummary(r.run, { contactEmail: r.contactEmail, workflowName: r.workflowName }));
  }

  async setStepOutput(id: number, nodeId: string, output: unknown): Promise<void> {
    await this.db
      .update(schema.workflowExecutions)
      .set({
        context: sql`jsonb_set(
          jsonb_set(${schema.workflowExecutions.context}, '{steps}', coalesce(${schema.workflowExecutions.context} -> 'steps', '{}'::jsonb)),
          array['steps', ${nodeId}::text],
          ${JSON.stringify(output ?? null)}::jsonb
        )`,
        updatedAt: new Date(),
      })
      .where(eq(schema.workflowExecutions.id, id));
  }

  async cancelRunning(
    contactId: number,
    { workflowId, exitReason, lifecycleOnly }: { workflowId?: number; exitReason: ExecutionExitReason; lifecycleOnly?: boolean },
  ): Promise<number[]> {
    const now = new Date();
    const lifecycleVersions = sql`${schema.workflowExecutions.versionId} IN (
      SELECT ${schema.workflowVersions.id} FROM ${schema.workflowVersions}
      WHERE ${schema.workflowVersions.settings} ->> 'kind' = 'lifecycle'
    )`;
    const rows = await this.db
      .update(schema.workflowExecutions)
      .set({ status: "CANCELLED", exitReason, completedAt: now, wakeAt: null, waitingEvent: null, updatedAt: now })
      .where(
        and(
          eq(schema.workflowExecutions.contactId, contactId),
          eq(schema.workflowExecutions.status, "RUNNING"),
          workflowId !== undefined ? eq(schema.workflowExecutions.workflowId, workflowId) : undefined,
          lifecycleOnly ? lifecycleVersions : undefined,
        ),
      )
      .returning({ id: schema.workflowExecutions.id });
    return rows.map((r) => r.id);
  }

  async lastStartedAt(workflowId: number, contactId: number): Promise<Date | null> {
    const [row] = await this.db
      .select({ at: max(schema.workflowExecutions.startedAt) })
      .from(schema.workflowExecutions)
      .where(
        and(
          eq(schema.workflowExecutions.workflowId, workflowId),
          eq(schema.workflowExecutions.contactId, contactId),
          eq(schema.workflowExecutions.isTest, false),
        ),
      );
    return row?.at ?? null;
  }

  async getRunStats(workflowId: number, since?: Date): Promise<WorkflowRunStats> {
    const rows = await this.db
      .select({
        status: schema.workflowExecutions.status,
        exitReason: schema.workflowExecutions.exitReason,
        count: sql<number>`count(*)::int`,
      })
      .from(schema.workflowExecutions)
      .where(
        and(
          eq(schema.workflowExecutions.workflowId, workflowId),
          eq(schema.workflowExecutions.isTest, false),
          since ? sql`${schema.workflowExecutions.startedAt} >= ${since}` : undefined,
        ),
      )
      .groupBy(schema.workflowExecutions.status, schema.workflowExecutions.exitReason);
    const stats: WorkflowRunStats = { started: 0, running: 0, completed: 0, goal: 0, failed: 0, cancelled: 0 };
    for (const row of rows) {
      const n = Number(row.count);
      stats.started += n;
      if (row.status === "RUNNING") stats.running += n;
      else if (row.status === "FAILED") stats.failed += n;
      else if (row.status === "CANCELLED") stats.cancelled += n;
      else if (row.exitReason === "goal") stats.goal += n;
      else stats.completed += n;
    }
    return stats;
  }

  async claimStep(executionId: number, nodeId: string, generation = 0): Promise<WorkflowStepExecution> {
    const [created] = await this.db
      .insert(schema.workflowStepExecutions)
      .values({ executionId, nodeId, generation, status: "PENDING" })
      .onConflictDoNothing({
        target: [
          schema.workflowStepExecutions.executionId,
          schema.workflowStepExecutions.nodeId,
          schema.workflowStepExecutions.generation,
        ],
      })
      .returning();
    if (created) return mapStep(created);
    const [existing] = await this.db
      .select()
      .from(schema.workflowStepExecutions)
      .where(
        and(
          eq(schema.workflowStepExecutions.executionId, executionId),
          eq(schema.workflowStepExecutions.nodeId, nodeId),
          eq(schema.workflowStepExecutions.generation, generation),
        ),
      );
    return mapStep(existing);
  }

  async updateStepExecution(
    id: number,
    data: Partial<Omit<WorkflowStepExecution, "id" | "startedAt">>,
  ): Promise<void> {
    await this.db
      .update(schema.workflowStepExecutions)
      .set(data)
      .where(eq(schema.workflowStepExecutions.id, id));
  }

  async getStepExecutions(executionId: number, generation?: number): Promise<WorkflowStepExecution[]> {
    const rows = await this.db
      .select()
      .from(schema.workflowStepExecutions)
      .where(
        and(
          eq(schema.workflowStepExecutions.executionId, executionId),
          generation !== undefined ? eq(schema.workflowStepExecutions.generation, generation) : undefined,
        ),
      )
      .orderBy(asc(schema.workflowStepExecutions.startedAt), asc(schema.workflowStepExecutions.id));

    return rows.map(mapStep);
  }

  async getNodeStats(workflowId: number, since?: Date): Promise<WorkflowNodeStats[]> {
    const step = schema.workflowStepExecutions;
    // A waiting step counts as active whenever it started; the rest only
    // when they started in the period.
    const inPeriod = since ? sql`(${step.status} = 'PENDING' OR ${step.startedAt} >= ${since})` : undefined;
    const rows = await this.db
      .select({
        nodeId: step.nodeId,
        status: step.status,
        count: sql<number>`count(*)::int`,
        // An email step waiting for the host's sending limit keeps the wait in its result (IHO-106).
        waitingForSendLimit: sql<number>`count(*) filter (where ${step.result} -> 'waitingForSendLimit' is not null)::int`,
      })
      .from(step)
      .innerJoin(schema.workflowExecutions, eq(step.executionId, schema.workflowExecutions.id))
      .where(
        and(
          eq(schema.workflowExecutions.workflowId, workflowId),
          eq(schema.workflowExecutions.isTest, false),
          inPeriod,
        ),
      )
      .groupBy(step.nodeId, step.status);

    const statsMap = new Map<string, WorkflowNodeStats>();
    for (const row of rows) {
      let stats = statsMap.get(row.nodeId);
      if (!stats) {
        stats = { nodeId: row.nodeId, total: 0, active: 0, completed: 0, failed: 0, skipped: 0 };
        statsMap.set(row.nodeId, stats);
      }
      const n = Number(row.count);
      stats.total += n;
      if (row.status === "PENDING") {
        stats.active += n;
        const waiting = Number(row.waitingForSendLimit);
        if (waiting > 0) stats.waitingForSendLimit = (stats.waitingForSendLimit ?? 0) + waiting;
      }
      else if (row.status === "COMPLETED") stats.completed += n;
      else if (row.status === "FAILED") stats.failed += n;
      else if (row.status === "SKIPPED") stats.skipped += n;
    }

    // Runs that ended early stay at the step they were on: that step shows them.
    const w = schema.workflowExecutions;
    const exits = await this.db
      .select({ nodeId: w.currentNodeId, count: sql<number>`count(*)::int` })
      .from(w)
      .where(
        and(
          eq(w.workflowId, workflowId),
          eq(w.isTest, false),
          sql`${w.status} <> 'RUNNING'`,
          sql`${w.exitReason} IN (${sql.join(
            EARLY_EXIT_REASONS.map((r) => sql`${r}`),
            sql`, `,
          )})`,
          isNotNull(w.currentNodeId),
          since ? sql`${w.startedAt} >= ${since}` : undefined,
        ),
      )
      .groupBy(w.currentNodeId);
    for (const row of exits) {
      if (!row.nodeId) continue;
      let stats = statsMap.get(row.nodeId);
      if (!stats) {
        stats = { nodeId: row.nodeId, total: 0, active: 0, completed: 0, failed: 0, skipped: 0 };
        statsMap.set(row.nodeId, stats);
      }
      stats.exited = Number(row.count);
    }
    for (const stats of statsMap.values()) stats.exited ??= 0;
    return Array.from(statsMap.values());
  }

  async getReportSeries(
    workflowId: number,
    period: WorkflowReportPeriod,
    messageStepTypes: readonly string[],
    options: { engagement?: boolean } = {},
  ): Promise<WorkflowReportPoint[]> {
    const engagementOn = period.interval === "day" && options.engagement !== false;
    // Only these two literals reach the SQL text; everything else is a parameter.
    const unit = sql.raw(period.interval === "hour" ? "'hour'" : "'day'");
    const step = sql.raw(period.interval === "hour" ? "interval '1 hour'" : "interval '1 day'");
    const days = Math.max(1, Math.floor(period.days));
    const types = messageStepTypes.length > 0 ? messageStepTypes : ["__none__"];
    const typeList = sql.join(
      types.map((t) => sql`${t}`),
      sql`, `,
    );
    // Buckets are UTC, like the triggers' daily statistics.
    const query = sql`
      WITH buckets AS (
        SELECT generate_series(
          date_trunc(${unit}, (now() - make_interval(days => ${days})) AT TIME ZONE 'UTC'),
          date_trunc(${unit}, now() AT TIME ZONE 'UTC'),
          ${step}
        ) AS bucket
      ),
      entered AS (
        SELECT date_trunc(${unit}, started_at AT TIME ZONE 'UTC') AS bucket, count(*) AS n
        FROM workflow_executions
        WHERE workflow_id = ${workflowId} AND is_test = false
          AND started_at >= now() - make_interval(days => ${days})
        GROUP BY 1
      ),
      converted AS (
        SELECT date_trunc(${unit}, completed_at AT TIME ZONE 'UTC') AS bucket, count(*) AS n
        FROM workflow_executions
        WHERE workflow_id = ${workflowId} AND is_test = false AND exit_reason = 'goal'
          AND completed_at >= now() - make_interval(days => ${days})
        GROUP BY 1
      ),
      message_steps AS (
        SELECT DISTINCT v.id AS version_id, n ->> 'id' AS node_id
        FROM workflow_versions v
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(v.graph -> 'nodes', '[]'::jsonb)) AS n
        WHERE v.workflow_id = ${workflowId} AND v.is_test = false AND n ->> 'type' IN (${typeList})
      ),
      engagement AS (
        SELECT day::timestamp AS bucket, sum(unique_opened) AS opened, sum(unique_clicked) AS clicked
        FROM workflow_daily_stats
        WHERE workflow_id = ${workflowId} AND ${engagementOn}::boolean
          AND day >= ((now() - make_interval(days => ${days})) AT TIME ZONE 'UTC')::date
        GROUP BY day
      ),
      sent AS (
        SELECT date_trunc(${unit}, s.completed_at AT TIME ZONE 'UTC') AS bucket, count(*) AS n
        FROM workflow_step_executions s
        JOIN workflow_executions e ON e.id = s.execution_id
        JOIN message_steps m ON m.version_id = e.version_id AND m.node_id = s.node_id
        WHERE e.workflow_id = ${workflowId} AND e.is_test = false AND s.status = 'COMPLETED'
          AND s.completed_at >= now() - make_interval(days => ${days})
        GROUP BY 1
      )
      SELECT
        to_char(buckets.bucket, 'YYYY-MM-DD"T"HH24:MI:SS".000Z"') AS timestamp,
        coalesce(entered.n, 0) AS entered,
        coalesce(sent.n, 0) AS sent,
        coalesce(converted.n, 0) AS converted,
        coalesce(engagement.opened, 0) AS opened,
        coalesce(engagement.clicked, 0) AS clicked
      FROM buckets
      LEFT JOIN entered ON entered.bucket = buckets.bucket
      LEFT JOIN sent ON sent.bucket = buckets.bucket
      LEFT JOIN converted ON converted.bucket = buckets.bucket
      LEFT JOIN engagement ON engagement.bucket = buckets.bucket
      ORDER BY buckets.bucket ASC
    `;
    const result = await this.db.execute(query);
    return (result.rows as Array<Record<string, unknown>>).map((r) => ({
      timestamp: String(r.timestamp),
      entered: Number(r.entered),
      sent: Number(r.sent),
      converted: Number(r.converted),
      opened: Number(r.opened),
      clicked: Number(r.clicked),
    }));
  }

  async getMessageStats(
    workflowId: number,
    sinceDay: string,
  ): Promise<Array<WorkflowMessageStats & { nodeId: string }>> {
    const d = schema.workflowDailyStats;
    const sum = (column: AnyPgColumn) => sql<number>`coalesce(sum(${column}), 0)::int`;
    const rows = await this.db
      .select({
        nodeId: d.nodeId,
        channel: sql<string>`max(${d.channel})`,
        sent: sum(d.sent),
        delivered: sum(d.delivered),
        bounced: sum(d.bounced),
        complained: sum(d.complained),
        failed: sum(d.failed),
        opened: sum(d.opened),
        clicked: sum(d.clicked),
        uniqueOpened: sum(d.uniqueOpened),
        uniqueClicked: sum(d.uniqueClicked),
        unsubscribed: sum(d.unsubscribed),
      })
      .from(d)
      .where(and(eq(d.workflowId, workflowId), sql`${d.day} >= ${sinceDay}::date`))
      .groupBy(d.nodeId);
    return rows.map((r) => ({
      nodeId: r.nodeId,
      channel: r.channel === "sms" ? "sms" : "email",
      sent: Number(r.sent),
      delivered: Number(r.delivered),
      bounced: Number(r.bounced),
      complained: Number(r.complained),
      failed: Number(r.failed),
      opened: Number(r.opened),
      clicked: Number(r.clicked),
      uniqueOpened: Number(r.uniqueOpened),
      uniqueClicked: Number(r.uniqueClicked),
      unsubscribed: Number(r.unsubscribed),
    }));
  }

  async getAbTest(workflowId: number, nodeId: string): Promise<WorkflowAbTestState | null> {
    const t = schema.workflowAbTests;
    const [row] = await this.db
      .select()
      .from(t)
      .where(and(eq(t.workflowId, workflowId), eq(t.nodeId, nodeId)));
    return row ?? null;
  }

  async listAbTests(workflowId: number): Promise<WorkflowAbTestState[]> {
    const t = schema.workflowAbTests;
    return this.db.select().from(t).where(eq(t.workflowId, workflowId));
  }

  async startAbTest(workflowId: number, nodeId: string): Promise<void> {
    await this.db.insert(schema.workflowAbTests).values({ workflowId, nodeId }).onConflictDoNothing();
  }

  async setAbTestWinner(workflowId: number, nodeId: string, winner: string | null): Promise<WorkflowAbTestState> {
    const t = schema.workflowAbTests;
    const winnerAt = winner ? new Date() : null;
    const [row] = await this.db
      .insert(t)
      .values({ workflowId, nodeId, winner, winnerAt })
      .onConflictDoUpdate({ target: [t.workflowId, t.nodeId], set: { winner, winnerAt } })
      .returning();
    return row;
  }

  async getAbVariantResults(workflowId: number): Promise<Array<WorkflowAbVariantResult & { nodeId: string }>> {
    // Runs per variant from the step rows (they are never deleted), goals
    // from their runs; delivery and engagement from the daily counters.
    const runs = await this.db.execute(sql`
      SELECT s.node_id, s.result ->> 'variant' AS variant,
        count(*)::int AS entered,
        count(*) FILTER (WHERE e.exit_reason = 'goal')::int AS converted
      FROM workflow_step_executions s
      JOIN workflow_executions e ON e.id = s.execution_id
      WHERE e.workflow_id = ${workflowId} AND e.is_test = false
        AND s.status = 'COMPLETED' AND s.result ->> 'variant' IS NOT NULL
      GROUP BY 1, 2
    `);
    const d = schema.workflowDailyStats;
    const sum = (column: AnyPgColumn) => sql<number>`coalesce(sum(${column}), 0)::int`;
    const counters = await this.db
      .select({
        nodeId: d.nodeId,
        variant: d.variant,
        sent: sum(d.sent),
        delivered: sum(d.delivered),
        uniqueOpened: sum(d.uniqueOpened),
        uniqueClicked: sum(d.uniqueClicked),
        unsubscribed: sum(d.unsubscribed),
      })
      .from(d)
      .where(and(eq(d.workflowId, workflowId), sql`${d.variant} <> ''`))
      .groupBy(d.nodeId, d.variant);

    const results = new Map<string, WorkflowAbVariantResult & { nodeId: string }>();
    const entry = (nodeId: string, id: string) => {
      const key = `${nodeId}:${id}`;
      let result = results.get(key);
      if (!result) {
        result = { nodeId, id, entered: 0, converted: 0, sent: 0, delivered: 0, uniqueOpened: 0, uniqueClicked: 0, unsubscribed: 0 };
        results.set(key, result);
      }
      return result;
    };
    for (const row of runs.rows as Array<Record<string, unknown>>) {
      const result = entry(String(row.node_id), String(row.variant));
      result.entered = Number(row.entered);
      result.converted = Number(row.converted);
    }
    for (const row of counters) {
      Object.assign(entry(row.nodeId, row.variant), {
        sent: Number(row.sent),
        delivered: Number(row.delivered),
        uniqueOpened: Number(row.uniqueOpened),
        uniqueClicked: Number(row.uniqueClicked),
        unsubscribed: Number(row.unsubscribed),
      });
    }
    return [...results.values()];
  }

  async listSentMessages(workflowId: number, filter: WorkflowSentFilter): Promise<WorkflowSentMessage[]> {
    const limit = Math.max(1, Math.min(filter.limit, 200));
    const after = filter.after
      ? sql`AND (x.sent_at, x.channel, x.id) < (${filter.after.sentAt}::timestamptz, ${filter.after.channel}::text, ${filter.after.id}::int)`
      : sql``;
    const channel = filter.channel ? sql`AND x.channel = ${filter.channel}` : sql``;
    // The email log has no step column: the step is in the send's dedupe key (`wf-<run>[-g<n>]-<step>`).
    const query = sql`
      SELECT * FROM (
        SELECT 'email'::text AS channel, l.id, l.workflow_execution_id AS run_id,
          regexp_replace(l.dedupe_key, '^wf-[0-9]+-(g[0-9]+-)?', '') AS node_id,
          e.contact_id, l.email AS recipient, l.status, l.error, l.sent_at
        FROM triggered_send_logs l
        JOIN workflow_executions e ON e.id = l.workflow_execution_id
        WHERE e.workflow_id = ${workflowId} AND e.is_test = false
        UNION ALL
        SELECT 'sms'::text AS channel, m.id, m.workflow_execution_id AS run_id, m.node_id,
          m.contact_id, m.recipient, m.status, m.error, m.sent_at
        FROM message_logs m
        JOIN workflow_executions e ON e.id = m.workflow_execution_id
        WHERE e.workflow_id = ${workflowId} AND e.is_test = false AND m.is_test = false
      ) x
      WHERE true ${channel} ${after}
      ORDER BY x.sent_at DESC, x.channel DESC, x.id DESC
      LIMIT ${limit}
    `;
    const result = await this.db.execute(query);
    return (result.rows as Array<Record<string, unknown>>).map((r) => ({
      channel: r.channel as WorkflowSentMessage["channel"],
      id: Number(r.id),
      runId: Number(r.run_id),
      nodeId: (r.node_id as string | null) ?? null,
      contactId: r.contact_id === null || r.contact_id === undefined ? null : Number(r.contact_id),
      recipient: String(r.recipient),
      status: String(r.status),
      error: (r.error as string | null) ?? null,
      sentAt: new Date(r.sent_at as string),
    }));
  }
}

function mapSummary(
  row: typeof schema.workflowExecutions.$inferSelect,
  extra: { contactEmail: string | null; workflowName?: string },
): WorkflowRunSummary {
  return {
    id: row.id,
    workflowId: row.workflowId,
    ...(extra.workflowName !== undefined ? { workflowName: extra.workflowName } : {}),
    contactId: row.contactId,
    contactEmail: extra.contactEmail,
    status: row.status as WorkflowRunSummary["status"],
    exitReason: row.exitReason,
    currentNodeId: row.currentNodeId,
    isTest: row.isTest,
    versionId: row.versionId,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
  };
}

function mapStep(row: typeof schema.workflowStepExecutions.$inferSelect): WorkflowStepExecution {
  return {
    ...row,
    status: row.status as WorkflowStepExecution["status"],
    result: row.result as Record<string, any> | null,
  };
}

type Tx = Parameters<Parameters<NodePgDatabase<typeof schema>["transaction"]>[0]>[0];

async function completeStepRow(tx: Tx, step: CompleteStep): Promise<void> {
  await tx
    .update(schema.workflowStepExecutions)
    .set({
      status: step.status ?? "COMPLETED",
      completedAt: new Date(),
      ...(step.result !== undefined ? { result: step.result } : {}),
    })
    .where(eq(schema.workflowStepExecutions.id, step.id));
}
