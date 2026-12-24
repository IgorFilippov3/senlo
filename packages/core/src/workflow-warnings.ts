// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * What an automation probably gets wrong, though it saves and can go live:
 * warnings for an agent (API v1 `warnings` on create and replace), never
 * errors. Pure; `WorkflowService` reads the event log and the email steps'
 * templates and passes them in.
 *
 * - An event (trigger, wait, goal, history rule) the workspace never got,
 *   or one it described but has not got yet.
 * - A field of an event (`{{event.reason}}`, a rule on `event` `reason`,
 *   a delay until a date in the event) that recent events of that name
 *   never carried, or, before the first one, that its description lacks.
 * - A wait or history check on the goal's own event: the goal already ends
 *   the run at any step.
 * - What `templateDesignWarnings` finds in the templates the emails send.
 * - An SMS step in a workspace with no SMS provider, or where no contact
 *   has a phone number; an SMS text that is sent as several messages.
 *
 * Names and fields are compared with the event log, which keeps only the
 * workspace's log retention, so "never" means "not in that window".
 */

import type { WorkflowGraphSnapshot, WorkflowSettings } from "./domain";
import { isConditionGroup, type ConditionGroup, type ConditionRule } from "./workflow-conditions";
import { isReservedEvent, isSystemEvent } from "./workflow-events";
import { templateDesignWarnings } from "./template-warnings";
import { smsSize } from "./workflow-sms";

type Node = WorkflowGraphSnapshot["nodes"][number];

/** An email step's trigger and the designs of its templates (default and locale variants). */
export interface AutomationEmail {
  triggerId: number;
  triggerName: string;
  /** `html` is the code of an HTML template (no design, IHO-7): its tags are read from there. */
  templates: Array<{ id: number; design: unknown; html?: string | null }>;
}

export interface AutomationWarningInput {
  graph: WorkflowGraphSnapshot;
  settings: WorkflowSettings;
  /**
   * Custom events the workspace's log has, each with the top-level fields
   * its recent events carried. A custom name missing here never came.
   */
  seenEvents: ReadonlyMap<string, readonly string[]>;
  /** Events the workspace described: their fields, and when the last one came, however long ago. */
  describedEvents?: ReadonlyMap<string, { fields: readonly string[]; lastSeenAt: Date | null }>;
  /** Email steps by node id. */
  emails: ReadonlyMap<string, AutomationEmail>;
  /**
   * What the workspace has for SMS steps; absent when the caller did not
   * look (then only the texts themselves are checked).
   */
  sms?: {
    /** The workspace has an SMS provider chosen. */
    hasProvider: boolean;
    /** At least one contact of the workspace has a phone number. */
    contactsHavePhones: boolean;
  };
  /** The id a warning names a step by: the one the caller sent. Default: the node's id. */
  label?: (nodeId: string) => string;
}

/** Where an event or a field is used, for the warning's text. */
interface FieldUse {
  event: string;
  field: string;
  where: string;
}

const TAG = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** The top-level field of a payload path: `order.total` and `items[0]` read `order` and `items`. */
function topField(path: string): string {
  return path.trim().split(".")[0]!.replace(/\[.*$/, "").trim();
}

function walkRules(group: unknown, visit: (rule: ConditionRule) => void): void {
  const g = group as ConditionGroup | null | undefined;
  if (!g || !Array.isArray(g.rules)) return;
  for (const rule of g.rules) {
    if (isConditionGroup(rule)) walkRules(rule, visit);
    else if (rule && typeof rule === "object") visit(rule);
  }
}

function stringOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function list(values: Iterable<string>): string {
  const all = [...values];
  if (all.length <= 1) return all.join("");
  return `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
}

/** Custom event names the automation relies on: trigger, waits, goal and history rules. */
export function automationEventNames(graph: WorkflowGraphSnapshot, settings: WorkflowSettings): string[] {
  const names = new Set<string>();
  collect(graph, settings, (id) => id, {
    event: (name) => names.add(name),
    field: () => {},
  });
  return [...names].filter((n) => !isSystemEvent(n) && !isReservedEvent(n)).sort();
}

/** The top-level payload fields the automation reads from each event (rules, delays, texts and the emails it sends), sorted. */
export function automationEventFields(
  graph: WorkflowGraphSnapshot,
  settings: WorkflowSettings,
  emails?: ReadonlyMap<string, AutomationEmail>,
): Map<string, string[]> {
  const fields = new Map<string, Set<string>>();
  collect(
    graph,
    settings,
    (id) => id,
    {
      event: () => {},
      field: ({ event, field }) => fields.set(event, (fields.get(event) ?? new Set()).add(field)),
    },
    emails,
  );
  return new Map([...fields].map(([event, names]) => [event, [...names].sort()]));
}

interface Collector {
  event: (name: string, where: string) => void;
  field: (use: FieldUse) => void;
}

/** Walks every place an automation names an event or reads one of its fields. */
function collect(
  graph: WorkflowGraphSnapshot,
  settings: WorkflowSettings,
  label: (nodeId: string) => string,
  out: Collector,
  emails?: ReadonlyMap<string, AutomationEmail>,
): void {
  const nodes = graph.nodes as Node[];
  const triggerNode = nodes.find((n) => n.type === "trigger");
  const triggerEvent = stringOf(triggerNode?.data?.event);
  const waits = new Map<string, string>();
  for (const n of nodes) {
    const event = n.type === "wait_event" ? stringOf(n.data?.event) : null;
    if (event) waits.set(n.id, event);
  }

  const step = (n: Node) => `step "${label(n.id)}"`;
  const triggerField = (path: unknown, where: string) => {
    if (triggerEvent && typeof path === "string" && topField(path)) out.field({ event: triggerEvent, field: topField(path), where });
  };
  const waitField = (nodeId: unknown, path: unknown, where: string) => {
    const event = typeof nodeId === "string" ? waits.get(nodeId) : undefined;
    if (event && typeof path === "string" && topField(path)) out.field({ event, field: topField(path), where });
  };
  /** Rules: `event` reads `eventOfRules` (the trigger's, a wait's or the goal's), `step` a wait's output. */
  const rules = (group: unknown, where: string, eventOfRules: string | null) => {
    walkRules(group, (rule) => {
      if (rule.source === "event" && eventOfRules && topField(rule.path ?? "")) {
        out.field({ event: eventOfRules, field: topField(rule.path), where });
      } else if (rule.source === "step") {
        waitField(rule.nodeId, rule.path, where);
      } else if (rule.source === "history") {
        const name = stringOf(rule.event);
        if (name) out.event(name, where);
      }
    });
  };
  /** Merge tags in text: `{{event.x}}` and `{{steps.<wait>.x}}`. */
  const tags = (text: string, where: string) => {
    for (const match of text.matchAll(TAG)) {
      const path = match[1]!;
      const [root, ...rest] = path.split(".");
      if (root === "event" && rest.length) triggerField(rest.join("."), where);
      else if (root === "steps" && rest.length > 1) waitField(rest[0], rest.slice(1).join("."), where);
    }
  };

  for (const n of nodes) {
    const data = n.data ?? {};
    switch (n.type) {
      case "trigger":
        if (triggerEvent) out.event(triggerEvent, "the trigger");
        if (triggerEvent === "event_stopped" && stringOf(data.stoppedEvent)) out.event(stringOf(data.stoppedEvent)!, "the trigger");
        rules(data.filters, "the trigger's filters", triggerEvent);
        break;
      case "wait_event": {
        const event = waits.get(n.id) ?? null;
        if (event) out.event(event, step(n));
        rules(data.filters, `the filters of ${step(n)}`, event);
        break;
      }
      case "condition":
        if (data.mode !== "api") rules(data.conditions, step(n), triggerEvent);
        break;
      case "delay": {
        const until = data.until as { source?: unknown; path?: unknown } | undefined;
        if (data.mode === "until" && until?.source === "event") triggerField(until.path, step(n));
        break;
      }
      case "http_request":
      case "send_slack":
      case "send_discord":
      case "send_teams":
      case "send_telegram":
      case "send_sms":
      case "update_contact":
        tags(JSON.stringify(data), step(n));
        break;
      case "action": {
        const email = emails?.get(n.id);
        for (const template of email?.templates ?? []) {
          const where = `the email of ${step(n)} (template ${template.id})`;
          tags(JSON.stringify(template.design ?? {}), where);
          if (template.design == null && template.html) tags(template.html, where);
          // Display conditions name a variable path without braces.
          const rows = (template.design as { rows?: unknown[] } | null)?.rows ?? [];
          for (const row of Array.isArray(rows) ? rows : []) {
            const r = row as { condition?: { variable?: unknown }; columns?: Array<{ blocks?: Array<{ condition?: { variable?: unknown } }> }> };
            const variables = [r.condition?.variable];
            for (const column of r.columns ?? []) for (const block of column.blocks ?? []) variables.push(block.condition?.variable);
            for (const variable of variables) if (typeof variable === "string") tags(`{{${variable}}}`, where);
          }
        }
        break;
      }
    }
  }

  const goal = stringOf(settings.goal?.event);
  if (goal) out.event(goal, "the goal");
  rules(settings.goal?.filters, "the goal's filters", goal);
}

/** Every warning for the automation, in the order its parts are listed above. */
export function automationWarnings(input: AutomationWarningInput): string[] {
  const label = input.label ?? ((id: string) => id);
  const places = new Map<string, Set<string>>();
  const fields = new Map<string, Map<string, Set<string>>>();
  collect(
    input.graph,
    input.settings,
    label,
    {
      event: (name, where) => {
        if (!places.has(name)) places.set(name, new Set());
        places.get(name)!.add(where);
      },
      field: ({ event, field, where }) => {
        if (!fields.has(event)) fields.set(event, new Map());
        const byField = fields.get(event)!;
        if (!byField.has(field)) byField.set(field, new Set());
        byField.get(field)!.add(where);
      },
    },
    input.emails,
  );

  const warnings: string[] = [];

  for (const [name, where] of places) {
    if (isSystemEvent(name) || isReservedEvent(name) || input.seenEvents.has(name)) continue;
    const described = input.describedEvents?.get(name);
    if (described) {
      // One that came before the log begins is fine as it is.
      if (!described.lastSeenAt) {
        warnings.push(
          `The event "${name}" (${list(where)}) is described in this workspace, but none has come yet: the user's code must send it (get_send_snippet with event gives the code).`,
        );
      }
      continue;
    }
    const read = [...(fields.get(name)?.keys() ?? [])].sort();
    warnings.push(
      `The event "${name}" (${list(where)}) has never come to this workspace: the event log has none. Check the name with the user (list_events, GET /api/v1/events, shows the events it has); if the code does not send it yet, it must (get_send_snippet with event gives the code), and create_event, POST /api/v1/events, describes it.${
        read.length ? ` The fields read from it (${read.join(", ")}) cannot be checked until it comes.` : ""
      }`,
    );
  }

  for (const [event, byField] of fields) {
    if (isSystemEvent(event) || isReservedEvent(event)) continue;
    const carried = input.seenEvents.get(event);
    if (!carried) {
      // Never came, and not described: the warning above names its fields.
      const described = input.describedEvents?.get(event)?.fields ?? [];
      if (described.length === 0) continue;
      for (const [field, where] of byField) {
        if (described.includes(field)) continue;
        warnings.push(
          `"${field}" is read from the event "${event}" (${list(where)}), but the event's description does not have it (it lists: ${[...described].sort().join(", ")}). Check the field name with the user.`,
        );
      }
      continue;
    }
    const known = new Set(carried);
    for (const [field, where] of byField) {
      if (known.has(field)) continue;
      warnings.push(
        `"${field}" is read from the event "${event}" (${list(where)}), but its recent events never carried it (${
          carried.length ? `they carry: ${[...carried].sort().join(", ")}` : "they carry no fields"
        }). Check the field name with the user; if it is right, the code must send it in the event's payload.`,
      );
    }
  }

  const smsSteps = (input.graph.nodes as Node[]).filter((n) => n.type === "send_sms");
  if (smsSteps.length > 0 && input.sms) {
    if (!input.sms.hasProvider) {
      warnings.push(
        "This automation has an SMS step, but the workspace has no SMS provider: it cannot go live, and a test run fails at that step. The user adds one in the app (Providers → Add Provider → Twilio) and chooses it in the workspace's settings; it cannot be added through the API.",
      );
    }
    if (!input.sms.contactsHavePhones) {
      warnings.push(
        'This automation has an SMS step, but no contact in this workspace has a phone number, so the step would be skipped for everyone. The phone comes from the user\'s code: the "phone" field of the events it sends (E.164, such as +14155552671). Tell the user, and give them the code that sends it.',
      );
    }
  }
  for (const n of smsSteps) {
    const text = stringOf(n.data?.text);
    if (!text) continue;
    const size = smsSize(text);
    if (size.encoding === "UCS-2") {
      warnings.push(
        `The SMS of step "${label(n.id)}" is sent as Unicode because of ${size.nonGsm.join(" ")}: a message then holds ${size.perSegment} characters, not ${size.perSegment === 70 ? 160 : 153}${size.segments > 1 ? `, and this text is ${size.segments} messages before its merge tags are filled` : ""}. If the language does not need those characters, replace them (straight quotes, a plain hyphen) to keep it to one.`,
      );
    } else if (size.segments > 1) {
      warnings.push(
        `The SMS of step "${label(n.id)}" is ${size.units} characters as written: it is sent and billed as ${size.segments} messages (one holds 160), more once its merge tags are filled. Shorten it if one message is enough.`,
      );
    }
  }

  const goal = stringOf(input.settings.goal?.event);
  if (goal) {
    for (const n of input.graph.nodes as Node[]) {
      if (n.type === "wait_event" && stringOf(n.data?.event) === goal) {
        warnings.push(
          `Step "${label(n.id)}" waits for "${goal}", the goal's event. The goal already ends the run at any step when the contact does it, so this wait's "yes" branch never runs (unless the goal has filters this event fails). Use a delay instead, or keep the wait and drop the goal.`,
        );
      }
      if (n.type === "condition" && n.data?.mode !== "api") {
        let checksGoal = false;
        walkRules(n.data?.conditions, (rule) => {
          if (rule.source === "history" && stringOf(rule.event) === goal) checksGoal = true;
        });
        if (checksGoal) {
          warnings.push(
            `Step "${label(n.id)}" checks whether the contact did "${goal}", the goal's event. A run that reached the goal has already ended, so this check is redundant unless it is about before the run started. Remove it, or say why it is there.`,
          );
        }
      }
    }
  }

  const seenTemplates = new Set<number>();
  for (const n of input.graph.nodes as Node[]) {
    if (n.type !== "action") continue;
    const email = input.emails.get(n.id);
    for (const template of email?.templates ?? []) {
      if (seenTemplates.has(template.id)) continue;
      seenTemplates.add(template.id);
      for (const w of templateDesignWarnings(template.design)) {
        warnings.push(`The email of step "${label(n.id)}" (trigger "${email!.triggerName}", template ${template.id}): ${w} Fix it in the template (update_template).`);
      }
    }
  }

  return warnings;
}
