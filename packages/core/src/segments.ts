// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Segments: the contacts of a workspace that match a set of rules, kept up
 * to date as contacts change and as time passes. The rules are the ones of a
 * Condition step, read by the same `evaluateConditions`, so a segment and an
 * automation never disagree about a contact.
 */

import { z } from "zod";
import type { Contact } from "./domain";
import { pageStatName } from "./site-tracking";
import {
  conditionContactOf,
  evaluateConditions,
  isConditionGroup,
  lookupKey,
  lookupsOf,
  validateConditionGroup,
  type ConditionGroup,
  type ConditionRule,
} from "./workflow-conditions";

/** A guard against segments made in a loop, not a plan limit: each one is checked on every change of a contact. */
export const MAX_SEGMENTS = 50;
export const MAX_SEGMENT_RULES = 30;
export const MAX_SEGMENT_NAME_LENGTH = 100;
/** The longest "in the last N days" of a segment: ten years. */
export const MAX_SEGMENT_DAYS = 3650;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface Segment {
  id: number;
  projectId: number;
  name: string;
  rules: ConditionGroup;
  /** `building`: everybody is being checked against the rules, new or changed. Who is in changes silently meanwhile. */
  status: "building" | "ready";
  /** Goes up when the rules change: work begun under older rules is dropped. */
  revision: number;
  /** When the build last got further. */
  buildProgressAt: Date;
  /** Up to when the passing of time is taken into account; null until the first build is done. */
  checkedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SegmentSummary extends Segment {
  memberCount: number;
}

/** How many contacts rules would find now. */
export interface SegmentPreview {
  matching: number;
  /** How many were looked at, the newest ones first. */
  checked: number;
  /** Everybody was looked at. */
  complete: boolean;
}

/** What a contact did, by event name (`contact_event_stats`). */
export type ContactHistory = ReadonlyMap<string, { count: number; lastAt: Date }>;

/** A contact came in or went out. */
export interface SegmentChange {
  /** Of the note kept until automations were told (`takeUntold`); null for a silent one, which has none. */
  id: number | null;
  segmentId: number;
  contactId: number;
  entered: boolean;
  /** Nobody is to be told: the segment was being built, or the contact came with an import. */
  silent: boolean;
}

/** Whether the contact belongs in a segment with these rules at `now`. */
export function matchesSegment(rules: ConditionGroup, contact: Contact, history: ContactHistory, now: Date): boolean {
  const lookups = new Map<string, boolean>();
  for (const rule of lookupsOf(rules)) {
    if (rule.source !== "history" && rule.source !== "page") continue;
    const stat = history.get(statNameOf(rule));
    const did =
      stat !== undefined &&
      stat.count >= (rule.times ?? 1) &&
      (rule.withinDays === undefined || stat.lastAt.getTime() >= now.getTime() - rule.withinDays * DAY_MS);
    lookups.set(lookupKey(rule), did);
  }
  return evaluateConditions(rules, { contact: conditionContactOf(contact), event: {}, steps: {}, lookups });
}

type CountedRule = Extract<ConditionRule, { source: "history" | "page" }>;

/** The name the rule's counter is kept under in `contact_event_stats`: the event, or `page:<path>`. */
const statNameOf = (rule: CountedRule) => (rule.source === "page" ? pageStatName(rule.path) : rule.event);

/** Rules read from the counters, each with the counter's name as `event`. */
const historyRulesOf = (rules: ConditionGroup) =>
  lookupsOf(rules).flatMap((rule) =>
    rule.source === "history" || rule.source === "page" ? [{ ...rule, event: statNameOf(rule) }] : [],
  );

/** The counters the rules ask about: event names, and `page:<path>` for page rules. */
export function segmentEvents(rules: ConditionGroup): string[] {
  return [...new Set(historyRulesOf(rules).map((rule) => rule.event))];
}

/**
 * The spans of time that turn an answer when they run out, with nothing
 * happening to the contact: `days` after their last `event`.
 */
export function segmentWindows(rules: ConditionGroup): Array<{ event: string; days: number }> {
  return historyRulesOf(rules).flatMap(({ event, withinDays }) => (withinDays === undefined ? [] : [{ event, days: withinDays }]));
}

/** The moment `days` before `at`. */
export function daysBefore(at: Date, days: number): Date {
  return new Date(at.getTime() - days * DAY_MS);
}

const Scalar = z.union([z.string().max(1000), z.number(), z.boolean()]);
/** Only what a rule is made of: the rest of what came in is dropped. */
const RuleSchema = z.union([
  z.object({ source: z.literal("contact"), path: z.string().trim().max(200), operator: z.string(), value: z.union([Scalar, z.array(Scalar).max(200)]).optional() }),
  z.object({
    source: z.literal("history"),
    event: z.string(),
    did: z.boolean(),
    withinDays: z.number().optional(),
    times: z.number().max(1_000_000).optional(),
  }),
  z.object({
    source: z.literal("page"),
    path: z.string().max(500),
    did: z.boolean(),
    withinDays: z.number().optional(),
    times: z.number().max(1_000_000).optional(),
  }),
]);
const OpSchema = z.enum(["and", "or"]);
const GroupSchema = z.object({
  op: OpSchema,
  rules: z.array(z.union([z.object({ op: OpSchema, rules: z.array(RuleSchema) }), RuleSchema])),
});

function countRules(group: ConditionGroup): number {
  return group.rules.reduce((n, rule: ConditionRule | ConditionGroup) => n + ("rules" in rule ? countRules(rule) : 1), 0);
}

/** A segment's rules as stored; what is wrong with them comes back as messages for the user. */
export const SegmentRulesSchema = z.unknown().transform((value, ctx): ConditionGroup => {
  const problems = validateConditionGroup(value, "segment");
  if (problems.length === 0) {
    const parsed = GroupSchema.safeParse(value);
    if (!parsed.success) problems.push("A rule's value is too long, or is not text, a number or a list of them.");
    else if (segmentWindows(parsed.data as ConditionGroup).some(({ days }) => days > MAX_SEGMENT_DAYS)) {
      problems.push(`A rule can look back ${MAX_SEGMENT_DAYS} days at most.`);
    } else if (countRules(parsed.data as ConditionGroup) > MAX_SEGMENT_RULES) problems.push(`A segment can have up to ${MAX_SEGMENT_RULES} rules.`);
    else return parsed.data as ConditionGroup;
  }
  for (const message of problems) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  return z.NEVER;
});

const name = z.string().trim().min(1, "Give the segment a name").max(MAX_SEGMENT_NAME_LENGTH);

export const CreateSegmentSchema = z.object({ name, rules: SegmentRulesSchema });

/** Contact fields that every contact has, set or not; anything else is an attribute somebody has to send. */
const OWN_FIELDS = new Set(["email", "name", "phone", "unsubscribed", "smsOptedOut", "tags"]);

/** The attributes the rules read, by their top-level key. */
export function segmentAttributes(rules: ConditionGroup): string[] {
  const keys = rules.rules.flatMap((rule) => {
    if (isConditionGroup(rule)) return segmentAttributes(rule);
    if (rule.source !== "contact") return [];
    const key = rule.path.replace(/^meta\./, "").split(".")[0];
    return OWN_FIELDS.has(key) ? [] : [key];
  });
  return [...new Set(keys)];
}
