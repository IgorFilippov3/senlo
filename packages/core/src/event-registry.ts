// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The project's events as one list: the ones it described, the ones that came
 * without a description, and Senlo's own. Pure, shared with the browser;
 * `EventRegistryService` reads the database.
 */

import type { EventDefinition, EventField, EventSource, WorkflowStatus } from "./domain";
import type { EventActivity, PayloadFieldType, WorkflowSteps } from "./ports";
import { automationEvents, type AutomationEventRole } from "./workflow-connect";
import { SYSTEM_EVENT_TYPES, isReservedEvent, isSystemEvent, type SystemEventType } from "./workflow-events";

/** What the add and edit form sends. An event of a connected service is added by the integration, not by hand. */
export interface EventDefinitionValues {
  name: string;
  source: Exclude<EventSource, "integration">;
  description?: string | null;
  fields?: EventField[];
}

/** An automation that uses the event, in its draft or in the version its runs follow. */
export interface EventUse {
  workflowId: number;
  name: string;
  status: WorkflowStatus;
  roles: AutomationEventRole[];
}

/**
 * `described`: in the registry; `discovered`: it came, nobody described it;
 * `expected`: an automation uses it, but it is not described and the log has
 * none; `system`: one of Senlo's own.
 */
export type RegistryEventKind = "described" | "discovered" | "expected" | "system";

export interface RegistryEvent {
  name: string;
  kind: RegistryEventKind;
  /** Null for Senlo's own events. One nobody described is `server`: nothing else is accepted without a description. */
  source: EventSource | null;
  description: string | null;
  fields: EventField[];
  /** Null: never came, or came before the event log begins and is not described. */
  lastSeenAt: Date | null;
  /** Null when the log is kept for fewer days than that, so the count would be wrong. */
  last7Days: number | null;
  last30Days: number | null;
  usedBy: EventUse[];
}

export interface EventRegistryList {
  events: RegistryEvent[];
  /** Days the event log is kept; null: forever. */
  retentionDays: number | null;
}

/** Fields to start an event's description from. */
export interface EventFieldSuggestions {
  fields: EventField[];
  /** `events`: seen in recent events; `automations`: what the automations read, as none carried any; null: nothing to suggest. */
  from: "events" | "automations" | null;
}

/** A field per key. Values of several types, or only nulls, are text: what can be said about them for sure. */
export function fieldsOfPayloads(types: readonly PayloadFieldType[]): EventField[] {
  const byKey = new Map<string, Set<EventField["type"]>>();
  for (const { key, type } of types) {
    const known = byKey.get(key) ?? new Set();
    if (type !== "null") known.add(type);
    byKey.set(key, known);
  }
  return [...byKey].map(([name, known]) => ({ name, type: known.size === 1 ? [...known][0]! : "string" }));
}

/** A field nobody has sent yet, its type guessed from the name only where the name leaves little doubt. */
export function fieldOfName(name: string): EventField {
  if (name === "tags") return { name, type: "array" };
  return { name, type: /(_at|At|_date|Date)$/.test(name) || name === "date" ? "date" : "string" };
}

/** Senlo's own events, which are not in the registry's table. */
export const SYSTEM_EVENT_INFO: Record<SystemEventType, { description: string; fields: EventField[] }> = {
  contact_added: {
    description: "A contact was created: in the app, through the API, or by the first event of a new person.",
    fields: [],
  },
  contact_updated: { description: "Your app sent new attributes of an existing contact.", fields: [] },
  tag_added: {
    description: "Your app added tags to an existing contact.",
    fields: [{ name: "tags", type: "array", description: "The tags added" }],
  },
};

/** Which automations use each event, by event name. */
export function eventUses(workflows: readonly WorkflowSteps[]): Map<string, EventUse[]> {
  const uses = new Map<string, EventUse[]>();
  for (const { id, name, status, draft, live } of workflows) {
    const roles = new Map<string, Set<AutomationEventRole>>();
    for (const graph of live ? [live, draft] : [draft]) {
      for (const event of automationEvents({ nodes: graph.nodes, edges: [] }, graph.settings)) {
        const known = roles.get(event.name) ?? new Set();
        event.roles.forEach((role) => known.add(role));
        roles.set(event.name, known);
      }
    }
    for (const [event, set] of roles) {
      uses.set(event, [...(uses.get(event) ?? []), { workflowId: id, name, status, roles: [...set] }]);
    }
  }
  return uses;
}

const later = (a: Date | null, b: Date | null): Date | null => (!a || (b && b > a) ? b : a);

/** Custom events first, the latest to come on top and those that never came after them; Senlo's own last. */
export function registryEvents(input: {
  definitions: readonly EventDefinition[];
  activity: readonly EventActivity[];
  uses: ReadonlyMap<string, EventUse[]>;
  retentionDays: number | null;
}): RegistryEvent[] {
  const { definitions, activity, uses, retentionDays } = input;
  const activityOf = new Map(activity.map((a) => [a.name, a]));
  const countable = (days: number) => retentionDays === null || retentionDays >= days;

  const event = (
    name: string,
    kind: RegistryEventKind,
    about: Pick<RegistryEvent, "source" | "description" | "fields">,
    storedLastSeen: Date | null = null,
  ): RegistryEvent => {
    const seen = activityOf.get(name);
    return {
      name,
      kind,
      source: about.source,
      description: about.description,
      fields: about.fields,
      lastSeenAt: later(storedLastSeen, seen?.lastSeenAt ?? null),
      last7Days: countable(7) ? (seen?.last7Days ?? 0) : null,
      last30Days: countable(30) ? (seen?.last30Days ?? 0) : null,
      usedBy: uses.get(name) ?? [],
    };
  };

  const described = new Set(definitions.map((d) => d.name));
  const undescribed = (): Pick<RegistryEvent, "source" | "description" | "fields"> => ({
    source: "server",
    description: null,
    fields: [],
  });
  const custom = [
    ...definitions.map((d) => event(d.name, "described", d, d.lastSeenAt)),
    ...activity
      .filter((a) => !described.has(a.name) && !isSystemEvent(a.name) && !isReservedEvent(a.name))
      .map((a) => event(a.name, "discovered", undescribed())),
    ...[...uses.keys()]
      .filter((name) => !described.has(name) && !activityOf.has(name) && !isSystemEvent(name))
      .map((name) => event(name, "expected", undescribed())),
  ].sort(
    (a, b) => (b.lastSeenAt?.getTime() ?? -1) - (a.lastSeenAt?.getTime() ?? -1) || a.name.localeCompare(b.name),
  );
  return [...custom, ...SYSTEM_EVENT_TYPES.map((name) => event(name, "system", { source: null, ...SYSTEM_EVENT_INFO[name] }))];
}
