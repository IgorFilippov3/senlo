// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { LIFECYCLE_PLAN, exportEmailRefs, type LifecyclePlanItem, type LifecyclePlanItemState } from "@senlo/core";
import { Badge, Button } from "@senlo/ui";
import { ChevronDown, Mail } from "lucide-react";
import { planEventLine, planRunsLine, planStatus, similarWarning } from "./planText";

const LINK = "font-medium text-zinc-900 underline underline-offset-4";

/** An email of an item: `templateId` is null while the item is not added. */
export interface PlanEmailRef {
  item: LifecyclePlanItem;
  /** The email's name in the plan, or the trigger's name once added. */
  name: string;
  templateId: number | null;
  triggerId: number | null;
}

export interface LifecyclePlanListProps {
  items: LifecyclePlanItemState[];
  /** Id of an automation with a change in flight. */
  busyId?: number | null;
  onTurnOn: (item: LifecyclePlanItemState) => void;
  onPause: (item: LifecyclePlanItemState) => void;
  onOpenEmail: (email: PlanEmailRef) => void;
  /** A link to the automation's page. */
  renderLink: (workflowId: number, children: React.ReactNode, className: string) => React.ReactNode;
}

/** The plan's automations, a row each, and the one that cannot be offered yet. */
export function LifecyclePlanList({ items, ...handlers }: LifecyclePlanListProps) {
  return (
    <ul className="divide-y divide-zinc-100">
      {LIFECYCLE_PLAN.map((item) => {
        const state = items.find((i) => i.id === item.id);
        return state ? <PlanRow key={item.id} item={item} state={state} {...handlers} /> : null;
      })}
      <li className="space-y-1 px-6 py-4">
        <div className="flex items-center gap-2">
          <h3 className="font-semibold text-zinc-500">Inactive customers</h3>
          <Badge variant="outline">Soon</Badge>
        </div>
        <p className="text-sm text-zinc-500">
          Writes to people who stopped using your product. Stripe and Paddle do not know that, so it needs a signal from the product itself.
        </p>
      </li>
    </ul>
  );
}

function PlanRow({
  item,
  state,
  busyId,
  onTurnOn,
  onPause,
  onOpenEmail,
  renderLink,
}: { item: LifecyclePlanItem; state: LifecyclePlanItemState } & Omit<LifecyclePlanListProps, "items">) {
  const [open, setOpen] = useState(false);
  const { workflow } = state;
  const status = planStatus(state);
  const facts = [planEventLine(state), planRunsLine(item, state)].filter(Boolean);
  const warning = similarWarning(state.similar);
  const emails: PlanEmailRef[] = workflow
    ? state.emails.map((e) => ({ item, ...e }))
    : exportEmailRefs(item.workflow).map((name) => ({ item, name, templateId: null, triggerId: null }));

  return (
    <li className="px-6 py-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-2xl space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-zinc-900">{item.name}</h3>
            <Badge variant={status.variant}>{status.label}</Badge>
          </div>
          <p className="text-sm text-zinc-600">{item.summary}</p>
          <p className="text-xs tabular-nums text-zinc-500">{facts.join(" · ")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => setOpen(!open)} aria-expanded={open}>
            {emails.length} {emails.length === 1 ? "email" : "emails"}
            <ChevronDown size={14} className={`ml-1 transition-transform ${open ? "rotate-180" : ""}`} />
          </Button>
          {workflow?.status === "ACTIVE" && (
            <Button variant="outline" size="sm" onClick={() => onPause(state)} disabled={busyId === workflow.id}>
              Pause
            </Button>
          )}
          {(workflow?.status === "DRAFT" || workflow?.status === "PAUSED") && (
            <Button size="sm" onClick={() => onTurnOn(state)} disabled={busyId === workflow.id}>
              Turn on
            </Button>
          )}
        </div>
      </div>

      {open && (
        <div className="mt-4 max-w-2xl space-y-3 text-sm text-zinc-600">
          <p>{item.why}</p>
          {item.proof && (
            <p className="text-zinc-500">
              {item.proof.text}{" "}
              <a href={item.proof.url} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-zinc-900">
                {item.proof.source}
              </a>
            </p>
          )}
          <ul className="space-y-1">
            {emails.map((email) => (
              <li key={email.triggerId ?? email.name}>
                <button type="button" onClick={() => onOpenEmail(email)} className={`inline-flex items-center gap-2 text-left ${LINK}`}>
                  <Mail size={14} className="shrink-0 text-zinc-400" />
                  {emailTitle(email)}
                </button>
              </li>
            ))}
          </ul>
          {warning && <p className="text-amber-800">{warning}</p>}
          {workflow && <p>{renderLink(workflow.id, "Open the automation to change its steps", LINK)}</p>}
        </div>
      )}
    </li>
  );
}

/** Under its automation an email needs no "Failed payment: " in front. */
export function emailTitle({ item, name }: Pick<PlanEmailRef, "item" | "name">): string {
  const prefix = `${item.name}: `;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}
