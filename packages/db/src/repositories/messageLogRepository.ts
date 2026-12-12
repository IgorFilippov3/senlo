// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, asc, eq, gte, isNotNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { IMessageLogRepository, MessageChannel, MessageLog, NewMessageLog } from "@senlo/core";
import * as schema from "../schema";
import { messageLogs } from "../schema";
import { deltaBetween, utcDay } from "../campaign-stats";
import { addWorkflowStats, countersForMessage, statTarget } from "../workflow-stats";

type Row = typeof messageLogs.$inferSelect;

/**
 * The send log of messages that are not email (SMS first): one row per
 * message to a contact. Email keeps `triggered_send_logs`, which carries its
 * campaign and daily statistics. An automation step's message counts in
 * `workflow_daily_stats`, in the transaction of the change, on the day it
 * was sent.
 */
export class MessageLogRepository implements IMessageLogRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  private toEntity(row: Row): MessageLog {
    return {
      id: row.id,
      projectId: row.projectId,
      channel: row.channel as MessageChannel,
      contactId: row.contactId,
      recipient: row.recipient,
      status: row.status as MessageLog["status"],
      providerId: row.providerId,
      providerMessageId: row.providerMessageId,
      error: row.error,
      segments: row.segments,
      data: row.data as Record<string, unknown> | null,
      workflowExecutionId: row.workflowExecutionId,
      nodeId: row.nodeId,
      isTest: row.isTest,
      sentAt: row.sentAt,
      updatedAt: row.updatedAt,
    };
  }

  private values(data: NewMessageLog) {
    return {
      projectId: data.projectId,
      channel: data.channel,
      contactId: data.contactId ?? null,
      recipient: data.recipient,
      status: data.status ?? "PENDING",
      providerId: data.providerId ?? null,
      providerMessageId: data.providerMessageId ?? null,
      error: data.error ?? null,
      segments: data.segments ?? null,
      data: data.data ?? null,
      workflowExecutionId: data.workflowExecutionId ?? null,
      nodeId: data.nodeId ?? null,
      isTest: data.isTest ?? false,
    };
  }

  /** Counts a row's move from `before` (null: a new row) for its automation step. */
  private async count(tx: Pick<NodePgDatabase<typeof schema>, "execute">, before: Row | null, row: Row): Promise<void> {
    const target = statTarget(row, "sms");
    if (!target || row.isTest) return;
    const delta = deltaBetween(before ? countersForMessage(before.status) : {}, countersForMessage(row.status));
    await addWorkflowStats(tx, target, utcDay(row.sentAt), delta);
  }

  async create(data: NewMessageLog): Promise<MessageLog> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.insert(messageLogs).values(this.values(data)).returning();
      await this.count(tx, null, row);
      return this.toEntity(row);
    });
  }

  async createOnce(data: NewMessageLog, dedupeKey: string): Promise<{ log: MessageLog; created: boolean }> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(messageLogs)
        .values({ ...this.values(data), dedupeKey })
        .onConflictDoNothing({ target: messageLogs.dedupeKey })
        .returning();
      if (row) {
        await this.count(tx, null, row);
        return { log: this.toEntity(row), created: true };
      }
      const [existing] = await tx.select().from(messageLogs).where(eq(messageLogs.dedupeKey, dedupeKey));
      return { log: this.toEntity(existing), created: false };
    });
  }

  async findById(id: number): Promise<MessageLog | null> {
    const [row] = await this.db.select().from(messageLogs).where(eq(messageLogs.id, id));
    return row ? this.toEntity(row) : null;
  }

  async findByDedupeKey(dedupeKey: string): Promise<MessageLog | null> {
    const [row] = await this.db.select().from(messageLogs).where(eq(messageLogs.dedupeKey, dedupeKey));
    return row ? this.toEntity(row) : null;
  }

  async findByProviderMessageId(providerMessageId: string): Promise<MessageLog | null> {
    const [row] = await this.db
      .select()
      .from(messageLogs)
      .where(eq(messageLogs.providerMessageId, providerMessageId));
    return row ? this.toEntity(row) : null;
  }

  async update(
    id: number,
    data: Partial<Pick<MessageLog, "status" | "providerId" | "providerMessageId" | "error" | "segments" | "data">>,
  ): Promise<MessageLog | null> {
    return this.db.transaction(async (tx) => {
      // Locked first: two status changes of one message apply one after the other.
      const [before] = await tx.select().from(messageLogs).where(eq(messageLogs.id, id)).for("update");
      if (!before) return null;
      const [row] = await tx
        .update(messageLogs)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(messageLogs.id, id))
        .returning();
      await this.count(tx, before, row);
      return this.toEntity(row);
    });
  }

  async record(
    id: number,
    data: Partial<Pick<MessageLog, "status" | "providerMessageId" | "error" | "segments">> & {
      data?: Record<string, unknown>;
    },
  ): Promise<MessageLog | null> {
    const status = data.status ?? null;
    // Forward only: out of PENDING to anything, out of SENT to a final status.
    const moves = sql`(${status}::text IS NOT NULL AND (${messageLogs.status} = 'PENDING' OR (${messageLogs.status} = 'SENT' AND ${status}::text IN ('DELIVERED', 'FAILED'))))`;
    return this.db.transaction(async (tx) => {
    const [before] = await tx.select().from(messageLogs).where(eq(messageLogs.id, id)).for("update");
    if (!before) return null;
    const [row] = await tx
      .update(messageLogs)
      .set({
        status: sql`CASE WHEN ${moves} THEN ${status}::text ELSE ${messageLogs.status} END`,
        error: sql`CASE WHEN ${moves} THEN ${data.error ?? null}::text ELSE ${messageLogs.error} END`,
        providerMessageId: sql`COALESCE(${messageLogs.providerMessageId}, ${data.providerMessageId ?? null}::text)`,
        segments: sql`COALESCE(${data.segments ?? null}::int, ${messageLogs.segments})`,
        data: sql`COALESCE(${messageLogs.data}, '{}'::jsonb) || ${JSON.stringify(data.data ?? {})}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(messageLogs.id, id))
      .returning();
    await this.count(tx, before, row);
    return this.toEntity(row);
    });
  }

  async listByExecution(workflowExecutionId: number): Promise<MessageLog[]> {
    const rows = await this.db
      .select()
      .from(messageLogs)
      .where(eq(messageLogs.workflowExecutionId, workflowExecutionId))
      .orderBy(asc(messageLogs.id));
    return rows.map((row) => this.toEntity(row));
  }

  async countAutomationSends(
    projectId: number,
    recipient: string,
    since: Date,
    channel?: MessageChannel,
  ): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(messageLogs)
      .where(
        and(
          eq(messageLogs.projectId, projectId),
          eq(messageLogs.recipient, recipient),
          gte(messageLogs.sentAt, since),
          isNotNull(messageLogs.workflowExecutionId),
          // A test run's message is not part of what the contact normally gets.
          eq(messageLogs.isTest, false),
          // A refused send reached nobody.
          sql`${messageLogs.status} <> 'FAILED'`,
          channel ? eq(messageLogs.channel, channel) : undefined,
        ),
      );
    return row?.count ?? 0;
  }
}
