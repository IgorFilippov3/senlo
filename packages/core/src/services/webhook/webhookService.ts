// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Campaign, EmailProvider, TriggeredSendLog } from "../../domain";
import type { ContactBlockedListener } from "../../ports";
import { consoleLogger, type Logger } from "../../logger";
import type {
  ContactRepository,
  ICampaignRepository,
  IEmailProviderRepository,
  IProjectRepository,
  ISuppressionRepository,
  ITriggeredSendLogRepository,
} from "../../ports";
import { postmarkWebhookAdapter } from "./postmark";
import { resendWebhookAdapter } from "./resend";
import { sendGridWebhookAdapter } from "./sendgrid";
import { mailjetWebhookAdapter } from "./mailjet";
import { sesWebhookAdapter } from "./ses";
import { groundmailWebhookAdapter } from "./groundmail";
import type {
  DeliveryEvent,
  WebhookAdapter,
  WebhookProviderType,
  WebhookResult,
} from "./types";

export interface WebhookServiceRepositories {
  campaigns: ICampaignRepository;
  contacts: ContactRepository;
  projects: IProjectRepository;
  providers: IEmailProviderRepository;
  sendLogs: ITriggeredSendLogRepository;
  suppressions: ISuppressionRepository;
}

/** The error of a send the provider's address check did not let through; people read it in the logs. */
export const NOT_SENT_ERROR =
  "Not sent: this address does not look able to receive email. Check it for typos.";

interface EventScope {
  campaign: Campaign | null;
  logEntry: TriggeredSendLog | null;
  contactId: number | null;
}

/**
 * Receives provider callbacks (deliveries, bounces, complaints, opens,
 * clicks), authenticates them against the project's provider and writes the
 * outcome: send-log status, campaign event, suppression.
 *
 * The HTTP layer only passes the raw body and headers in and maps the result
 * to a status code; everything a provider's format implies lives in its
 * adapter.
 */
export class WebhookService {
  private readonly adapters: ReadonlyMap<WebhookProviderType, WebhookAdapter>;

  constructor(
    private readonly repos: WebhookServiceRepositories,
    private readonly logger: Logger = consoleLogger,
    adapters: WebhookAdapter[] = [
      resendWebhookAdapter,
      postmarkWebhookAdapter,
      sendGridWebhookAdapter,
      mailjetWebhookAdapter,
      sesWebhookAdapter,
      groundmailWebhookAdapter,
    ],
    /** Told after a bounce or spam report suppresses an address (automations end lifecycle runs). */
    private readonly onContactBlocked?: ContactBlockedListener,
  ) {
    this.adapters = new Map(adapters.map((a) => [a.type, a]));
  }

  async handle(
    providerType: WebhookProviderType,
    rawBody: string,
    headers: Record<string, string>,
    /** The callback URL's query, for adapters that bind the provider there (SES). */
    query: Record<string, string> = {},
  ): Promise<WebhookResult> {
    const adapter = this.adapters.get(providerType);
    if (!adapter) throw new Error(`No webhook adapter for ${providerType}`);

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      this.logger.error("Webhook payload is not JSON", { provider: providerType });
      return { status: "rejected", reason: "invalid_payload" };
    }

    const lowered = lowerCaseKeys(headers);
    if (adapter.providerIdFrom) return this.handleProviderBound(adapter, rawBody, lowered, query);
    if (adapter.split) return this.handleBatch(adapter, body, rawBody, lowered);

    // The project tag picks whose secret the event is checked against. Until
    // the check passes nothing else in the body is trusted.
    const projectId = adapter.readProjectId(body);
    if (!projectId) {
      this.logger.warn("Webhook without a project tag", { provider: providerType });
      return { status: "ignored", reason: "no_project" };
    }

    const auth = await this.authenticate(adapter, projectId, rawBody, lowered);
    if (auth.status !== "verified") return auth;

    const event = adapter.normalize(auth.payload);
    if (!event) {
      this.logger.debug("Webhook event not tracked or incomplete", {
        provider: providerType,
        projectId,
      });
      return { status: "ignored", reason: "untracked_event" };
    }

    await this.apply(projectId, event);
    return { status: "processed", event };
  }

  /**
   * A provider named in the callback URL (SES via SNS). The body is checked
   * against that provider's secret before anything in it is read; then a
   * handshake is answered, or the event's project (from the verified body)
   * must be one that sends through this provider.
   */
  private async handleProviderBound(
    adapter: WebhookAdapter,
    rawBody: string,
    headers: Record<string, string>,
    query: Record<string, string>,
  ): Promise<WebhookResult> {
    const providerType = adapter.type;
    const providerId = adapter.providerIdFrom!(query);
    if (!providerId) {
      this.logger.warn("Webhook without a provider id in the URL", { provider: providerType });
      return { status: "ignored", reason: "no_provider" };
    }

    const provider = await this.repos.providers.findById(providerId);
    if (!provider || provider.type !== providerType) {
      this.logger.warn("Webhook for an unknown provider or one of another type", {
        provider: providerType,
        providerId,
      });
      return { status: "ignored", reason: "unknown_provider" };
    }

    const auth = await this.verifyWith(adapter, provider, rawBody, headers);
    if (auth.status !== "verified") return auth;

    if (adapter.handshake && (await adapter.handshake(auth.payload))) {
      this.logger.info("Webhook subscription handshake answered", { provider: providerType, providerId });
      return { status: "ignored", reason: "subscription_confirmed" };
    }

    const projectId = adapter.readProjectId(auth.payload);
    if (!projectId) {
      this.logger.warn("Webhook without a project tag", { provider: providerType, providerId });
      return { status: "ignored", reason: "no_project" };
    }
    const project = await this.repos.projects.findById(projectId);
    if (!project || project.providerId !== provider.id) {
      this.logger.warn("Webhook event for a project that does not use this provider", {
        provider: providerType,
        providerId,
        projectId,
      });
      return { status: "ignored", reason: "provider_mismatch" };
    }

    const event = adapter.normalize(auth.payload);
    if (!event) {
      this.logger.debug("Webhook event not tracked or incomplete", { provider: providerType, projectId });
      return { status: "ignored", reason: "untracked_event" };
    }

    await this.apply(projectId, event);
    return { status: "processed", event };
  }

  /**
   * A body of several events. They are grouped by project, and each group
   * is applied only if the whole body verifies against that project's
   * provider: one SendGrid account can serve several projects, and the
   * signature covers the body, not single events.
   */
  private async handleBatch(
    adapter: WebhookAdapter,
    body: unknown,
    rawBody: string,
    headers: Record<string, string>,
  ): Promise<WebhookResult> {
    const provider = adapter.type;
    const items = adapter.split!(body);
    if (!items) {
      this.logger.error("Webhook payload is not a batch", { provider });
      return { status: "rejected", reason: "invalid_payload" };
    }

    const projectIds = new Set<number>();
    for (const item of items) {
      const projectId = adapter.readProjectId(item);
      if (projectId) projectIds.add(projectId);
    }
    if (projectIds.size === 0) {
      this.logger.warn("Webhook batch without a project tag", { provider });
      return { status: "ignored", reason: "no_project" };
    }

    const events: DeliveryEvent[] = [];
    let verifiedAny = false;
    let rejection: Extract<WebhookResult, { status: "rejected" }> | null = null;
    let firstIgnored: Extract<WebhookResult, { status: "ignored" }> | null = null;

    for (const projectId of projectIds) {
      const auth = await this.authenticate(adapter, projectId, rawBody, headers);
      if (auth.status === "rejected") {
        rejection ??= auth;
        continue;
      }
      if (auth.status === "ignored") {
        firstIgnored ??= auth;
        continue;
      }
      verifiedAny = true;
      // Events are taken from the verified payload, never the unverified one.
      for (const item of adapter.split!(auth.payload) ?? []) {
        if (adapter.readProjectId(item) !== projectId) continue;
        const event = adapter.normalize(item);
        if (!event) continue;
        await this.apply(projectId, event);
        events.push(event);
      }
    }

    if (!verifiedAny) {
      return rejection ?? firstIgnored ?? { status: "ignored", reason: "no_project" };
    }
    if (events.length === 0) return { status: "ignored", reason: "untracked_event" };
    return { status: "batch_processed", events, notApplied: items.length - events.length };
  }

  /**
   * Finds the project's provider and checks the body against its secret.
   * `headers` are lower-cased.
   */
  private async authenticate(
    adapter: WebhookAdapter,
    projectId: number,
    rawBody: string,
    headers: Record<string, string>,
  ): Promise<
    | { status: "verified"; payload: unknown }
    | Extract<WebhookResult, { status: "ignored" | "rejected" }>
  > {
    const providerType = adapter.type;
    const project = await this.repos.projects.findById(projectId);
    if (!project?.providerId) {
      this.logger.warn("Webhook for an unknown project or one without a provider", {
        provider: providerType,
        projectId,
      });
      return { status: "ignored", reason: "unknown_project" };
    }

    const provider = await this.repos.providers.findById(project.providerId);
    if (!provider || provider.type !== providerType) {
      this.logger.warn("Webhook provider does not match the project's provider", {
        provider: providerType,
        projectId,
      });
      return { status: "ignored", reason: "provider_mismatch" };
    }

    return this.verifyWith(adapter, provider, rawBody, headers);
  }

  /** Checks the body against the provider's secret. `headers` are lower-cased. */
  private async verifyWith(
    adapter: WebhookAdapter,
    provider: EmailProvider,
    rawBody: string,
    headers: Record<string, string>,
  ): Promise<
    | { status: "verified"; payload: unknown }
    | Extract<WebhookResult, { status: "rejected" }>
  > {
    const providerType = adapter.type;
    // Without a secret anyone could post bounces and fill the suppression
    // list, so an unconfigured secret refuses every event rather than
    // accepting them all.
    if (provider.configUnreadable) {
      this.logger.error("Webhook refused: the provider's stored config cannot be decrypted", {
        provider: providerType,
        providerId: provider.id,
      });
      return { status: "rejected", reason: "secret_not_configured" };
    }
    const secret = provider.config.webhook_secret;
    if (typeof secret !== "string" || !secret) {
      this.logger.error("Webhook secret is not configured for the provider", {
        provider: providerType,
        providerId: provider.id,
      });
      return { status: "rejected", reason: "secret_not_configured" };
    }

    const verified = await adapter.verify(rawBody, headers, secret);
    if (verified === null) {
      this.logger.error("Webhook verification failed", {
        provider: providerType,
        providerId: provider.id,
      });
      return { status: "rejected", reason: "invalid_signature" };
    }
    return { status: "verified", payload: verified };
  }

  /** Writes a verified event that belongs to `projectId`. */
  async apply(projectId: number, event: DeliveryEvent): Promise<void> {
    const { campaign, logEntry, contactId } = await this.scope(projectId, event);
    const rawKey = `${event.provider.toLowerCase()}_event`;

    switch (event.type) {
      case "DELIVERED":
      case "BOUNCE":
      case "SPAM_REPORT": {
        if (logEntry) {
          await this.repos.sendLogs.update(logEntry.id, {
            status:
              event.type === "BOUNCE"
                ? "BOUNCED"
                : event.type === "SPAM_REPORT"
                  ? "COMPLAINED"
                  : "DELIVERED",
            data: { ...logEntry.data, [rawKey]: event.raw },
          });
        }
        if (campaign) {
          await this.repos.campaigns.logEvent({
            campaignId: campaign.id,
            contactId,
            email: event.email,
            type: event.type,
            metadata: { [rawKey]: event.raw },
          });
        }
        if (event.type !== "DELIVERED") {
          this.logger.info("Suppressing an address after a provider event", {
            projectId,
            reason: event.type,
          });
          await this.suppressOnce(
            projectId,
            event.email,
            event.type === "BOUNCE" ? "BOUNCE" : "SPAM",
          );
        }
        return;
      }
      case "NOT_SENT": {
        // Not suppressed: the check is a guess and may pass the address next time.
        if (logEntry) {
          await this.repos.sendLogs.update(logEntry.id, {
            status: "FAILED",
            error: NOT_SENT_ERROR,
            data: { ...logEntry.data, [rawKey]: event.raw },
          });
        }
        if (campaign) {
          await this.repos.campaigns.logEvent({
            campaignId: campaign.id,
            contactId,
            email: event.email,
            type: "FAILED",
            metadata: { error: NOT_SENT_ERROR, [rawKey]: event.raw },
          });
        }
        return;
      }
      case "OPEN":
      case "CLICK": {
        if (campaign) {
          await this.repos.campaigns.logEvent({
            campaignId: campaign.id,
            contactId,
            email: event.email,
            type: event.type,
            // The send it reports on: an automation step's email counts for that step too.
            sendLogId: logEntry?.id ?? null,
            metadata: { [rawKey]: event.raw, url: event.url },
          });
        }
        return;
      }
    }
  }

  /**
   * Resolves what the event refers to, inside one project only.
   *
   * The project is what the signature or secret was checked against. The
   * message id, campaign id and contact id are matched globally by the
   * repositories, so each is kept only if it belongs to that project.
   * Without this, a tenant with a valid secret could tag events with another
   * tenant's campaign and write bounces and deliveries into it.
   */
  private async scope(projectId: number, event: DeliveryEvent): Promise<EventScope> {
    const { campaigns, sendLogs, contacts } = this.repos;
    const inProject = (campaign: Campaign | null) =>
      campaign && campaign.projectId === projectId ? campaign : null;

    let campaign = event.campaignId
      ? inProject(await campaigns.findById(event.campaignId))
      : null;

    let logEntry = await sendLogs.findByProviderMessageId(event.providerMessageId);
    if (logEntry) {
      const logCampaign =
        campaign?.id === logEntry.campaignId
          ? campaign
          : inProject(await campaigns.findById(logEntry.campaignId));
      if (!logCampaign) {
        logEntry = null;
      } else {
        campaign ??= logCampaign;
      }
    }

    if (!logEntry && campaign) {
      logEntry = await sendLogs.findLatestByCampaignAndEmail(campaign.id, event.email);
    }

    let contactId: number | null = null;
    if (event.contactId) {
      const contact = await contacts.findById(event.contactId);
      if (contact && contact.projectId === projectId) contactId = contact.id;
    }

    return { campaign, logEntry, contactId };
  }

  /** Adds the address to the project's suppression list once. */
  private async suppressOnce(
    projectId: number,
    email: string,
    reason: "BOUNCE" | "SPAM",
  ): Promise<void> {
    const existing = await this.repos.suppressions.findByProjectAndEmail(projectId, email);
    if (!existing) {
      await this.repos.suppressions.create({ projectId, email, reason });
      await this.onContactBlocked?.({ projectId, email, reason }).catch((error) =>
        this.logger.error("Contact blocked listener failed", {
          projectId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }
}

function lowerCaseKeys(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) out[key.toLowerCase()] = value;
  return out;
}
