// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Queue } from "bullmq";
import { AccessGuard } from "../../access";
import { auditActor, type Caller } from "../../caller";
import type { Contact, Integration, IntegrationImport, IntegrationSubscription, IntegrationWebhook, PublicIntegration } from "../../domain";
import { NotFoundError, QuotaExceededError, ValidationError } from "../../errors";
import { ServiceHooks } from "../../hooks";
import { consoleLogger, logError, type Logger } from "../../logger";
import type { ContactRepository, IIntegrationRepository, IProjectRepository } from "../../ports";
import type { IntegrationJobData } from "../../queue/types";
import type { AudienceService } from "../audienceService";
import type { SegmentService } from "../segmentService";
import type { EventRegistryService } from "../eventRegistryService";
import { INTEGRATION_ADAPTERS } from "./adapters";
import { contactForCustomer } from "./customerContact";
import { IntegrationApiError, UnusableWebhookError, type IntegrationAdapter } from "./types";

/** How many of the latest webhooks the Integrations page shows. */
export const RECENT_WEBHOOKS = 20;

/** An import still running after this is taken for one whose worker stopped, and may be started again. */
export const IMPORT_STALE_MS = 60 * 60 * 1000;

/** How often an import writes how far it got. */
export const IMPORT_PROGRESS_EVERY = 100;

export interface IntegrationRepositories {
  projects: Pick<IProjectRepository, "findById">;
  integrations: IIntegrationRepository;
  contacts: Pick<ContactRepository, "findByEmailAnyCase" | "update" | "mergeAttributes">;
}

export interface IntegrationServiceDeps {
  registry: Pick<EventRegistryService, "describeIntegrationEvents">;
  audience: Pick<AudienceService, "addContactQuietly">;
  /** Where imports are queued for the worker. Without it nothing can be imported. */
  queue?: Pick<Queue<IntegrationJobData>, "add">;
  segments?: Pick<SegmentService, "refreshContact">;
}

/**
 * Connects a workspace to the services its billing events come from, and
 * imports their customers once. Their secrets never leave here: callers get
 * `PublicIntegration`.
 */
export class IntegrationService {
  private readonly access: AccessGuard;
  private readonly adapters: ReadonlyMap<string, IntegrationAdapter>;

  constructor(
    private readonly repos: IntegrationRepositories,
    private readonly deps: IntegrationServiceDeps,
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
   * The first connection imports the service's customers.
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

    await this.describeEvents(projectId, adapter);
    await this.audit(caller, created ? "connected" : "reconnected", saved);
    if (adapter.customers && !saved.customerImport) {
      try {
        saved = await this.queueImport(saved);
      } catch (error) {
        // Connected all the same; the page offers the import.
        logError(this.logger, "Could not start an integration's import", error, { integrationId: saved.id });
      }
    }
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

  /** Imports the service's customers as contacts again, in the worker. Sends nothing and starts no automation. */
  async startImport(caller: Caller, projectId: number, provider: string): Promise<PublicIntegration> {
    await this.access.requireProject(caller, projectId, "write");
    const { integration, adapter } = await this.require(projectId, provider);
    if (!adapter.customers) throw new ValidationError("There is nothing to import from this service.");
    if (integration.configUnreadable || integration.status === "pending") {
      throw new ValidationError("Connect the service again first: its key cannot be used.");
    }
    const last = integration.customerImport;
    if (last?.status === "running" && Date.now() - last.startedAt.getTime() < IMPORT_STALE_MS) {
      throw new ValidationError("An import is running already.");
    }
    const saved = await this.queueImport(integration);
    await this.audit(caller, "import_started", saved);
    return toPublic(saved, adapter);
  }

  /** The worker's side of an import. Writes how it went on the integration; never throws. */
  async runImport({ integrationId, startedAt }: IntegrationJobData): Promise<void> {
    const integration = await this.repos.integrations.findById(integrationId);
    const adapter = integration && this.adapters.get(integration.provider);
    const state = integration?.customerImport;
    // Disconnected, or started again since.
    if (!integration || !adapter?.customers || state?.status !== "running" || state.startedAt.toISOString() !== startedAt) return;

    let contacts = 0;
    let skipped = 0;
    /** Writes the state unless the import is no longer this one; false then. */
    const write = async (patch: Partial<IntegrationImport> = {}): Promise<boolean> => {
      const now = await this.repos.integrations.findById(integrationId);
      if (now?.customerImport?.startedAt.toISOString() !== startedAt) return false;
      await this.repos.integrations.update(integrationId, { customerImport: { ...state, contacts, skipped, ...patch } });
      return true;
    };

    try {
      for await (const { customer, attributes, subscriptions = [] } of adapter.customers(integration.config)) {
        try {
          const contact = await contactForCustomer(this.repos.contacts, this.deps.audience, integration.projectId, customer);
          await this.repos.contacts.mergeAttributes(contact.id, { ...attributes });
          await this.putIntoSegments(contact);
          await this.rememberNew(integrationId, subscriptions);
          contacts++;
        } catch (error) {
          if (!(error instanceof UnusableWebhookError)) throw error;
          skipped++;
        }
        if ((contacts + skipped) % IMPORT_PROGRESS_EVERY === 0 && !(await write())) return;
      }
      await write({ status: "done", finishedAt: new Date() });
    } catch (error) {
      const known = error instanceof IntegrationApiError || error instanceof QuotaExceededError;
      if (!known) logError(this.logger, "Integration import failed", error, { integrationId });
      const message = known ? (error as Error).message : "Senlo could not finish the import. Start it again.";
      try {
        await write({ status: "failed", finishedAt: new Date(), error: message });
      } catch (writeError) {
        logError(this.logger, "Could not note a failed integration import", writeError, { integrationId });
      }
    }
  }

  /** At once and silently: a customer of years must not count as having just become one. */
  private async putIntoSegments({ id, projectId }: Contact): Promise<void> {
    try {
      await this.deps.segments?.refreshContact(projectId, id, { silent: true });
    } catch (error) {
      logError(this.logger, "Could not check an imported contact's segments", error, { projectId, contactId: id });
    }
  }

  /** One that is known stays as it is: a change since then is for its own webhook to tell. */
  private async rememberNew(integrationId: number, subscriptions: readonly IntegrationSubscription[]): Promise<void> {
    for (const subscription of subscriptions) {
      if (await this.repos.integrations.findSubscription(integrationId, subscription.externalId)) continue;
      await this.repos.integrations.saveSubscription(integrationId, subscription);
    }
  }

  private async queueImport(integration: Integration): Promise<Integration> {
    const queue = this.deps.queue;
    if (!queue) throw new ValidationError("This server has no worker queue for imports.");
    const startedAt = new Date();
    const state: IntegrationImport = { status: "running", startedAt, finishedAt: null, contacts: 0, skipped: 0, error: null };
    const saved = await this.repos.integrations.update(integration.id, { customerImport: state });
    if (!saved) throw new NotFoundError("Integration");
    try {
      await queue.add(
        "import-customers",
        { integrationId: integration.id, startedAt: startedAt.toISOString() },
        { jobId: `import-${integration.id}-${startedAt.getTime()}` },
      );
    } catch (error) {
      await this.repos.integrations.update(integration.id, {
        customerImport: { ...state, status: "failed", finishedAt: new Date(), error: "The import could not be started. Try again." },
      });
      throw error;
    }
    return saved;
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
  private async describeEvents(projectId: number, { events }: IntegrationAdapter): Promise<void> {
    try {
      await this.deps.registry.describeIntegrationEvents(projectId, events);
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
  const { id, provider, configUnreadable, status, lastEventAt, lastError, customerImport, createdAt } = integration;
  return {
    id,
    provider,
    ...(configUnreadable ? { configUnreadable } : {}),
    status,
    lastEventAt,
    lastError,
    customerImport,
    createdAt,
    ...adapter.describe(integration.config),
  };
}
