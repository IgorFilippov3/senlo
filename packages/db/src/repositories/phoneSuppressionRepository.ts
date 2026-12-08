// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, desc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { IPhoneSuppressionRepository, PhoneSuppression } from "@senlo/core";
import * as schema from "../schema";
import { phoneSuppressions } from "../schema";

/**
 * Phone numbers a project must not text: the SMS counterpart of the email
 * suppression list, kept apart from it. A number blocked here says nothing
 * about the contact's email, and the other way round.
 */
export class PhoneSuppressionRepository implements IPhoneSuppressionRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  private toEntity(row: typeof phoneSuppressions.$inferSelect): PhoneSuppression {
    return {
      id: row.id,
      projectId: row.projectId,
      phone: row.phone,
      reason: row.reason as PhoneSuppression["reason"],
      detail: row.detail,
      createdAt: row.createdAt,
    };
  }

  async find(projectId: number, phone: string): Promise<PhoneSuppression | null> {
    const [row] = await this.db
      .select()
      .from(phoneSuppressions)
      .where(and(eq(phoneSuppressions.projectId, projectId), eq(phoneSuppressions.phone, phone)));
    return row ? this.toEntity(row) : null;
  }

  async add(data: Pick<PhoneSuppression, "projectId" | "phone" | "reason"> & { detail?: string | null }): Promise<PhoneSuppression> {
    const [row] = await this.db
      .insert(phoneSuppressions)
      .values({ projectId: data.projectId, phone: data.phone, reason: data.reason, detail: data.detail ?? null })
      // The latest word on a number wins: a number once invalid that now opted out is an opt-out.
      .onConflictDoUpdate({
        target: [phoneSuppressions.projectId, phoneSuppressions.phone],
        set: { reason: data.reason, detail: data.detail ?? null },
      })
      .returning();
    return this.toEntity(row);
  }

  async remove(projectId: number, phone: string, reason?: PhoneSuppression["reason"]): Promise<boolean> {
    const rows = await this.db
      .delete(phoneSuppressions)
      .where(
        and(
          eq(phoneSuppressions.projectId, projectId),
          eq(phoneSuppressions.phone, phone),
          reason ? eq(phoneSuppressions.reason, reason) : undefined,
        ),
      )
      .returning({ id: phoneSuppressions.id });
    return rows.length > 0;
  }

  async findByProject(projectId: number): Promise<PhoneSuppression[]> {
    const rows = await this.db
      .select()
      .from(phoneSuppressions)
      .where(eq(phoneSuppressions.projectId, projectId))
      .orderBy(desc(phoneSuppressions.createdAt));
    return rows.map((row) => this.toEntity(row));
  }
}
