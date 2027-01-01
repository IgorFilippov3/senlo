// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ServiceHooks } from "../hooks";
import { consoleLogger, type Logger } from "../logger";
import type { ILogRetentionRepository } from "../ports";
import { PAGE_VIEW_RETENTION_DAYS } from "../site-tracking";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Rows per delete statement: small enough to keep each one short, large enough to finish. */
export const LOG_RETENTION_BATCH_SIZE = 5_000;

/**
 * A PENDING send younger than this is kept whatever the retention: the
 * queue may still be retrying it, and its log row is where the worker will
 * write the outcome.
 */
export const PENDING_GRACE_DAYS = 3;

export interface LogRetentionResult {
  /**
   * `not_backfilled`: the statistics were not backfilled yet, so no log row
   * or campaign event was deleted (contact events were: they have no counters).
   */
  status: "done" | "not_backfilled";
  sendLogs: number;
  events: number;
  /** Rows of the automation event log (`contact_events`). */
  contactEvents: number;
  /** Rows of the message log (`message_logs`: SMS). */
  messageLogs: number;
  /** Page views (`page_views`), kept `PAGE_VIEW_RETENTION_DAYS` in every project. */
  pageViews: number;
  dailyUniques: number;
  /** Projects with a retention that were cleaned. */
  projects: number;
}

/**
 * The daily cleanup: deletes delivery log rows, raw campaign events and the
 * automation event log older than each project's retention
 * (`RetentionPolicy`), in batches. A project whose retention is `null` (the
 * self-hosted default) is not touched. Statistics stay: they are daily
 * counters, written when the rows were.
 *
 * No delivery log row or campaign event is deleted until the statistics
 * backfill has run: the rows it would count are the only copy of the history
 * before the counters existed. The event log and the message log (SMS) have
 * no counters, so they follow the retention either way. The record of today's unique openers is pruned
 * either way too: it is not history, only what makes today's unique count
 * exact.
 */
export class LogRetentionService {
  constructor(
    private readonly repo: ILogRetentionRepository,
    private readonly hooks: ServiceHooks,
    private readonly logger: Logger = consoleLogger,
    private readonly options: { batchSize?: number; now?: () => Date } = {},
  ) {}

  async run(): Promise<LogRetentionResult> {
    const now = (this.options.now ?? (() => new Date()))();
    const limit = this.options.batchSize ?? LOG_RETENTION_BATCH_SIZE;

    // Today and yesterday stay (the app and the database may disagree
    // about midnight by a little).
    const beforeDay = new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10);
    const dailyUniques = await this.drain(() => this.repo.deleteDailyUniques({ beforeDay, limit }), limit);

    const backfilled = await this.repo.isStatsBackfilled();
    if (!backfilled) {
      this.logger.warn(
        "Log retention skipped for delivery logs and campaign events: the daily statistics are not backfilled yet. Run `pnpm db:backfill-stats`.",
      );
    }

    const keepPendingSince = new Date(now.getTime() - PENDING_GRACE_DAYS * DAY_MS);
    let sendLogs = 0;
    let events = 0;
    let contactEvents = 0;
    let messageLogs = 0;
    let projects = 0;
    let pageViews = 0;
    const projectIds = await this.repo.listProjectIds();

    // Page views follow their own window, the same everywhere, self-hosted included.
    const deleteViews = this.repo.deletePageViews?.bind(this.repo);
    if (deleteViews) {
      const before = new Date(now.getTime() - PAGE_VIEW_RETENTION_DAYS * DAY_MS);
      for (const projectId of projectIds) {
        pageViews += await this.drain(() => deleteViews(projectId, { before, limit }), limit);
      }
    }

    for (const projectId of projectIds) {
      const days = await this.hooks.logRetentionDays(projectId);
      if (days === null) continue;
      if (!Number.isInteger(days) || days < 1) {
        this.logger.error("Log retention skipped for a project: the policy returned an invalid number of days", {
          projectId,
          days,
        });
        continue;
      }

      const before = new Date(now.getTime() - days * DAY_MS);
      const logs = backfilled
        ? await this.drain(() => this.repo.deleteSendLogs(projectId, { before, keepPendingSince, limit }), limit)
        : 0;
      const raw = backfilled ? await this.drain(() => this.repo.deleteEvents(projectId, { before, limit }), limit) : 0;
      const contact = await this.drain(() => this.repo.deleteContactEvents(projectId, { before, limit }), limit);
      const deleteMessages = this.repo.deleteMessageLogs?.bind(this.repo);
      const messages = deleteMessages
        ? await this.drain(() => deleteMessages(projectId, { before, keepPendingSince, limit }), limit)
        : 0;
      projects += 1;
      sendLogs += logs;
      events += raw;
      contactEvents += contact;
      messageLogs += messages;
      if (logs > 0 || raw > 0 || contact > 0 || messages > 0) {
        this.logger.info("Log retention: rows deleted", {
          projectId,
          retentionDays: days,
          sendLogs: logs,
          events: raw,
          contactEvents: contact,
          messageLogs: messages,
        });
      }
    }

    this.logger.info("Log retention done", { projects, sendLogs, events, contactEvents, messageLogs, pageViews, dailyUniques });
    return {
      status: backfilled ? "done" : "not_backfilled",
      sendLogs,
      events,
      contactEvents,
      messageLogs,
      pageViews,
      dailyUniques,
      projects,
    };
  }

  /** Repeats a batch delete until a batch comes back short; the total removed. */
  private async drain(batch: () => Promise<number>, limit: number): Promise<number> {
    let total = 0;
    for (;;) {
      const deleted = await batch();
      total += deleted;
      if (deleted < limit) return total;
    }
  }
}
