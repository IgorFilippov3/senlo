// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { ArrowLeft, Check } from "lucide-react";
import { Button, cn } from "@senlo/ui";
import { OFFERED_TRIGGER_KINDS, TRIGGER_KINDS, type TriggerKind, type TriggerKindInfo } from "../triggers/kinds";
import { useBuilderContext } from "./BuilderContext";

/** A trigger's icon in its tile, as steps have on the canvas. */
export function TriggerTile({ icon: Icon, tone }: Pick<TriggerKindInfo, "icon" | "tone">) {
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-50">
      <Icon size={17} strokeWidth={1.75} className={tone} aria-hidden />
    </span>
  );
}

interface CardHeadingProps {
  children: React.ReactNode;
  /** To the card before; the first one has none. */
  onBack?: () => void;
  /** Back to the settings with nothing changed; absent while there is nothing to go back to. */
  onCancel?: () => void;
  ref: React.Ref<HTMLHeadingElement>;
}

/** The top of a card to choose from. */
export function CardHeading({ children, onBack, onCancel, ref }: CardHeadingProps) {
  return (
    <div className="mb-2 flex min-h-8 items-center gap-2">
      {onBack && (
        <Button variant="ghost" size="icon" className="-ml-2 h-8 w-8 shrink-0" onClick={onBack} aria-label="Back">
          <ArrowLeft size={16} />
        </Button>
      )}
      <h3 ref={ref} tabIndex={-1} className="min-w-0 flex-1 text-[13px] font-semibold text-gray-900 outline-none">
        {children}
      </h3>
      {onCancel && (
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </div>
  );
}

export function ChoiceList({ children }: { children: React.ReactNode }) {
  return <ul className="-mx-2 space-y-0.5">{children}</ul>;
}

interface ChoiceRowProps {
  icon?: React.ReactNode;
  label: string;
  description: string;
  /** What the automation has now. */
  chosen: boolean;
  onClick: () => void;
}

export function ChoiceRow({ icon, label, description, chosen, onClick }: ChoiceRowProps) {
  return (
    <li>
      <button
        type="button"
        aria-current={chosen || undefined}
        onClick={onClick}
        className={cn(
          "flex w-full cursor-pointer items-center gap-3 rounded-lg p-2 text-left outline-none transition-colors hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-[color:var(--sl-color-focus-ring)]",
          chosen && "bg-gray-100",
        )}
      >
        {icon}
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium leading-5 text-gray-900">{label}</span>
          <span className="block text-xs text-gray-500">{description}</span>
        </span>
        {chosen && <Check size={16} className="shrink-0 text-gray-600" aria-hidden />}
      </button>
    </li>
  );
}

interface Props {
  /** The one the automation has now, if any. */
  current: TriggerKind | null;
  onChoose: (kind: TriggerKind) => void;
  onCancel?: () => void;
  headingRef: React.Ref<HTMLHeadingElement>;
}

/** The first card of the trigger panel: what can start the automation. */
export function TriggerList({ current, onChoose, onCancel, headingRef }: Props) {
  const { connectedApps } = useBuilderContext();
  return (
    <div>
      <CardHeading ref={headingRef} onCancel={onCancel}>
        Choose a trigger
      </CardHeading>
      <ChoiceList>
        {OFFERED_TRIGGER_KINDS.filter((kind) => kind !== "external" || connectedApps).map((kind) => {
          const { label, description, ...tile } = TRIGGER_KINDS[kind];
          return (
            <ChoiceRow
              key={kind}
              icon={<TriggerTile {...tile} />}
              label={label}
              description={description}
              chosen={kind === current}
              onClick={() => onChoose(kind)}
            />
          );
        })}
      </ChoiceList>
    </div>
  );
}
