// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { OwnerScope } from "./access";
import type { ApiApplication } from "./api-principal";
import type { EmailProviderType, SmsProviderType } from "./domain";
import { QuotaExceededError } from "./errors";
import { consoleLogger, type Logger } from "./logger";

/**
 * Ports a managed install plugs into the points where core already acts.
 * Self-hosted passes none of them: nothing is metered, nothing is limited,
 * no audit trail is kept, exactly as before. Retention is the exception
 * that self-hosted sets too, from `LOG_RETENTION_DAYS`.
 *
 * Billing has no port of its own: what billing needs (an email went out, a
 * project or contact was added) is exactly what `UsageMeter` receives, so a
 * managed meter feeds billing from the same events.
 */

/** Something that happened and may count toward usage or a bill. */
export type UsageEvent =
  | {
      type: "email.sent";
      projectId: number;
      /** `null` for a send that belongs to no campaign. */
      campaignId: number | null;
      /** `"sandbox"`: a test through the host's sandbox, for a workspace with no provider. */
      provider: EmailProviderType | "sandbox";
      /**
       * A test send from the template editor: counted like any other send,
       * but not a sign that the workspace sends real mail (a host's
       * onboarding waits for the first send that is not a test).
       */
      test?: boolean;
    }
  | {
      /** An SMS the provider accepted: one message to one contact, however many parts it is billed as. */
      type: "sms.sent";
      projectId: number;
      provider: SmsProviderType;
      /** Parts the provider billed, when it said; null when not known yet. */
      segments: number | null;
      /** Sent by a test run of an automation. */
      test?: boolean;
    }
  | { type: "contact.created"; projectId: number; contactId: number }
  | { type: "project.created"; projectId: number; scope: OwnerScope }
  /** A workflow run started for a contact (one execution, however many steps it has). */
  | { type: "automation.started"; projectId: number; workflowId: number; executionId: number };

export interface UsageMeter {
  record(event: UsageEvent): Promise<void>;
}

/**
 * Something about to happen that a plan may forbid. Sends, contacts and
 * workflow runs name their project (none has a user behind it); a new
 * project names the scope it will belong to.
 */
export type QuotaAction =
  | { type: "email.send"; projectId: number }
  /** An SMS about to be sent by an automation step. */
  | { type: "sms.send"; projectId: number }
  | { type: "contact.create"; projectId: number }
  | { type: "project.create"; scope: OwnerScope }
  | { type: "automation.start"; projectId: number; workflowId: number };

export type QuotaDecision = { allowed: true } | { allowed: false; reason: string };

export interface QuotaPolicy {
  check(action: QuotaAction): Promise<QuotaDecision>;
}

/**
 * Who made a change: a user (in the UI, or through the API with an OAuth
 * token), or an API key. `client` is the API caller's `Senlo-Client` label
 * (`mcp/1.0.0`); absent for the UI. `application` is the AI app behind an
 * OAuth token (Cursor, ChatGPT).
 */
export type AuditActor =
  | { userId: string; client?: string | null; application?: ApiApplication | null }
  | { apiKeyId: number; client: string | null };

export interface AuditEntry {
  actor: AuditActor;
  /** `<resource>.<verb>`, e.g. `provider.created`, `workflow.status_changed`. */
  action: string;
  target: { type: AuditTargetType; id: number; projectId?: number };
  /** Small, non-secret details (a new status, a name); never credentials. */
  details?: Record<string, unknown>;
}

export type AuditTargetType =
  | "project"
  | "email_provider"
  /** No longer written; kept so audit rows recorded before AI providers were removed still type-check. */
  | "ai_provider"
  | "api_key"
  | "workflow"
  | "template"
  | "trigger"
  | "event"
  | "integration"
  | "segment";

export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
}

/**
 * How long a project's delivery log and raw campaign events are kept, in
 * days; `null` keeps them forever. Asked once a day by the retention job.
 * Statistics are not affected: they live in daily counters. Self-hosted
 * reads `LOG_RETENTION_DAYS` (`fixedLogRetention`); a managed install
 * answers by the project's plan.
 */
export interface RetentionPolicy {
  logRetentionDays(projectId: number): Promise<number | null>;
}

/** The same retention for every project: `SenloConfig.logRetentionDays`. */
export function fixedLogRetention(days: number | null | undefined): RetentionPolicy {
  return {
    async logRetentionDays() {
      return days ?? null;
    },
  };
}

export const keepLogsForever: RetentionPolicy = fixedLogRetention(null);

export const noUsageMeter: UsageMeter = { async record() {} };
export const allowAllQuotas: QuotaPolicy = {
  async check() {
    return { allowed: true };
  },
};
export const noAuditLog: AuditLog = { async record() {} };

/**
 * What services call. A meter or audit sink that fails is logged and
 * ignored: the change or send already happened, and failing it now would
 * show an error for something that worked, or make the queue retry a send
 * that went out. A quota check is different: it runs first, and a "no"
 * stops the action with `QuotaExceededError`.
 */
export class ServiceHooks {
  constructor(
    private readonly ports: {
      usage?: UsageMeter;
      quota?: QuotaPolicy;
      audit?: AuditLog;
      retention?: RetentionPolicy;
    } = {},
    private readonly logger: Logger = consoleLogger,
  ) {}

  /** No metering, no limits, no audit: self-hosted. */
  static readonly none = new ServiceHooks();

  /** Throws `QuotaExceededError` when the policy says no. */
  async requireQuota(action: QuotaAction): Promise<void> {
    const decision = await (this.ports.quota ?? allowAllQuotas).check(action);
    if (!decision.allowed) throw new QuotaExceededError(decision.reason);
  }

  async recordUsage(event: UsageEvent): Promise<void> {
    try {
      await (this.ports.usage ?? noUsageMeter).record(event);
    } catch (error) {
      this.logger.error("Usage meter failed", { event: event.type, error: messageOf(error) });
    }
  }

  /**
   * Days to keep a project's delivery log, `null` for forever. A policy that
   * fails is logged and answers `null`: when in doubt, nothing is deleted.
   */
  async logRetentionDays(projectId: number): Promise<number | null> {
    try {
      return await (this.ports.retention ?? keepLogsForever).logRetentionDays(projectId);
    } catch (error) {
      this.logger.error("Retention policy failed", { projectId, error: messageOf(error) });
      return null;
    }
  }

  async audit(entry: AuditEntry): Promise<void> {
    try {
      await (this.ports.audit ?? noAuditLog).record(entry);
    } catch (error) {
      this.logger.error("Audit log failed", { action: entry.action, error: messageOf(error) });
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
