import { eq, desc, and, ilike, lt, sql } from "drizzle-orm";
import { campaigns, campaignEvents, campaignDailyStats, triggeredSendLogs } from "../schema";
import { saveLastClick } from "../last-click";
import { addWorkflowStats, markWorkflowDailyUnique, statTarget } from "../workflow-stats";
import {
  addCampaignStats,
  lockCampaignStats,
  markDailyUnique,
  utcDay,
} from "../campaign-stats";
import {
  Campaign,
  CampaignEvent,
  ICampaignRepository,
  LinkStat,
  TimeSeriesData,
} from "@senlo/core";
import { BaseRepository } from "./baseRepository";
import { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "../schema";

// Drizzle inferred types for insert operations
type CampaignInsert = typeof campaigns.$inferInsert;
type CampaignEventInsert = typeof campaignEvents.$inferInsert;

/**
 * Repository for managing email campaigns and their events.
 * Extends BaseRepository for common operations (findById, delete).
 */
export class CampaignRepository
  extends BaseRepository<
    typeof campaigns,
    typeof campaigns.$inferSelect,
    Campaign
  >
  implements ICampaignRepository
{
  constructor(db: NodePgDatabase<typeof schema>) {
    super(db);
  }

  protected table = campaigns;

  /**
   * Map a database row to a Campaign entity.
   * @param row - The raw database row
   * @returns The mapped Campaign
   */
  protected mapToEntity(row: typeof campaigns.$inferSelect): Campaign {
    return {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      description: row.description,
      type: row.type,
      status: row.status,
      fromName: row.fromName,
      fromEmail: row.fromEmail,
      replyTo: row.replyTo,
      subject: row.subject,
      preheader: row.preheader,
      templateId: row.templateId,
      localeTemplates: row.localeTemplates as Record<string, number> | null,
      listId: row.listId,
      variablesSchema: row.variablesSchema as Record<string, any> | null,
      scheduledAt: row.scheduledAt,
      sentAt: row.sentAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapEvent(row: typeof campaignEvents.$inferSelect): CampaignEvent {
    return {
      id: row.id,
      campaignId: row.campaignId,
      contactId: row.contactId,
      email: row.email,
      type: row.type,
      linkUrl: row.linkUrl,
      metadata: row.metadata as Record<string, any> | null,
      sendLogId: row.sendLogId,
      occurredAt: row.occurredAt,
    };
  }

  /**
   * Find a campaign by its template ID.
   * @param templateId - The template ID
   * @returns The first campaign using this template or null
   */
  async findByTemplateId(templateId: number): Promise<Campaign | null> {
    const [row] = await this.db
      .select()
      .from(campaigns)
      .where(eq(campaigns.templateId, templateId));

    return row ? this.mapToEntity(row) : null;
  }

  /**
   * Get all campaigns for a project, ordered by creation date (newest first).
   * @param projectId - The project ID
   * @returns Array of campaigns
   */
  async findByProject(projectId: number): Promise<Campaign[]> {
    const rows = await this.db
      .select()
      .from(campaigns)
      .where(eq(campaigns.projectId, projectId))
      .orderBy(desc(campaigns.createdAt));

    return rows.map((r) => this.mapToEntity(r));
  }

  async countTriggered(projectId: number): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(campaigns)
      .where(and(eq(campaigns.projectId, projectId), eq(campaigns.type, "TRIGGERED")));
    return row?.count ?? 0;
  }

  async findTriggeredPage(projectId: number, limit: number, beforeId: number | null): Promise<Campaign[]> {
    const conditions = [eq(campaigns.projectId, projectId), eq(campaigns.type, "TRIGGERED")];
    if (beforeId !== null) conditions.push(lt(campaigns.id, beforeId));
    const rows = await this.db
      .select()
      .from(campaigns)
      .where(and(...conditions))
      .orderBy(desc(campaigns.id))
      .limit(limit);
    return rows.map((r) => this.mapToEntity(r));
  }

  /**
   * Get all campaigns, ordered by creation date (newest first).
   * @returns Array of all campaigns
   */
  async findAll(): Promise<Campaign[]> {
    const rows = await this.db
      .select()
      .from(campaigns)
      .orderBy(desc(campaigns.createdAt));

    return rows.map((r) => this.mapToEntity(r));
  }

  /**
   * Create a new campaign.
   * @param data - Campaign data
   * @returns The created campaign
   */
  async create(
    data: Omit<CampaignInsert, "id" | "createdAt" | "updatedAt">,
  ): Promise<Campaign> {
    const [row] = await this.db
      .insert(campaigns)
      .values({
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    return this.mapToEntity(row);
  }

  /**
   * Update a campaign by ID.
   * @param id - The campaign ID
   * @param data - Fields to update
   * @returns The updated campaign or null if not found
   */
  async update(
    id: number,
    data: Partial<
      Omit<CampaignInsert, "id" | "projectId" | "createdAt" | "updatedAt">
    >,
  ): Promise<Campaign | null> {
    const [row] = await this.db
      .update(campaigns)
      .set({
        ...data,
        updatedAt: new Date(),
      })
      .where(eq(campaigns.id, id))
      .returning();

    return row ? this.mapToEntity(row) : null;
  }

  // ============================================================
  // Campaign Events
  // ============================================================

  /**
   * Log a campaign event (sent, opened, clicked, etc.).
   *
   * An open or a click is also counted in `campaign_daily_stats`, with its
   * daily unique, in the same transaction. Other types count nothing here:
   * sends, deliveries, bounces and failures are counted from the send log's
   * status (`TriggeredSendLogRepository.update`), which a repeated webhook
   * does not change twice.
   * @param data - Event data including campaignId, email, and type
   * @returns The created event
   */
  /** The automation step that sent this campaign's log row; null for another send, or a log already deleted. */
  private async stepOfSend(
    tx: Pick<NodePgDatabase<typeof schema>, "select">,
    sendLogId: number,
    campaignId: number,
  ) {
    const [log] = await tx
      .select({
        workflowExecutionId: triggeredSendLogs.workflowExecutionId,
        nodeId: triggeredSendLogs.nodeId,
        variant: triggeredSendLogs.variant,
      })
      .from(triggeredSendLogs)
      .where(and(eq(triggeredSendLogs.id, sendLogId), eq(triggeredSendLogs.campaignId, campaignId)));
    return log ? statTarget(log, "email") : null;
  }

  async logEvent(
    data: Omit<CampaignEventInsert, "id" | "occurredAt">,
  ): Promise<CampaignEvent> {
    const kind = data.type;
    if (kind !== "OPEN" && kind !== "CLICK") {
      return this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(campaignEvents)
          .values({
            ...data,
            occurredAt: new Date(),
          })
          .returning();
        // An unsubscribe from an automation step's email counts for that step.
        if (kind === "UNSUBSCRIBE" && row.sendLogId) {
          const target = await this.stepOfSend(tx, row.sendLogId, row.campaignId);
          if (target) await addWorkflowStats(tx, target, utcDay(row.occurredAt), { unsubscribed: 1 });
        }
        return this.mapEvent(row);
      });
    }

    return this.db.transaction(async (tx) => {
      await lockCampaignStats(tx, data.campaignId, "shared");
      const [row] = await tx
        .insert(campaignEvents)
        .values({
          ...data,
          occurredAt: new Date(),
        })
        .returning();

      const day = utcDay(row.occurredAt);
      const first = await markDailyUnique(tx, row.campaignId, day, kind, row.email);
      await addCampaignStats(
        tx,
        row.campaignId,
        day,
        kind === "OPEN"
          ? { opened: 1, uniqueOpened: first ? 1 : 0 }
          : { clicked: 1, uniqueClicked: first ? 1 : 0 },
      );

      // An automation step's email: the step counts it too. The log must be
      // this campaign's; it may be gone already (retention), then only the
      // campaign counts.
      if (row.sendLogId) {
        const target = await this.stepOfSend(tx, row.sendLogId, row.campaignId);
        if (target) {
          const firstForStep = await markWorkflowDailyUnique(tx, target, day, kind, row.email);
          await addWorkflowStats(
            tx,
            target,
            day,
            kind === "OPEN"
              ? { opened: 1, uniqueOpened: firstForStep ? 1 : 0 }
              : { clicked: 1, uniqueClicked: firstForStep ? 1 : 0 },
          );
          if (kind === "CLICK") await saveLastClick(tx, target, row.occurredAt);
        }
      }
      return this.mapEvent(row);
    });
  }

  /**
   * Get all events for a campaign, ordered by occurrence (newest first).
   * @param campaignId - The campaign ID
   * @returns Array of campaign events
   */
  async getEventsByCampaign(campaignId: number): Promise<CampaignEvent[]> {
    const rows = await this.db
      .select()
      .from(campaignEvents)
      .where(eq(campaignEvents.campaignId, campaignId))
      .orderBy(desc(campaignEvents.occurredAt));

    return rows.map((r) => this.mapEvent(r));
  }

  /**
   * Get paginated and filtered events for a campaign.
   * @param campaignId - The campaign ID
   * @param options - Pagination and filter options
   * @returns Paginated events and total count
   */
  async getPaginatedEventsByCampaign(
    campaignId: number,
    options: {
      page: number;
      pageSize: number;
      type?: string;
      search?: string;
    },
  ): Promise<{ events: CampaignEvent[]; total: number }> {
    const { page, pageSize, type, search } = options;
    const offset = (page - 1) * pageSize;

    const whereClauses = [eq(campaignEvents.campaignId, campaignId)];

    if (type) {
      whereClauses.push(eq(campaignEvents.type, type as any));
    }

    if (search) {
      whereClauses.push(ilike(campaignEvents.email, `%${search}%`));
    }

    const query = this.db
      .select()
      .from(campaignEvents)
      .where(and(...whereClauses))
      .orderBy(desc(campaignEvents.occurredAt))
      .limit(pageSize)
      .offset(offset);

    const countQuery = this.db
      .select({ count: sql<number>`count(*)` })
      .from(campaignEvents)
      .where(and(...whereClauses));

    const [rows, [countResult]] = await Promise.all([query, countQuery]);

    return {
      events: rows.map((r) => this.mapEvent(r)),
      total: Number(countResult.count),
    };
  }

  /**
   * Get event statistics for a campaign, from `campaign_daily_stats`: the
   * whole history. Unique is per day, summed: an address that opened on
   * three days counts three unique opens.
   * @param campaignId - The campaign ID
   * @returns Stats for opens and clicks
   */
  async getEventStatsByCampaign(campaignId: number): Promise<{
    opens: { unique: number; total: number };
    clicks: { unique: number; total: number };
  }> {
    const [stats] = await this.db
      .select({
        opens: sql<string>`coalesce(sum(${campaignDailyStats.opened}), 0)`,
        uniqueOpens: sql<string>`coalesce(sum(${campaignDailyStats.uniqueOpened}), 0)`,
        clicks: sql<string>`coalesce(sum(${campaignDailyStats.clicked}), 0)`,
        uniqueClicks: sql<string>`coalesce(sum(${campaignDailyStats.uniqueClicked}), 0)`,
      })
      .from(campaignDailyStats)
      .where(eq(campaignDailyStats.campaignId, campaignId));

    return {
      opens: {
        total: Number(stats?.opens ?? 0),
        unique: Number(stats?.uniqueOpens ?? 0),
      },
      clicks: {
        total: Number(stats?.clicks ?? 0),
        unique: Number(stats?.uniqueClicks ?? 0),
      },
    };
  }

  /**
   * Get statistics for each link in a campaign. Read from the raw CLICK
   * events, so it covers only what retention has kept.
   */
  async getLinkStatsByCampaign(campaignId: number): Promise<LinkStat[]> {
    const rows = await this.db
      .select({
        url: campaignEvents.linkUrl,
        totalClicks: sql<number>`count(*)`,
        uniqueClicks: sql<number>`count(distinct ${campaignEvents.email})`,
      })
      .from(campaignEvents)
      .where(
        and(
          eq(campaignEvents.campaignId, campaignId),
          eq(campaignEvents.type, "CLICK" as any),
        ),
      )
      .groupBy(campaignEvents.linkUrl)
      .orderBy(desc(sql`count(*)`));

    return rows.map((r) => ({
      url: r.url || "unknown",
      totalClicks: Number(r.totalClicks),
      uniqueClicks: Number(r.uniqueClicks),
    }));
  }

  /**
   * Get time-series statistics for opens and clicks.
   *
   * Days come from `campaign_daily_stats` (UTC days, the whole history).
   * Hours are not aggregated and come from the raw events, so an hourly
   * view covers only the days retention has kept.
   */
  async getTimeSeriesStatsByCampaign(
    campaignId: number,
    options: {
      interval: "hour" | "day";
      days?: number;
    },
  ): Promise<TimeSeriesData[]> {
    const { interval, days = 7 } = options;
    return interval === "hour"
      ? this.getHourlyStats(campaignId, days)
      : this.getDailyStats(campaignId, days);
  }

  private async getDailyStats(campaignId: number, days: number): Promise<TimeSeriesData[]> {
    const query = sql`
      WITH days AS (
        SELECT generate_series(
          (now() AT TIME ZONE 'UTC')::date - ${days}::int,
          (now() AT TIME ZONE 'UTC')::date,
          interval '1 day'
        )::date AS day
      )
      SELECT
        to_char(days.day, 'YYYY-MM-DD') AS day,
        COALESCE(${campaignDailyStats.opened}, 0) AS opens,
        COALESCE(${campaignDailyStats.clicked}, 0) AS clicks
      FROM days
      LEFT JOIN ${campaignDailyStats}
        ON ${campaignDailyStats.day} = days.day
        AND ${campaignDailyStats.campaignId} = ${campaignId}
      ORDER BY days.day ASC
    `;

    const result = await this.db.execute(query);

    return (result.rows as any[]).map((r: any) => ({
      timestamp: `${r.day}T00:00:00.000Z`,
      opens: Number(r.opens),
      clicks: Number(r.clicks),
    }));
  }

  private async getHourlyStats(campaignId: number, days: number): Promise<TimeSeriesData[]> {
    // Use date_trunc for grouping and generate_series to fill gaps
    const query = sql`
      WITH intervals AS (
        SELECT generate_series(
          date_trunc('hour', now() - make_interval(days => ${days})),
          date_trunc('hour', now()),
          interval '1 hour'
        ) AS bucket
      ),
      stats AS (
        SELECT
          date_trunc('hour', occurred_at) AS bucket,
          count(*) FILTER (WHERE type = 'OPEN') as opens,
          count(*) FILTER (WHERE type = 'CLICK') as clicks
        FROM ${campaignEvents}
        WHERE campaign_id = ${campaignId}
          AND occurred_at >= now() - make_interval(days => ${days})
        GROUP BY 1
      )
      SELECT
        intervals.bucket as timestamp,
        COALESCE(stats.opens, 0) as opens,
        COALESCE(stats.clicks, 0) as clicks
      FROM intervals
      LEFT JOIN stats ON intervals.bucket = stats.bucket
      ORDER BY intervals.bucket ASC
    `;

    const result = await this.db.execute(query);

    return (result.rows as any[]).map((r: any) => ({
      timestamp: new Date(r.timestamp).toISOString(),
      opens: Number(r.opens),
      clicks: Number(r.clicks),
    }));
  }
}
