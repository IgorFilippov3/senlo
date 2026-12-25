// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * What the user's app has to send for an automation to run, and the code
 * that sends it: the Connect tab of an automation. Pure; `WorkflowService`
 * reads the event log.
 */

import type { EventFieldType, IntegrationProvider, WorkflowGraphSnapshot, WorkflowSettings } from "./domain";
import { isReservedEvent, isSystemEvent } from "./workflow-events";
import { automationEventNames } from "./workflow-warnings";

/** What an automation does with an event. `stopped`: it starts when the event stops coming; `history`: a rule asks whether the contact did it before. */
export type AutomationEventRole = "trigger" | "stopped" | "wait" | "goal" | "history";

export interface AutomationEventUse {
  name: string;
  /** One of Senlo's own events (`contact_added`, ...). */
  system: boolean;
  roles: AutomationEventRole[];
  /** The one service whose event starts the automation: the user's app cannot send it instead. */
  provider?: IntegrationProvider;
}

/** An event of the automation with what the workspace's log (within its retention) knows about it. */
export interface AutomationEventInfo extends AutomationEventUse {
  /** Payload fields to show in the example: those the automation reads, else those its recent events carried. */
  fields: string[];
  lastSeenAt: Date | null;
}

const nameOf = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

/** Every event the automation listens for (not those Senlo pulls it with), the one that starts it first, then waits, the goal and history rules. */
export function automationEvents(graph: WorkflowGraphSnapshot, settings: WorkflowSettings): AutomationEventUse[] {
  const uses = new Map<string, Set<AutomationEventRole>>();
  const add = (name: string | null, role: AutomationEventRole) => {
    if (name && !isReservedEvent(name)) uses.set(name, (uses.get(name) ?? new Set()).add(role));
  };
  const start = graph.nodes.find((n) => n.type === "trigger")?.data;
  add(nameOf(start?.event), "trigger");
  if (start?.event === "event_stopped") add(nameOf(start.stoppedEvent), "stopped");
  for (const n of graph.nodes) if (n.type === "wait_event") add(nameOf(n.data?.event), "wait");
  add(nameOf(settings.goal?.event), "goal");
  for (const name of automationEventNames(graph, settings)) if (!uses.has(name)) add(name, "history");
  const provider = nameOf(start?.provider) as IntegrationProvider | null;
  return [...uses].map(([name, roles]) => ({
    name,
    system: isSystemEvent(name),
    roles: [...roles],
    ...(provider && roles.has("trigger") ? { provider } : {}),
  }));
}

/** What an example event is written from. `types`: the fields' described types; one without a type is guessed from its name. */
export interface EventExample {
  name: string;
  fields: readonly string[];
  types?: Readonly<Record<string, EventFieldType>>;
}

/** A value that looks like the field, so the example reads as a real event. */
function sampleValue(field: string, type?: EventFieldType): unknown {
  if (field === "tags") return ["vip"];
  if (type === "number") return 10;
  if (type === "boolean") return true;
  if (type === "date") return "2027-01-15T09:00:00Z";
  if (type === "array") return [`<${field}>`];
  if (type === "object") return {};
  if (type === "string") return /(url|link)$/i.test(field) ? "https://example.com" : `<${field}>`;
  if (/(_at|At|date|Date)$/.test(field)) return "2027-01-15T09:00:00Z";
  if (/(url|link)$/i.test(field)) return "https://example.com";
  if (/(amount|total|price|count|quantity|days)$/i.test(field)) return 10;
  return `<${field}>`;
}

/** The request body of an example event. */
export function eventExampleBody(event: EventExample): Record<string, unknown> {
  const fields = event.name === "tag_added" && !event.fields.includes("tags") ? ["tags", ...event.fields] : event.fields;
  return {
    event: event.name,
    email: "user@example.com",
    ...(fields.length ? { payload: Object.fromEntries(fields.map((f) => [f, sampleValue(f, event.types && Object.hasOwn(event.types, f) ? event.types[f] : undefined)])) } : {}),
  };
}

export type EventSnippetLanguage = "curl" | "node";

/** Code that sends the event to `endpoint` (`<app URL>/api/events`), the key read from `SENLO_API_KEY`. */
export function eventSnippet(
  language: EventSnippetLanguage,
  endpoint: string,
  event: EventExample,
): string {
  const body = JSON.stringify(eventExampleBody(event), null, 2);
  if (language === "curl") {
    return [
      `curl -X POST ${endpoint} \\`,
      `  -H "Authorization: Bearer $SENLO_API_KEY" \\`,
      `  -H "Content-Type: application/json" \\`,
      // A quote inside single quotes ends them in a shell.
      `  -d '${body.replace(/'/g, `'\\''`)}'`,
    ].join("\n");
  }
  return [
    `await fetch(${JSON.stringify(endpoint)}, {`,
    `  method: "POST",`,
    `  headers: {`,
    "    Authorization: `Bearer ${process.env.SENLO_API_KEY}`,",
    `    "Content-Type": "application/json",`,
    `  },`,
    `  body: JSON.stringify(${body.replace(/\n/g, "\n  ")}),`,
    `});`,
  ].join("\n");
}

const ROLE_IN_PROMPT: Record<AutomationEventRole, string> = {
  trigger: "starts the automation",
  stopped: "the automation starts when a person has not done it for a while, so send it every time",
  wait: "the automation waits for it",
  goal: "the goal: ends the automation for this person",
  history: "a step checks whether it happened",
};

/** A task for a coding agent: send every event of the automation from the user's app. */
export function connectPrompt(
  automationName: string,
  endpoint: string,
  events: readonly Pick<AutomationEventInfo, "name" | "fields" | "roles">[],
): string {
  const lines = events.map((e) => {
    const roles = e.roles.map((r) => ROLE_IN_PROMPT[r]).join("; ");
    const own = e.name === "contact_added" ? " Senlo also fires it by itself when a contact is created." : "";
    return `- ${e.name}: ${roles}.${e.fields.length ? ` Payload: ${e.fields.join(", ")}.` : ""}${own}`;
  });
  return [
    `Connect my app to the Senlo automation "${automationName}".`,
    "",
    `Send these events with POST ${endpoint}:`,
    ...lines,
    "",
    "Request: header Authorization: Bearer <key>, with the key in the SENLO_API_KEY environment variable, and a JSON body",
    '{ "event": "<name>", "email": "<the user\'s email>", "payload": { ... } }.',
    "",
    "Find where each of these happens in my code and send the event there, after the change is saved.",
    "Send from the server only, never from the browser. A failed call must not break the user's request: log it and go on.",
    "If you cannot tell where an event belongs, or where a payload field comes from, ask me.",
  ].join("\n");
}
