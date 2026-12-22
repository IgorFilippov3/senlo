// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import type { LifecyclePlanItem, LifecyclePlanItemId, LifecyclePlanItemState } from "@senlo/core";
import { Badge, Button } from "@senlo/ui";
import { ChevronDown, Mail } from "lucide-react";
import { planEmailsLabel, similarWarning } from "./planText";

/** An item that can still be added. */
export interface OfferedItem {
  item: LifecyclePlanItem;
  similar: LifecyclePlanItemState["similar"];
}

export interface StarterAutomationsListProps {
  offered: OfferedItem[];
  chosen: ReadonlySet<LifecyclePlanItemId>;
  onToggle: (id: LifecyclePlanItemId) => void;
  onToggleAll: () => void;
  /** Shows an email of an item, by its name in the plan. */
  onOpenEmail: (item: LifecyclePlanItem, ref: string) => void;
}

/** The automations to pick from, a row with a checkbox each, and the one that cannot be offered yet. */
export function StarterAutomationsList({ offered, chosen, onToggle, onToggleAll, onOpenEmail }: StarterAutomationsListProps) {
  const some = chosen.size > 0;
  const all = chosen.size === offered.length;
  return (
    <div>
      {offered.length > 1 && (
        <label className="flex cursor-pointer items-center gap-3 px-6 py-3 text-sm font-medium text-zinc-700">
          <input
            type="checkbox"
            className="rounded border-zinc-300"
            checked={all}
            ref={(el) => {
              if (el) el.indeterminate = some && !all;
            }}
            onChange={onToggleAll}
          />
          Select all
        </label>
      )}
      <ul className="divide-y divide-zinc-100 border-t border-zinc-100">
        {offered.map(({ item, similar }) => (
          <Row
            key={item.id}
            item={item}
            similar={similar}
            checked={chosen.has(item.id)}
            onToggle={() => onToggle(item.id)}
            onOpenEmail={(ref) => onOpenEmail(item, ref)}
          />
        ))}
        <li className="space-y-1 py-4 pl-[3.25rem] pr-6">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-zinc-500">Inactive customers</h3>
            <Badge variant="outline">Soon</Badge>
          </div>
          <p className="text-sm text-zinc-500">
            Writes to people who stopped using your product. Stripe and Paddle do not know that, so it needs a signal from the product itself.
          </p>
        </li>
      </ul>
    </div>
  );
}

function Row({
  item,
  similar,
  checked,
  onToggle,
  onOpenEmail,
}: OfferedItem & { checked: boolean; onToggle: () => void; onOpenEmail: (ref: string) => void }) {
  const [open, setOpen] = useState(false);
  const warning = similarWarning(similar);
  return (
    <li className="px-6 py-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <label className="flex min-w-0 max-w-2xl cursor-pointer items-start gap-3">
          <input type="checkbox" className="mt-1.5 rounded border-zinc-300" checked={checked} onChange={onToggle} />
          <span className="space-y-1">
            <span className="block font-semibold text-zinc-900">{item.name}</span>
            <span className="block text-sm text-zinc-600">{item.summary}</span>
            {warning && <span className="block text-sm text-amber-800">{warning}</span>}
          </span>
        </label>
        <Button variant="ghost" size="sm" onClick={() => setOpen(!open)} aria-expanded={open}>
          {planEmailsLabel(item)}
          <ChevronDown size={14} className={`ml-1 transition-transform ${open ? "rotate-180" : ""}`} />
        </Button>
      </div>

      {open && (
        <div className="mt-4 max-w-2xl space-y-3 pl-7 text-sm text-zinc-600">
          <p>{item.why}</p>
          {item.proof && (
            <p className="text-zinc-500">
              {item.proof.text}{" "}
              <a href={item.proof.url} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-zinc-900">
                {item.proof.source}
              </a>
            </p>
          )}
          <ol className="space-y-1.5">
            {item.emails.map(({ ref, when }) => (
              <li key={ref} className="flex flex-wrap items-center gap-x-3">
                <button
                  type="button"
                  onClick={() => onOpenEmail(ref)}
                  className="inline-flex items-center gap-2 text-left font-medium text-zinc-900 underline underline-offset-4"
                >
                  <Mail size={14} className="shrink-0 text-zinc-400" />
                  {ref}
                </button>
                <span className="text-zinc-500">{when}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </li>
  );
}
