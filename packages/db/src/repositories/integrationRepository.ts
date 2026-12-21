// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, asc, desc, eq, lte, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  INTEGRATION_WEBHOOKS_KEPT,
  openConfigOrFlag,
  sealConfig,
  type IIntegrationRepository,
  type Integration,
  type IntegrationImport,
  type IntegrationSubscription,
  type IntegrationWebhook,
  type SecretCipher,
} from "@senlo/core";
import * as schema from "../schema";
import { integrations, integrationSubscriptions, integrationWebhooks } from "../schema";

/** The services connected to a project (`integrations`) and the log of their webhooks. */
export class IntegrationRepository implements IIntegrationRepository {
  /** @param secrets - Seals `config` on write and opens it on read. */
  constructor(
    private readonly db: NodePgDatabase<typeof schema>,
    private readonly secrets: SecretCipher,
  ) {}

  private async toEntity(row: typeof integrations.$inferSelect): Promise<Integration> {
    const { config, unreadable } = await openConfigOrFlag(this.secrets, row.config);
    return {
      id: row.id,
      projectId: row.projectId,
      provider: row.provider as Integration["provider"],
      config,
      ...(unreadable ? { configUnreadable: true } : {}),
      status: row.status as Integration["status"],
      lastEventAt: row.lastEventAt,
      lastError: row.lastError,
      customerImport: toImport(row.customerImport),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toWebhook(row: typeof integrationWebhooks.$inferSelect): IntegrationWebhook {
    return { ...row, outcome: row.outcome as IntegrationWebhook["outcome"] };
  }

  async findById(id: number): Promise<Integration | null> {
    const [row] = await this.db.select().from(integrations).where(eq(integrations.id, id));
    return row ? this.toEntity(row) : null;
  }

  async findByProject(projectId: number): Promise<Integration[]> {
    const rows = await this.db
      .select()
      .from(integrations)
      .where(eq(integrations.projectId, projectId))
      .orderBy(asc(integrations.provider));
    return Promise.all(rows.map((row) => this.toEntity(row)));
  }

  async create(
    data: Pick<Integration, "projectId" | "provider"> & Partial<Pick<Integration, "config" | "status">>,
  ): Promise<Integration | null> {
    // The unique (project_id, provider) decides a race: only the insert that wins returns a row.
    const [row] = await this.db
      .insert(integrations)
      .values({
        projectId: data.projectId,
        provider: data.provider,
        config: await sealConfig(this.secrets, data.config ?? {}),
        status: data.status,
      })
      .onConflictDoNothing({ target: [integrations.projectId, integrations.provider] })
      .returning();
    return row ? this.toEntity(row) : null;
  }

  async update(
    id: number,
    data: Partial<Pick<Integration, "config" | "status" | "lastEventAt" | "lastError" | "customerImport">>,
  ): Promise<Integration | null> {
    const { config, status, lastEventAt, lastError, customerImport } = data;
    const [row] = await this.db
      .update(integrations)
      .set({
        ...(config ? { config: await sealConfig(this.secrets, config) } : {}),
        status,
        lastEventAt,
        lastError,
        customerImport,
        updatedAt: new Date(),
      })
      .where(eq(integrations.id, id))
      .returning();
    return row ? this.toEntity(row) : null;
  }

  async delete(id: number): Promise<boolean> {
    const rows = await this.db.delete(integrations).where(eq(integrations.id, id)).returning({ id: integrations.id });
    return rows.length > 0;
  }

  async recordWebhook(
    data: Pick<IntegrationWebhook, "integrationId" | "externalId" | "type" | "outcome"> &
      Partial<Pick<IntegrationWebhook, "event" | "detail">>,
    keep: number = INTEGRATION_WEBHOOKS_KEPT,
  ): Promise<IntegrationWebhook> {
    const { integrationId, externalId, type, outcome, event, detail } = data;
    const [row] = await this.db
      .insert(integrationWebhooks)
      .values({ integrationId, externalId, type, outcome, event, detail })
      .returning();

    const ofIntegration = eq(integrationWebhooks.integrationId, integrationId);
    const [firstPast] = await this.db
      .select({ id: integrationWebhooks.id })
      .from(integrationWebhooks)
      .where(ofIntegration)
      .orderBy(desc(integrationWebhooks.id))
      .offset(keep)
      .limit(1);
    if (firstPast) {
      await this.db.delete(integrationWebhooks).where(and(ofIntegration, lte(integrationWebhooks.id, firstPast.id)));
    }
    return this.toWebhook(row);
  }

  async listWebhooks(integrationId: number, limit: number): Promise<IntegrationWebhook[]> {
    const rows = await this.db
      .select()
      .from(integrationWebhooks)
      .where(eq(integrationWebhooks.integrationId, integrationId))
      .orderBy(desc(integrationWebhooks.id))
      .limit(limit);
    return rows.map((row) => this.toWebhook(row));
  }

  async findSubscription(integrationId: number, externalId: string): Promise<IntegrationSubscription | null> {
    const [row] = await this.db
      .select()
      .from(integrationSubscriptions)
      .where(and(eq(integrationSubscriptions.integrationId, integrationId), eq(integrationSubscriptions.externalId, externalId)));
    if (!row) return null;
    const { integrationId: _, ...subscription } = row;
    return subscription;
  }

  async saveSubscription(integrationId: number, subscription: IntegrationSubscription): Promise<void> {
    const { externalId, ...state } = subscription;
    await this.db
      .insert(integrationSubscriptions)
      .values({ integrationId, externalId, ...state })
      .onConflictDoUpdate({
        target: [integrationSubscriptions.integrationId, integrationSubscriptions.externalId],
        set: state,
        // Webhooks come out of order: an older one does not undo a later one.
        setWhere: sql`${integrationSubscriptions.changedAt} <= excluded.changed_at`,
      });
  }
}

function toImport(stored: unknown): IntegrationImport | null {
  if (!stored || typeof stored !== "object") return null;
  const value = stored as Record<string, unknown> & IntegrationImport;
  return {
    ...value,
    startedAt: new Date(value.startedAt),
    finishedAt: value.finishedAt ? new Date(value.finishedAt) : null,
  };
}
