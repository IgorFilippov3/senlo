// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { Check } from "lucide-react";
import { Button, cn } from "@senlo/ui";
import { OFFERED_TRIGGER_KINDS, TRIGGER_KINDS, type TriggerKind, type TriggerKindInfo } from "../triggers/kinds";

/** A trigger's icon in its tile, as steps have on the canvas. */
export function TriggerTile({ icon: Icon, tone }: Pick<TriggerKindInfo, "icon" | "tone">) {
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-50">
      <Icon size={17} strokeWidth={1.75} className={tone} aria-hidden />
    </span>
  );
}

interface Props {
  /** The one the automation has now, if any. */
  current: TriggerKind | null;
  onChoose: (kind: TriggerKind) => void;
  /** Back to the settings with nothing changed; absent while there is nothing to go back to. */
  onCancel?: () => void;
  headingRef: React.Ref<HTMLHeadingElement>;
}

/** The first card of the trigger panel: what can start the automation. */
export function TriggerList({ current, onChoose, onCancel, headingRef }: Props) {
  return (
    <div>
      <div className="mb-2 flex min-h-8 items-center justify-between gap-2">
        <h3 ref={headingRef} tabIndex={-1} className="text-[13px] font-semibold text-gray-900 outline-none">
          Choose a trigger
        </h3>
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      <ul className="-mx-2 space-y-0.5">
        {OFFERED_TRIGGER_KINDS.map((kind) => {
          const { label, description, ...tile } = TRIGGER_KINDS[kind];
          const chosen = kind === current;
          return (
            <li key={kind}>
              <button
                type="button"
                aria-current={chosen || undefined}
                onClick={() => onChoose(kind)}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-3 rounded-lg p-2 text-left outline-none transition-colors hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-[color:var(--sl-color-focus-ring)]",
                  chosen && "bg-gray-100",
                )}
              >
                <TriggerTile {...tile} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium leading-5 text-gray-900">{label}</span>
                  <span className="block text-xs text-gray-500">{description}</span>
                </span>
                {chosen && <Check size={16} className="shrink-0 text-gray-600" aria-hidden />}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
