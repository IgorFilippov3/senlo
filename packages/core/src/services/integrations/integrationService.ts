// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { AccessGuard } from "../../access";
import { BILLING_EVENT_TYPES } from "../../billing-events";
import { auditActor, type Caller } from "../../caller";
import type { Integration, IntegrationWebhook, PublicIntegration } from "../../domain";
import { NotFoundError } from "../../errors";
import { ServiceHooks } from "../../hooks";
import { consoleLogger, logError, type Logger } from "../../logger";
import type { IIntegrationRepository, IProjectRepository } from "../../ports";
import type { EventRegistryService } from "../eventRegistryService";
import { INTEGRATION_ADAPTERS } from "./adapters";
import type { IntegrationAdapter } from "./types";

/** How many of the latest webhooks the Integrations page shows. */
export const RECENT_WEBHOOKS = 20;

export interface IntegrationRepositories {
  projects: Pick<IProjectRepository, "findById">;
  integrations: IIntegrationRepository;
}

/**
 * Connects a workspace to the services its billing events come from. Their
 * secrets never leave here: callers get `PublicIntegration`.
 */
export class IntegrationService {
  private readonly access: AccessGuard;
  private readonly adapters: ReadonlyMap<string, IntegrationAdapter>;

  constructor(
    private readonly repos: IntegrationRepositories,
    private readonly registry: Pick<EventRegistryService, "describeIntegrationEvents">,
    /** Where the services reach this Senlo: the host's own address, not a project's domain. */
    private readonly appUrl: string,
    access?: AccessGuard,
    private readonly hooks: ServiceHooks = ServiceHooks.none,
    private readonly logger: Logger = consoleLogger,
    adapters: readonly IntegrationAdapter[] = INTEGRATION_ADAPTERS,
  ) {
    this.access = access ?? new AccessGuard(repos.projects);
    this.adapters = new Map(adapters.map((a) => [a.provider, a]));
  }

  async list(caller: Caller, projectId: number): Promise<PublicIntegration[]> {
    await this.access.requireProject(caller, projectId, "read");
    const integrations = await this.repos.integrations.findByProject(projectId);
    return integrations.flatMap((integration) => {
      const adapter = this.adapters.get(integration.provider);
      return adapter ? [toPublic(integration, adapter)] : [];
    });
  }

  /** The latest webhooks of a connected service, newest first. */
  async recentWebhooks(caller: Caller, projectId: number, provider: string): Promise<IntegrationWebhook[]> {
    await this.access.requireProject(caller, projectId, "read");
    const { integration } = await this.require(projectId, provider);
    return this.repos.integrations.listWebhooks(integration.id, RECENT_WEBHOOKS);
  }

  /**
   * Connects the service, or connects it anew with another key. What the
   * service refuses is a `FormValidationError`, and leaves things as they were.
   */
  async connect(caller: Caller, projectId: number, provider: string, rawInput: unknown): Promise<PublicIntegration> {
    await this.access.requireProject(caller, projectId, "write");
    const adapter = this.adapter(provider);
    // The row comes first: its id is in the address the service will call.
    const created = await this.repos.integrations.create({ projectId, provider: adapter.provider });
    const integration = created ?? (await this.require(projectId, provider)).integration;

    let config: Record<string, unknown>;
    try {
      config = await adapter.connect(rawInput, `${this.appUrl.replace(/\/+$/, "")}/api/integrations/${provider}/${integration.id}`);
    } catch (error) {
      if (created) await this.repos.integrations.delete(created.id);
      throw error;
    }

    let saved: Integration | null;
    try {
      saved = await this.repos.integrations.update(integration.id, { config, status: "active", lastError: null });
      if (!saved) throw new NotFoundError("Integration");
    } catch (error) {
      // Nobody would know the secret of its webhooks.
      await this.undo(adapter, integration, config);
      if (created) await this.repos.integrations.delete(created.id);
      throw error;
    }
    // The webhook of the key before, which may be of another account.
    if (!created) await this.undo(adapter, integration, integration.config);

    await this.describeEvents(projectId);
    await this.audit(caller, created ? "connected" : "reconnected", saved);
    return toPublic(saved, adapter);
  }

  /**
   * Forgets the service and its keys. `webhookRemoved: false`: the service
   * did not delete its side (the key no longer works), so the user has to.
   */
  async disconnect(caller: Caller, projectId: number, provider: string): Promise<{ webhookRemoved: boolean }> {
    await this.access.requireProject(caller, projectId, "write");
    const { integration, adapter } = await this.require(projectId, provider);
    const webhookRemoved = !integration.configUnreadable && (await this.undo(adapter, integration, integration.config));
    await this.repos.integrations.delete(integration.id);
    await this.audit(caller, "disconnected", integration);
    return { webhookRemoved };
  }

  private adapter(provider: string): IntegrationAdapter {
    const adapter = this.adapters.get(provider);
    if (!adapter) throw new NotFoundError("Integration");
    return adapter;
  }

  private async require(projectId: number, provider: string): Promise<{ integration: Integration; adapter: IntegrationAdapter }> {
    const adapter = this.adapter(provider);
    const integration = (await this.repos.integrations.findByProject(projectId)).find((i) => i.provider === provider);
    if (!integration) throw new NotFoundError("Integration");
    return { integration, adapter };
  }

  /** Whether the service's side is gone. A failure is not the user's problem to solve first. */
  private async undo(adapter: IntegrationAdapter, { id, provider }: Integration, config: Record<string, unknown>): Promise<boolean> {
    try {
      await adapter.disconnect(config);
      return true;
    } catch (error) {
      logError(this.logger, "Could not remove an integration's webhook", error, { integrationId: id, provider });
      return false;
    }
  }

  /** All at once, so that an automation can be built before the first one comes. They are also described as they come. */
  private async describeEvents(projectId: number): Promise<void> {
    try {
      await this.registry.describeIntegrationEvents(projectId, BILLING_EVENT_TYPES);
    } catch (error) {
      logError(this.logger, "Could not describe integration events", error, { projectId });
    }
  }

  private audit(caller: Caller, verb: string, { id, projectId, provider }: Integration) {
    return this.hooks.audit({
      actor: auditActor(caller),
      action: `integration.${verb}`,
      target: { type: "integration", id, projectId },
      details: { provider },
    });
  }
}

function toPublic(integration: Integration, adapter: IntegrationAdapter): PublicIntegration {
  const { id, provider, configUnreadable, status, lastEventAt, lastError, createdAt } = integration;
  return {
    id,
    provider,
    ...(configUnreadable ? { configUnreadable } : {}),
    status,
    lastEventAt,
    lastError,
    createdAt,
    ...adapter.describe(integration.config),
  };
}
