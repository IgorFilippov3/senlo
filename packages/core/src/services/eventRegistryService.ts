// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import { AccessGuard } from "../access";
import { auditActor, type Caller } from "../caller";
import { EVENT_FIELD_TYPES, type EventDefinition, type EventField } from "../domain";
import { FormValidationError, NotFoundError } from "../errors";
import {
  eventUses,
  fieldOfName,
  fieldsOfPayloads,
  registryEvents,
  type EventFieldSuggestions,
  type EventRegistryList,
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
import { EVENT_NAME_PATTERN, SYSTEM_EVENT_TYPES, isSystemEvent } from "../workflow-events";

/** How many event names are read from the log, the latest first. More means names made up per request. */
export const REGISTRY_LOG_LIMIT = 200;

export const MAX_EVENT_FIELDS = 50;
const MAX_FIELD_NAME_LENGTH = 100;

const FieldSchema = z.object({
  name: z.string().trim().min(1, "Every field needs a name").max(MAX_FIELD_NAME_LENGTH, `Field name: ${MAX_FIELD_NAME_LENGTH} characters at most`),
  type: z.enum(EVENT_FIELD_TYPES).default("string"),
  description: z
    .string()
    .trim()
    .max(300, "Field description: 300 characters at most")
    .optional()
    .transform((v) => v || undefined),
});

const about = {
  source: z.enum(["server", "browser"]),
  description: z
    .string()
    .trim()
    .max(500, "Description: 500 characters at most")
    .nullable()
    .transform((v) => v || null),
  fields: z
    .array(FieldSchema)
    .max(MAX_EVENT_FIELDS, `${MAX_EVENT_FIELDS} fields at most`)
    .superRefine((fields, ctx) => {
      const seen = new Set<string>();
      for (const { name } of fields) {
        if (seen.has(name)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `The field "${name}" is listed twice` });
        seen.add(name);
      }
    }),
};

export const CreateEventDefinitionSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(
      EVENT_NAME_PATTERN,
      "Event name: lowercase letters, digits and _ . : -, starting with a letter or digit, 64 characters at most",
    )
    .refine((name) => !isSystemEvent(name), "This is one of Senlo's own events, it is already in the list"),
  source: about.source.default("server"),
  description: about.description.optional(),
  fields: about.fields.optional(),
});

/** Strict, so an attempt to rename is refused and not silently dropped. */
export const UpdateEventDefinitionSchema = z
  .object({ source: about.source, description: about.description, fields: about.fields })
  .partial()
  .strict();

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
