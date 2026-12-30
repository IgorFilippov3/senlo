// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { Plus, X } from "lucide-react";
import { RULE_OPERATORS, VALUELESS_OPERATORS, isConditionGroup, isValidEventName, type ConditionGroup, type ConditionRule, type RuleOperator } from "@senlo/core";
import {
  OPERATOR_LABELS,
  SuggestInput,
  appendAt,
  fieldOptions,
  matchByName,
  newRule,
  removeAt,
  replaceAt,
  withOperator,
  type RulePath,
} from "@senlo/automation-builder/rules";
import { Button, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@senlo/ui";
import { useProjectEvents } from "../data/events";
import { useFieldSuggestions } from "../data/workflows";

type ContactRule = Extract<ConditionRule, { source: "contact" }>;
type HistoryRule = Extract<ConditionRule, { source: "history" }>;

/** What the fields Senlo and the billing services write hold. */
const FIELDS: Record<string, { about: string; values?: string[] }> = {
  billing_status: { about: "From Stripe or Paddle", values: ["trialing", "active", "past_due", "paused", "canceled", "purchased"] },
  billing_plan: { about: "From Stripe or Paddle: the plan's name" },
  billing_mrr: { about: "From Stripe or Paddle: monthly revenue" },
  billing_currency: { about: "From Stripe or Paddle" },
  billing_customer_since: { about: "From Stripe or Paddle: a date" },
  unsubscribed: { about: "From your emails", values: ["true", "false"] },
  smsOptedOut: { about: "Does not want SMS", values: ["true", "false"] },
};

const noFilter = (values: string[]) => () => values.map((value) => ({ value }));

interface Props {
  projectId: number;
  rules: ConditionGroup;
  onChange: (rules: ConditionGroup) => void;
}

/** The rules of a segment, a line each, with one level of groups as in an automation's conditions. */
export function SegmentRulesEditor({ projectId, rules, onChange }: Props) {
  return <Group projectId={projectId} root={rules} path={[]} group={rules} onChange={onChange} />;
}

function Group({ projectId, root, path, group, onChange }: { projectId: number; root: ConditionGroup; path: RulePath; group: ConditionGroup; onChange: Props["onChange"] }) {
  const nested = path.length > 0;
  return (
    <div className={nested ? "space-y-2 rounded-md border border-dashed border-zinc-300 p-3" : "space-y-2"}>
      <div className="flex items-center gap-2 text-sm text-zinc-600">
        <span>Match</span>
        <Choice
          label="How the rules combine"
          className="w-20"
          value={group.op}
          options={[
            ["and", "all"],
            ["or", "any"],
          ]}
          onChange={(op) => onChange(replaceAt(root, path, { ...group, op }))}
        />
        <span>of these</span>
        {nested && <Remove label="Remove group" onClick={() => onChange(removeAt(root, path))} />}
      </div>
      {group.rules.map((item, index) => {
        const at = [...path, index];
        return isConditionGroup(item) ? (
          <Group key={index} projectId={projectId} root={root} path={at} group={item} onChange={onChange} />
        ) : (
          <div key={index} className="flex items-start gap-2 max-sm:border-b max-sm:border-zinc-200 max-sm:pb-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <Rule projectId={projectId} rule={item} onChange={(rule) => onChange(replaceAt(root, at, rule))} />
            </div>
            <Remove label="Remove rule" onClick={() => onChange(removeAt(root, at))} />
          </div>
        );
      })}
      <div className="flex gap-1">
        <Button variant="outline" size="sm" onClick={() => onChange(appendAt(root, path, newRule("contact")))}>
          <Plus size={14} className="mr-1.5" /> Rule
        </Button>
        {!nested && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onChange(appendAt(root, path, { op: group.op === "and" ? "or" : "and", rules: [newRule("contact")] }))}
          >
            <Plus size={14} className="mr-1.5" /> Group
          </Button>
        )}
      </div>
    </div>
  );
}

function Rule({ projectId, rule, onChange }: { projectId: number; rule: ConditionRule; onChange: (rule: ConditionRule) => void }) {
  const kind = rule.source === "history" ? (rule.did ? "did" : "did_not") : "contact";
  const change = (next: typeof kind) => {
    if (next === "contact") return onChange(newRule("contact"));
    const did = next === "did";
    if (rule.source !== "history") return onChange({ source: "history", event: "", did });
    // "Did not do it at least 3 times" is not something anybody means.
    const { times: _times, ...rest } = rule;
    onChange(did ? { ...rule, did } : { ...rest, did });
  };
  return (
    <>
      <Choice
        label="What the rule checks"
        className="w-32"
        value={kind}
        options={[
          ["contact", "Contact"],
          ["did", "Did"],
          ["did_not", "Did not do"],
        ]}
        onChange={change}
      />
      {rule.source === "history" ? (
        <HistoryFields projectId={projectId} rule={rule} onChange={onChange} />
      ) : (
        rule.source === "contact" && <ContactFields projectId={projectId} rule={rule} onChange={onChange} />
      )}
    </>
  );
}

function ContactFields({ projectId, rule, onChange }: { projectId: number; rule: ContactRule; onChange: (rule: ConditionRule) => void }) {
  const { data } = useFieldSuggestions(projectId, null);
  // The language does not reach the rules yet (IHO-95).
  const fields = fieldOptions("contact", { contact: data?.contact ?? [], event: [] })
    .filter((name) => name !== "locale")
    .map((name) => ({ name, description: FIELDS[name]?.about ?? null }));
  const values = rule.operator === "in" ? undefined : FIELDS[rule.path]?.values;
  const value = rule.value === undefined || rule.value === null ? "" : Array.isArray(rule.value) ? rule.value.join(", ") : String(rule.value);
  const setValue = (next: string) => onChange({ ...rule, value: next });
  return (
    <>
      <div className="min-w-36 flex-1">
        <SuggestInput
          aria-label="Field"
          className="text-sm"
          placeholder="plan, email, tags"
          value={rule.path}
          onChange={(path) => onChange({ ...rule, path })}
          match={(typed) => matchByName(fields, typed).map((f) => ({ value: f.name, detail: f.description }))}
        />
      </div>
      <Choice
        label="Comparison"
        className="w-40"
        value={rule.operator}
        options={RULE_OPERATORS.map((op): [RuleOperator, string] => [op, OPERATOR_LABELS[op]])}
        onChange={(op) => onChange(withOperator(rule, op))}
      />
      {!VALUELESS_OPERATORS.includes(rule.operator) && (
        <div className="min-w-32 flex-1">
          {values ? (
            <SuggestInput aria-label="Value" className="text-sm" placeholder="value" value={value} onChange={setValue} match={noFilter(values)} />
          ) : (
            <Input
              aria-label="Value"
              placeholder={rule.operator === "in" ? "a, b, c" : "value"}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </div>
      )}
    </>
  );
}

function HistoryFields({ projectId, rule, onChange }: { projectId: number; rule: HistoryRule; onChange: (rule: ConditionRule) => void }) {
  const { data } = useProjectEvents(projectId);
  const events = data?.events ?? [];
  const { withinDays, times, ...ever } = rule;
  const when = withinDays !== undefined ? "within" : times !== undefined ? "times" : "ever";
  const amount = withinDays ?? times;
  return (
    <>
      <div className="min-w-44 flex-1">
        <SuggestInput
          aria-label="Event"
          className="text-sm"
          placeholder="event, e.g. logged_in"
          value={rule.event}
          onChange={(event) => onChange({ ...rule, event: event.toLowerCase() })}
          invalid={rule.event !== "" && !isValidEventName(rule.event)}
          match={(typed) => matchByName(events, typed).map((e) => ({ value: e.name, detail: e.description }))}
          emptyText="No events have come yet. Type the name your app will send."
        />
      </div>
      <Choice
        label="When"
        className="w-32"
        value={when}
        options={[["ever", "ever"], ["within", "in the last"], ...(rule.did ? [["times", "at least"] as ["times", string]] : [])]}
        onChange={(next) => onChange(next === "ever" ? ever : next === "within" ? { ...ever, withinDays: 14 } : { ...ever, times: 3 })}
      />
      {amount !== undefined && (
        <span className="flex items-center gap-2 text-sm text-zinc-600">
          <div className="w-20">
            <Input
              type="number"
              min={1}
              aria-label={when === "within" ? "Days" : "Times"}
              // An empty field is no number, and is refused as such.
              value={Number.isNaN(amount) ? "" : amount}
              onChange={(e) => {
                const n = parseInt(e.target.value, 10);
                onChange(when === "within" ? { ...ever, withinDays: n } : { ...ever, times: n });
              }}
            />
          </div>
          {when === "within" ? "days" : "times"}
        </span>
      )}
    </>
  );
}

function Choice<T extends string>({ label, className, value, options, onChange }: { label: string; className: string; value: T; options: Array<[T, string]>; onChange: (value: T) => void }) {
  return (
    <div className={`shrink-0 ${className}`}>
      <Select value={value} onValueChange={(next) => onChange(next as T)}>
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([option, text]) => (
            <SelectItem key={option} value={option}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function Remove({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    // As high as the fields next to it.
    <div className="ml-auto flex h-10 shrink-0 items-center">
      <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}>
        <X size={16} />
      </Button>
    </div>
  );
}
