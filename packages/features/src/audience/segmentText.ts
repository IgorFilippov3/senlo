// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ANY_PAGE, VALUELESS_OPERATORS, isConditionGroup, type ConditionGroup, type ConditionRule } from "@senlo/core";
import { OPERATOR_LABELS } from "@senlo/automation-builder/rules";

const counted = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** One rule in words: "billing_status is trialing", "did not do logged_in in the last 14 days", "viewed /pricing at least 2 times". */
export function segmentRuleText(rule: ConditionRule): string {
  if (rule.source === "history" || rule.source === "page") {
    const when =
      rule.withinDays !== undefined
        ? ` in the last ${counted(rule.withinDays, "day")}`
        : rule.times !== undefined
          ? ` at least ${counted(rule.times, "time")}`
          : "";
    if (rule.source === "page") {
      if (rule.path === ANY_PAGE) return `${rule.did ? "visited the site" : "did not visit the site"}${when}`;
      return `${rule.did ? "viewed" : "did not view"} ${rule.path}${when}`;
    }
    return `${rule.did ? "did" : "did not do"} ${rule.event}${when}`;
  }
  // Senlo makes segments of no other rules.
  if (rule.source !== "contact") return rule.source;
  const value = Array.isArray(rule.value) ? rule.value.join(", ") : String(rule.value ?? "");
  return `${rule.path} ${OPERATOR_LABELS[rule.operator]}${VALUELESS_OPERATORS.includes(rule.operator) ? "" : ` ${value}`}`;
}

/** All rules in one sentence, nested ones in brackets. */
export function segmentRulesText({ op, rules }: ConditionGroup): string {
  return rules
    .map((rule) => (isConditionGroup(rule) ? (rule.rules.length > 1 ? `(${segmentRulesText(rule)})` : segmentRulesText(rule)) : segmentRuleText(rule)))
    .join(op === "or" ? " or " : " and ");
}

/** Segments most workspaces with Stripe or Paddle want, to start from. */
export const SEGMENT_STARTERS: ReadonlyArray<{ name: string; rules: ConditionGroup }> = [
  { name: "On trial", rules: { op: "and", rules: [{ source: "contact", path: "billing_status", operator: "eq", value: "trialing" }] } },
  {
    name: "Paying",
    rules: {
      op: "and",
      rules: [
        { source: "contact", path: "billing_status", operator: "eq", value: "active" },
        { source: "contact", path: "billing_mrr", operator: "gt", value: "0" },
      ],
    },
  },
  {
    name: "Canceled in the last 30 days",
    rules: { op: "and", rules: [{ source: "history", event: "subscription_canceled", did: true, withinDays: 30 }] },
  },
  { name: "Payment failed", rules: { op: "and", rules: [{ source: "contact", path: "billing_status", operator: "eq", value: "past_due" }] } },
  { name: "Bought once", rules: { op: "and", rules: [{ source: "contact", path: "billing_status", operator: "eq", value: "purchased" }] } },
];
