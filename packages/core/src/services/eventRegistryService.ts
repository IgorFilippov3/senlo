// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { parseApiInput } from "../api-issues";
import { ApiCreateEventSchema, type ApiValidationResult } from "../api-v1/schemas";
import { AccessGuard } from "../access";
import { auditActor, type Caller } from "../caller";
import { BILLING_EVENT_INFO, type BillingEventType } from "../billing-events";
import type { EventDefinition, EventField } from "../domain";
import { AppError, FormValidationError, NotFoundError } from "../errors";
import {
  CreateEventDefinitionSchema,
  MAX_EVENT_FIELDS,
  MAX_FIELD_NAME_LENGTH,
  UpdateEventDefinitionSchema,
} from "../event-definition-schema";
import {
  eventUses,
  fieldOfName,
  fieldsOfPayloads,
  registryEvents,
  type EventFieldSuggestions,
  type EventRegistryList,
  type RegistryEvent,
} from "../event-registry";
import { ServiceHooks } from "../hooks";
import type {
  IContactEventRepository,
  IEventDefinitionRepository,
  IProjectRepository,
  IWorkflowRepository,
} from "../ports";
import { parseInput } from "../validation";
import { FIELD_SUGGESTION_SAMPLE, type WorkflowService } from "./workflowService";
import { SYSTEM_EVENT_TYPES } from "../workflow-events";
import { requireBelowCap } from "../project-caps";

/** How many event names are read from the log, the latest first. More means names made up per request. */
export const REGISTRY_LOG_LIMIT = 200;

/** How many events nobody described the API lists, the latest first. */
export const API_DISCOVERED_LIMIT = 50;

export interface EventRegistryRepositories {
  projects: Pick<IProjectRepository, "findById">;
  eventDefinitions: IEventDefinitionRepository;
  contactEvents: Pick<IContactEventRepository, "eventActivity" | "payloadFieldTypes">;
  workflows: Pick<IWorkflowRepository, "findStepsByProject">;
}

/**
 * The project's events in one place: what each means, when it came, which
 * automations use it. Describing an event changes nothing about how it is
 * accepted: `EventIngestionService` takes any valid name.
 */
export class EventRegistryService {
  private readonly access: AccessGuard;

  constructor(
    private readonly repos: EventRegistryRepositories,
    private readonly automations: Pick<WorkflowService, "eventFieldsRead">,
    access?: AccessGuard,
    private readonly hooks: ServiceHooks = ServiceHooks.none,
  ) {
    this.access = access ?? new AccessGuard(repos.projects);
  }

  async list(caller: Caller, projectId: number, now: Date = new Date()): Promise<EventRegistryList> {
    await this.access.requireProject(caller, projectId, "read");
    const [definitions, latest, workflows, retentionDays] = await Promise.all([
      this.repos.eventDefinitions.findByProject(projectId),
      this.repos.contactEvents.eventActivity(projectId, { limit: REGISTRY_LOG_LIMIT, now }),
      this.repos.workflows.findStepsByProject(projectId),
      this.hooks.logRetentionDays(projectId),
    ]);
    const uses = eventUses(workflows);
    // The log has more names than were read: the events known from elsewhere are asked for by name.
    const read = new Set(latest.map((a) => a.name));
    const missing =
      latest.length < REGISTRY_LOG_LIMIT
        ? []
        : [...new Set([...SYSTEM_EVENT_TYPES, ...definitions.map((d) => d.name), ...uses.keys()])].filter((name) => !read.has(name));
    const rest = missing.length
      ? await this.repos.contactEvents.eventActivity(projectId, { names: missing, limit: missing.length, now })
      : [];
    return {
      events: registryEvents({ definitions, activity: [...latest, ...rest], uses, retentionDays }),
      retentionDays,
    };
  }

  /**
   * The same list for an agent choosing names and fields (API v1): an event
   * with no described fields gets those its recent events carried, and of the
   * events nobody described only the latest are listed.
   */
  async listForApi(caller: Caller, projectId: number): Promise<RegistryEvent[]> {
    const { events } = await this.list(caller, projectId);
    let discovered = 0;
    const listed = events.filter((e) => e.kind !== "discovered" || ++discovered <= API_DISCOVERED_LIMIT);
    return Promise.all(
      listed.map(async (event) => {
        if (event.fields.length > 0 || !event.lastSeenAt) return event;
        const types = await this.repos.contactEvents.payloadFieldTypes(projectId, event.name, FIELD_SUGGESTION_SAMPLE);
        return { ...event, fields: fieldsOfPayloads(types) };
      }),
    );
  }

  /** Describes an event through the API: always one the user's server sends. */
  async createFromApi(
    caller: Caller,
    projectId: number,
    rawInput: unknown,
    { dryRun = false }: { dryRun?: boolean } = {},
  ): Promise<RegistryEvent | ApiValidationResult> {
    await this.access.requireProject(caller, projectId, "write");
    const input = parseApiInput(ApiCreateEventSchema, rawInput);
    const existing = await this.repos.eventDefinitions.findByProject(projectId);
    if (existing.some((d) => d.name === input.name)) {
      throw new AppError(
        "DUPLICATE_ENTRY",
        `The event "${input.name}" is already described in this workspace.`,
        { name: input.name },
        undefined,
        "Use it as it is: list the events to read its description and fields. The user changes them on the Events page in Senlo.",
      );
    }
    await requireBelowCap("events", async () => existing.length);
    if (dryRun) return { valid: true, warnings: [] };
    await this.create(caller, projectId, input);
    return (await this.listForApi(caller, projectId)).find((e) => e.name === input.name)!;
  }

  /**
   * Fields to fill the form with when an event is described: those its
   * recent events carried, or, when none did, those the automations read
   * from it. Only ones the form would accept.
   */
  async suggestFields(caller: Caller, projectId: number, name: string): Promise<EventFieldSuggestions> {
    await this.access.requireProject(caller, projectId, "read");
    if (typeof name !== "string") return { fields: [], from: null };
    const usable = (fields: EventField[]) =>
      fields
        .filter((f) => f.name !== "" && f.name === f.name.trim() && f.name.length <= MAX_FIELD_NAME_LENGTH)
        .slice(0, MAX_EVENT_FIELDS);

    const seen = usable(
      fieldsOfPayloads(await this.repos.contactEvents.payloadFieldTypes(projectId, name, FIELD_SUGGESTION_SAMPLE)),
    );
    if (seen.length > 0) return { fields: seen, from: "events" };
    const read = usable((await this.automations.eventFieldsRead(caller, projectId, name)).map(fieldOfName));
    return { fields: read, from: read.length > 0 ? "automations" : null };
  }

  /** Describes an event, one that already came or one the app will send later. */
  async create(caller: Caller, projectId: number, rawInput: unknown, now: Date = new Date()): Promise<EventDefinition> {
    await this.access.requireProject(caller, projectId, "write");
    const input = parseInput(CreateEventDefinitionSchema, rawInput);
    // Taken over from the log, which forgets it after the retention.
    const [seen] = await this.repos.contactEvents.eventActivity(projectId, { names: [input.name], limit: 1, now });
    const definition = await this.repos.eventDefinitions.create({
      projectId,
      ...input,
      lastSeenAt: seen?.lastSeenAt ?? null,
    });
    if (!definition) throw FormValidationError.field("name", `The event "${input.name}" is already described`);
    await this.audit(caller, "created", definition);
    return definition;
  }

  /**
   * Puts events of a connected service into the registry, described, as they
   * come from it. One that somebody described before, as sent by their own
   * server, is marked as the service's and keeps what they wrote. No caller:
   * the service's webhook stands behind it, not a person.
   */
  async describeIntegrationEvents(
    projectId: number,
    names: readonly BillingEventType[],
    now: Date = new Date(),
  ): Promise<void> {
    for (const name of names) {
      const { description, fields } = BILLING_EVENT_INFO[name];
      const existing = await this.repos.eventDefinitions.findByName(projectId, name);
      if (existing?.source === "integration") continue;
      if (existing) {
        await this.repos.eventDefinitions.update(projectId, name, {
          source: "integration",
          description: existing.description ?? description,
          fields: existing.fields.length > 0 ? existing.fields : fields,
        });
        continue;
      }
      const [seen] = await this.repos.contactEvents.eventActivity(projectId, { names: [name], limit: 1, now });
      await this.repos.eventDefinitions.create({
        projectId,
        name,
        source: "integration",
        description,
        fields,
        lastSeenAt: seen?.lastSeenAt ?? null,
      });
    }
  }

  async update(caller: Caller, projectId: number, name: string, rawInput: unknown): Promise<EventDefinition> {
    await this.access.requireProject(caller, projectId, "write");
    const input = parseInput(UpdateEventDefinitionSchema, rawInput);
    const existing = await this.require(projectId, name);
    if (existing.source === "integration" && input.source) {
      throw FormValidationError.field("source", "This event comes from a connected service");
    }
    const definition = await this.repos.eventDefinitions.update(projectId, name, input);
    if (!definition) throw new NotFoundError("Event");
    await this.audit(caller, "updated", definition);
    return definition;
  }

  /** Removes the description. The event is still accepted, its log stays, and automations go on using it. */
  async delete(caller: Caller, projectId: number, name: string): Promise<void> {
    await this.access.requireProject(caller, projectId, "write");
    const definition = await this.require(projectId, name);
    await this.repos.eventDefinitions.delete(projectId, name);
    await this.audit(caller, "deleted", definition);
  }

  private async require(projectId: number, name: string): Promise<EventDefinition> {
    const definition = typeof name === "string" ? await this.repos.eventDefinitions.findByName(projectId, name) : null;
    if (!definition) throw new NotFoundError("Event");
    return definition;
  }

  private audit(caller: Caller, verb: string, { id, projectId, name, source }: EventDefinition) {
    return this.hooks.audit({
      actor: auditActor(caller),
      action: `event.${verb}`,
      target: { type: "event", id, projectId },
      details: { name, source },
    });
  }
}
