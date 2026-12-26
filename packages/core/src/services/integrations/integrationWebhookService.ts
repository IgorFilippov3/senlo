// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { BillingAttributes, BillingEvent, BillingEventType } from "../../billing-events";
import type { Integration, IntegrationSubscription, IntegrationWebhook } from "../../domain";
import { QuotaExceededError } from "../../errors";
import { consoleLogger, logError, type Logger } from "../../logger";
import type { ContactChangeListener, ContactRepository, IContactEventRepository, IIntegrationRepository } from "../../ports";
import type { AudienceService } from "../audienceService";
import type { AutomationService } from "../automationService";
import type { EventRegistryService } from "../eventRegistryService";
import { isRevenueEvent, type PaymentSource, type RevenueService } from "../revenueService";
import { INTEGRATION_ADAPTERS } from "./adapters";
import { contactForCustomer } from "./customerContact";
import {
  IntegrationApiError,
  UnusableWebhookError,
  type BillingUpdate,
  type IntegrationAdapter,
  type IntegrationWebhookResult,
} from "./types";

export interface IntegrationWebhookRepositories {
  integrations: Pick<IIntegrationRepository, "findById" | "update" | "recordWebhook" | "findSubscription" | "saveSubscription">;
  contacts: Pick<ContactRepository, "findByEmailAnyCase" | "update" | "mergeAttributes">;
  contactEvents: Pick<IContactEventRepository, "findByIdempotencyKey" | "existsSince">;
}

/** Shown in the webhook log; what exactly went wrong is in the server's log. */
const TEMPORARY_FAILURE = "Senlo could not process it. The service will send it again.";

/**
 * Turns the webhooks of connected services into events: checks the
 * signature, finds or creates the contact by email, updates their billing
 * attributes and passes the event on the way `POST /api/events` does. What
 * each service's format implies lives in its adapter.
 */
export class IntegrationWebhookService {
  private readonly adapters: ReadonlyMap<string, IntegrationAdapter>;

  constructor(
    private readonly repos: IntegrationWebhookRepositories,
    private readonly audience: Pick<AudienceService, "addContactQuietly">,
    private readonly automation: Pick<AutomationService, "handleEvent">,
    private readonly registry: Pick<EventRegistryService, "describeIntegrationEvents">,
    private readonly logger: Logger = consoleLogger,
    adapters: readonly IntegrationAdapter[] = INTEGRATION_ADAPTERS,
    /** Told of new billing attributes that come without an event; an event tells by itself. */
    private readonly contactChanged: ContactChangeListener | null = null,
    /** For a payment whose first webhook failed at counting it. */
    private readonly revenue: Pick<RevenueService, "record"> | null = null,
  ) {
    this.adapters = new Map(adapters.map((a) => [a.provider, a]));
  }

  /**
   * One webhook, as received. Throws when it could not be processed for now:
   * the route answers 500 and the service sends it again.
   */
  async handle(
    provider: string,
    integrationId: number,
    rawBody: string,
    headers: Record<string, string>,
  ): Promise<IntegrationWebhookResult> {
    const adapter = this.adapters.get(provider);
    const integration = adapter ? await this.repos.integrations.findById(integrationId) : null;
    if (!adapter || !integration || integration.provider !== provider) return { status: "rejected", reason: "not_found" };
    if (integration.configUnreadable) {
      this.logger.error("Integration config cannot be decrypted", { integrationId, provider });
      return { status: "rejected", reason: "secret_not_configured" };
    }

    // Anyone can post here: until the signature holds, nothing is written, not even to the log.
    const lowered = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    if (!(await adapter.verify({ rawBody, headers: lowered }, integration.config))) {
      this.logger.warn("Integration webhook with a wrong signature", { integrationId, provider });
      return { status: "rejected", reason: "invalid_signature" };
    }
    const body = parseJson(rawBody);
    const webhook = adapter.identify(body);
    if (!webhook) return { status: "rejected", reason: "invalid_payload" };

    const { projectId } = integration;
    // Prefixed: the project's own keys (`POST /api/events`) share the namespace.
    const idempotencyKey = `${integration.provider}:${webhook.id}`;
    const seen = await this.repos.contactEvents.findByIdempotencyKey(projectId, idempotencyKey);
    if (seen && !isRevenueEvent(seen.name)) return { status: "duplicate" };

    try {
      const update = await adapter.read(body, integration.config, (id) => this.repos.integrations.findSubscription(integration.id, id));
      const source = paymentSource(update, integration, adapter);
      if (seen) {
        // The first time may have failed at this alone; counted already, it changes nothing.
        if (source) await this.revenue?.record(seen, source);
        return { status: "duplicate" };
      }
      const attributes = definedOnly(update?.attributes);
      if (!update || (!update.event && !attributes)) {
        await this.note(integration, webhook, { outcome: "ignored" });
        return { status: "ignored" };
      }

      const contact = await contactForCustomer(this.repos.contacts, this.audience, projectId, update.customer);
      // Before the event, so that the automations it starts read the new state.
      if (attributes) await this.repos.contacts.mergeAttributes(contact.id, attributes);

      let detail: string | null = null;
      if (update.event) {
        // Before the event, so that its entry notes when it came.
        await this.describeEvent(projectId, update.event.name);
        const event = await this.withRecovery(update.event, contact.id, update.renewalBilledAt);
        try {
          const { duplicate } = await this.automation.handleEvent({
            projectId,
            contactId: contact.id,
            name: event.name,
            payload: { ...event.payload },
            idempotencyKey: update.eventKey ? `${integration.provider}:${update.eventKey}` : idempotencyKey,
            ...(source ? { source } : {}),
          });
          if (duplicate) {
            if (attributes) await this.contactChanged?.(projectId, contact.id);
            await this.remember(integration, update.subscription);
            return { status: "duplicate" };
          }
        } catch (error) {
          // The event is stored; sending it again would not raise the plan's limit.
          if (!(error instanceof QuotaExceededError)) throw error;
          detail = error.message;
        }
      } else {
        await this.contactChanged?.(projectId, contact.id);
      }
      // After the event: until it is stored, a repeated webhook has to find the state before the change.
      await this.remember(integration, update.subscription);
      await this.note(integration, webhook, { outcome: "processed", event: update.event?.name ?? null, detail });
      return { status: "processed" };
    } catch (error) {
      if (error instanceof UnusableWebhookError || error instanceof QuotaExceededError) {
        await this.note(integration, webhook, { outcome: "failed", detail: error.message });
        return { status: "failed" };
      }
      logError(this.logger, "Error processing integration webhook", error, {
        integrationId,
        provider,
        webhookId: webhook.id,
        type: webhook.type,
      });
      const detail = error instanceof IntegrationApiError ? error.message : TEMPORARY_FAILURE;
      await this.note(integration, webhook, { outcome: "failed", detail });
      throw error;
    }
  }

  /**
   * A renewal that was declined first, and then paid by the customer
   * themselves: only Senlo's own record of `payment_failed` tells. That
   * record outlives the event log.
   */
  private async withRecovery(event: BillingEvent, contactId: number, billedAt: Date | undefined): Promise<BillingEvent> {
    if (event.name !== "payment_succeeded" || event.payload.payment_kind !== "renewal" || !billedAt) return event;
    if (!(await this.repos.contactEvents.existsSince(contactId, "payment_failed", billedAt))) return event;
    return { ...event, payload: { ...event.payload, payment_kind: "recovered" } };
  }

  /** For the Events page and the builder only: a failure is logged and the event goes on. */
  private async describeEvent(projectId: number, name: BillingEventType): Promise<void> {
    try {
      await this.registry.describeIntegrationEvents(projectId, [name]);
    } catch (error) {
      logError(this.logger, "Could not describe an integration event", error, { projectId, event: name });
    }
  }

  /** The event is out by now, so a failure here is only logged. */
  private async remember({ id }: Integration, subscription: IntegrationSubscription | undefined): Promise<void> {
    if (!subscription) return;
    try {
      await this.repos.integrations.saveSubscription(id, subscription);
    } catch (error) {
      logError(this.logger, "Could not remember an integration's subscription", error, { integrationId: id });
    }
  }

  /** The webhook log and the integration's state. The webhook is dealt with by now, so a failure here is only logged. */
  private async note(
    integration: Integration,
    webhook: { id: string; type: string },
    result: Pick<IntegrationWebhook, "outcome"> & Partial<Pick<IntegrationWebhook, "event" | "detail">>,
  ): Promise<void> {
    const state: Parameters<IIntegrationRepository["update"]>[1] = { lastEventAt: new Date() };
    if (result.outcome === "failed") Object.assign(state, { status: "error", lastError: result.detail });
    // One that Senlo has no use for proves the connection, but does not undo an error.
    else if (result.outcome === "processed" || integration.status === "pending") {
      Object.assign(state, { status: "active", lastError: null });
    }
    try {
      await this.repos.integrations.recordWebhook({
        integrationId: integration.id,
        externalId: webhook.id,
        type: webhook.type,
        ...result,
      });
      await this.repos.integrations.update(integration.id, state);
    } catch (error) {
      logError(this.logger, "Could not log an integration webhook", error, { integrationId: integration.id });
    }
  }
}

function paymentSource(
  update: BillingUpdate | null,
  { provider, config }: Integration,
  adapter: IntegrationAdapter,
): PaymentSource | null {
  return update?.payment ? { provider, testMode: adapter.describe(config).testMode, ...update.payment } : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Without what the adapter left undefined; null when nothing is left. */
function definedOnly(attributes: Partial<BillingAttributes> | undefined): Record<string, unknown> | null {
  const entries = Object.entries(attributes ?? {}).filter(([, value]) => value !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}
