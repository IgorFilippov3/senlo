// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { Contact } from "../domain";
import { EventRequestSchema } from "../services/eventIngestionService";
import { CreateEventDefinitionSchema } from "../event-definition-schema";
import { MAX_SEGMENT_RULES, SegmentRulesSchema, matchesSegment, segmentEvents, segmentWindows, type ContactHistory } from "../segments";
import { validateConditionGroup, type ConditionGroup, type ConditionRule } from "../workflow-conditions";

const NOW = new Date("2026-12-24T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const all = (...rules: Array<ConditionRule | ConditionGroup>): ConditionGroup => ({ op: "and", rules });
const contact = { id: 1, projectId: 1, email: "ann@x.io", unsubscribed: false, meta: { billing_status: "trialing" }, createdAt: NOW } as Contact;
const history = (stats: Record<string, [count: number, daysAgo: number]>): ContactHistory =>
  new Map(Object.entries(stats).map(([name, [count, days]]) => [name, { count, lastAt: ago(days) }]));
const matches = (rule: ConditionRule, stats: Record<string, [number, number]> = {}) => matchesSegment(all(rule), contact, history(stats), NOW);

describe("matchesSegment", () => {
  it("reads the contact as an automation does", () => {
    expect(matches({ source: "contact", path: "billing_status", operator: "eq", value: "Trialing" })).toBe(true);
    expect(matches({ source: "contact", path: "unsubscribed", operator: "eq", value: true })).toBe(false);
  });

  it("knows whether something was done, ever or in time", () => {
    const did: ConditionRule = { source: "history", event: "logged_in", did: true, withinDays: 14 };
    expect(matches(did, { logged_in: [3, 13] })).toBe(true);
    expect(matches(did, { logged_in: [3, 14] })).toBe(true);
    expect(matches(did, { logged_in: [3, 15] })).toBe(false);
    expect(matches({ ...did, did: false }, { logged_in: [3, 15] })).toBe(true);
    expect(matches({ source: "history", event: "logged_in", did: true }, { logged_in: [1, 900] })).toBe(true);
    expect(matches({ source: "history", event: "logged_in", did: false })).toBe(true);
  });

  it("counts how often", () => {
    const thrice: ConditionRule = { source: "history", event: "project_created", did: true, times: 3 };
    expect(matches(thrice, { project_created: [2, 0] })).toBe(false);
    expect(matches(thrice, { project_created: [3, 900] })).toBe(true);
    // Two rules on one event do not answer for each other.
    const both = all(thrice, { source: "history", event: "project_created", did: true });
    expect(matchesSegment(both, contact, history({ project_created: [1, 0] }), NOW)).toBe(false);
  });
});

describe("page rules", () => {
  it("read the page's counter the way history reads an event's", () => {
    const pricing: ConditionRule = { source: "page", path: "/pricing", did: true, times: 2 };
    expect(matches(pricing, { "page:/pricing": [2, 40] })).toBe(true);
    expect(matches(pricing, { "page:/pricing": [1, 0] })).toBe(false);
    // An event that happens to look like a page is another counter.
    expect(matches(pricing, { pricing: [5, 0] })).toBe(false);
  });

  it('read "*" as any page: last visit', () => {
    const away: ConditionRule = { source: "page", path: "*", did: false, withinDays: 30 };
    expect(matches(away, { "page:*": [9, 31] })).toBe(true);
    expect(matches(away, { "page:*": [9, 29] })).toBe(false);
    expect(matches(away)).toBe(true);
    expect(matches({ source: "page", path: "*", did: true, withinDays: 7 }, { "page:*": [1, 3] })).toBe(true);
  });

  it("name their counters and spans of time, next to events", () => {
    const rules = all(
      { source: "page", path: "/pricing", did: true, withinDays: 7 },
      { source: "history", event: "subscription_started", did: false },
      { source: "page", path: "*", did: true },
    );
    expect(segmentEvents(rules)).toEqual(["page:/pricing", "subscription_started", "page:*"]);
    expect(segmentWindows(rules)).toEqual([{ event: "page:/pricing", days: 7 }]);
  });

  it("are kept in a segment and refused in an automation's condition", () => {
    const rules = all({ source: "page", path: "/pricing", did: true, times: 2 });
    expect(SegmentRulesSchema.parse({ ...rules, rules: [{ ...rules.rules[0], extra: 1 }] })).toEqual(rules);
    expect(validateConditionGroup(rules, "condition")).toHaveLength(1);
    expect(validateConditionGroup(rules, "trigger")).toHaveLength(1);
  });

  it.each([
    ["no path", { source: "page", path: "", did: true }],
    ["a URL instead of a path", { source: "page", path: "https://acme.com/pricing", did: true }],
    ["a query", { source: "page", path: "/pricing?x=1", did: true }],
    ["a trailing slash", { source: "page", path: "/pricing/", did: true }],
    ["how often in a span", { source: "page", path: "/pricing", did: true, times: 2, withinDays: 3 }],
    ["no did", { source: "page", path: "/pricing" }],
  ])("are refused with %s", (_what, rule) => {
    expect(SegmentRulesSchema.safeParse(all(rule as ConditionRule)).success).toBe(false);
  });
});

describe("a segment's rules", () => {
  it("say which events and spans of time they depend on", () => {
    const rules = all(
      { source: "history", event: "logged_in", did: true },
      { op: "or", rules: [{ source: "history", event: "logged_in", did: false, withinDays: 14 }, { source: "contact", path: "plan", operator: "exists" }] },
    );
    expect(segmentEvents(rules)).toEqual(["logged_in"]);
    expect(segmentWindows(rules)).toEqual([{ event: "logged_in", days: 14 }]);
  });

  it("are kept without what does not belong to them", () => {
    const rule = { source: "contact", path: "plan", operator: "eq", value: "Pro" } as const;
    expect(SegmentRulesSchema.parse({ op: "and", rules: [{ ...rule, extra: 1 }], extra: 2 })).toEqual(all(rule));
  });

  it.each([
    ["nothing", undefined],
    ["no rules", all()],
    ["the trigger event", all({ source: "event", path: "plan", operator: "exists" })],
    ["an email of an automation", all({ source: "email", nodeId: "n", state: "opened" })],
    ["how often in a span", all({ source: "history", event: "x", did: true, times: 2, withinDays: 3 })],
    ["zero times", all({ source: "history", event: "x", did: true, times: 0 })],
    ["a span of centuries", all({ source: "history", event: "x", did: true, withinDays: 1e9 })],
    ["an object to compare with", all({ source: "contact", path: "plan", operator: "eq", value: { a: 1 } })],
    ["too many", all(...Array.from({ length: MAX_SEGMENT_RULES + 1 }, () => ({ source: "contact", path: "plan", operator: "exists" }) as const))],
  ])("are refused with %s", (_what, rules) => {
    expect(SegmentRulesSchema.safeParse(rules).success).toBe(false);
  });

  it("count how often only in a segment", () => {
    const rules = all({ source: "history", event: "x", did: true, times: 2 });
    expect(validateConditionGroup(rules, "segment")).toEqual([]);
    expect(validateConditionGroup(rules, "condition")).toHaveLength(1);
  });
});

it("nobody else sends or describes Senlo's segment events", () => {
  for (const name of ["segment_entered", "segment_exited"]) {
    expect(EventRequestSchema.safeParse({ event: name, email: "ann@x.io" }).success).toBe(false);
    expect(CreateEventDefinitionSchema.safeParse({ name }).success).toBe(false);
  }
});
