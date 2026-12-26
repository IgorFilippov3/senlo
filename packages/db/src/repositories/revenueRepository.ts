// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createHash } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { IRevenueRepository, RevenueSum } from "@senlo/core";
import * as schema from "../schema";
import { workflowLastClicks, workflowRevenue } from "../schema";

const hash = (key: string) => createHash("sha256").update(key).digest("hex");

/** What automations earned (`workflow_revenue`). */
export class RevenueRepository implements IRevenueRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  async recordPayment(payment: Parameters<IRevenueRepository["recordPayment"]>[0]): Promise<boolean> {
    const { projectId, contactId, currency, amountMinor, eventKey, paidAt, clickedSince, provider, paymentId, testMode } = payment;
    // One statement: the click is of this contact in this project, or there is no row.
    const result = await this.db.execute(sql`
      INSERT INTO ${workflowRevenue} (
        project_id, workflow_id, node_id, variant, contact_id,
        currency, amount_minor, paid_at, event_key, provider, payment_id, test_mode
      )
      SELECT k.project_id, k.workflow_id, k.node_id, k.variant, k.contact_id,
        ${currency}::text, ${amountMinor}::bigint, ${paidAt.toISOString()}::timestamptz, ${hash(eventKey)}::text,
        ${provider}::text, ${paymentId}::text, ${testMode}::boolean
      FROM ${workflowLastClicks} k
      WHERE k.contact_id = ${contactId} AND k.project_id = ${projectId}
        AND k.clicked_at BETWEEN ${clickedSince.toISOString()}::timestamptz AND ${paidAt.toISOString()}::timestamptz
      ON CONFLICT (project_id, event_key) DO NOTHING
      RETURNING id
    `);
    return result.rows.length > 0;
  }

  async recordRefund(refund: Parameters<IRevenueRepository["recordRefund"]>[0]): Promise<boolean> {
    const { projectId, contactId, currency, amountMinor, eventKey, refundedAt, of } = refund;
    if (of && of.paymentIds.length === 0) return false;

    return this.db.transaction(async (tx) => {
      const [payment] = await tx
        .select()
        .from(workflowRevenue)
        .where(
          and(
            eq(workflowRevenue.projectId, projectId),
            eq(workflowRevenue.currency, currency),
            isNull(workflowRevenue.refundOf),
            of
              ? and(eq(workflowRevenue.provider, of.provider), inArray(workflowRevenue.paymentId, [...of.paymentIds]))
              : and(
                  isNull(workflowRevenue.provider),
                  eq(workflowRevenue.contactId, contactId),
                  lte(workflowRevenue.paidAt, refundedAt),
                ),
            sql`"workflow_revenue"."amount_minor" + (
              SELECT COALESCE(SUM(r.amount_minor), 0) FROM workflow_revenue r WHERE r.refund_of = "workflow_revenue"."id"
            ) > 0`,
          ),
        )
        .orderBy(desc(workflowRevenue.paidAt), desc(workflowRevenue.id))
        .limit(1)
        .for("update");
      if (!payment) return false;

      // Read again under the lock: another refund of the payment may have come first.
      const [{ refunded }] = await tx
        .select({ refunded: sql<string>`COALESCE(SUM(${workflowRevenue.amountMinor}), 0)` })
        .from(workflowRevenue)
        .where(eq(workflowRevenue.refundOf, payment.id));
      const left = payment.amountMinor + Number(refunded);
      if (left <= 0) return false;

      const { id, createdAt: _, ...same } = payment;
      const rows = await tx
        .insert(workflowRevenue)
        .values({ ...same, amountMinor: -Math.min(amountMinor, left), eventKey: hash(eventKey), refundOf: id })
        .onConflictDoNothing({ target: [workflowRevenue.projectId, workflowRevenue.eventKey] })
        .returning({ id: workflowRevenue.id });
      return rows.length > 0;
    });
  }

  async sums(
    of: Parameters<IRevenueRepository["sums"]>[0],
    { since, testProviders }: Parameters<IRevenueRepository["sums"]>[1],
  ): Promise<RevenueSum[]> {
    const t = workflowRevenue;
    const count = sql<number>`count(*) FILTER (WHERE ${t.refundOf} IS NULL)::int`;
    const rows = await this.db
      .select({
        nodeId: t.nodeId,
        variant: t.variant,
        currency: t.currency,
        amountMinor: sql<string>`SUM(${t.amountMinor})`,
        payments: count,
        testPayments: sql<number>`count(*) FILTER (WHERE ${t.refundOf} IS NULL AND ${t.testMode})::int`,
      })
      .from(t)
      .where(
        and(
          "workflowId" in of ? eq(t.workflowId, of.workflowId) : eq(t.projectId, of.projectId),
          since ? gte(t.paidAt, since) : undefined,
          testProviders.length > 0 ? or(eq(t.testMode, false), inArray(t.provider, [...testProviders])) : eq(t.testMode, false),
        ),
      )
      .groupBy(t.nodeId, t.variant, t.currency);
    // The sum of a bigint is a numeric, which comes as text.
    return rows.map((r) => ({ ...r, amountMinor: Number(r.amountMinor) }));
  }
}
