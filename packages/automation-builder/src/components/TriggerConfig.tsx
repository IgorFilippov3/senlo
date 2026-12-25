import React, { useEffect, useId, useRef, useState } from "react";
import {
  isValidEventName,
  type BillingEventType,
  type ConditionGroup,
  type IntegrationProvider,
} from "@senlo/core";
import { Button, FormField, Input, Label } from "@senlo/ui";
import { emptyGroup, newRule } from "../conditions/rules";
import { firstExternalStep, type ExternalStep } from "../triggers/apps";
import { TRIGGER_KINDS, chooseAppEvent, changeTriggerKind, triggerKindOf, type TriggerKind } from "../triggers/kinds";
import { useBuilderContext } from "./BuilderContext";
import { EventDescription, EventSelect } from "./EventSelect";
import { ExternalAppSteps, ExternalEvent } from "./ExternalAppSteps";
import { RuleEditor } from "./RuleEditor";
import { SegmentSelect } from "./SegmentSelect";
import { TriggerList, TriggerTile } from "./TriggerList";

interface Props {
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}

/**
 * What starts the automation, in two cards: the list of triggers, then the
 * settings of the chosen one. An external app has two more in between: the
 * app and its event. "Change trigger" goes back to the list, and until
 * another trigger is chosen nothing changes.
 */
export function TriggerConfig({ data, onChange }: Props) {
  // A custom event has no name yet right after it is chosen, and while its field is empty: the data alone would say "nothing chosen".
  const [picked, setPicked] = useState(() => triggerKindOf(data));
  /** Where in the choosing the user is; null: not changing anything. */
  const [choosing, setChoosing] = useState<{ at: "list" } | ExternalStep | null>(null);
  const { connectedApps = [] } = useBuilderContext();
  const kind = triggerKindOf(data) ?? picked;
  const step = choosing ?? (kind ? null : ({ at: "list" } as const));
  const card = step?.at ?? "settings";

  // The button that was pressed is gone with its card: focus goes to the heading of the next one, but not when the panel opens.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef<string>(card);
  useEffect(() => {
    if (shown.current === card) return;
    shown.current = card;
    heading.current?.focus();
  }, [card]);

  const cancel = kind ? () => setChoosing(null) : undefined;

  if (step?.at === "list") {
    return (
      <TriggerList
        headingRef={heading}
        current={kind}
        onCancel={cancel}
        onChoose={(next) => {
          // Nothing is set yet: the app and its event are still to be chosen.
          if (next === "external") return setChoosing(firstExternalStep(connectedApps));
          if (next !== kind) onChange(changeTriggerKind(data, next));
          setPicked(next);
          setChoosing(null);
        }}
      />
    );
  }

  if (step) {
    return (
      <ExternalAppSteps
        headingRef={heading}
        step={step}
        onStep={setChoosing}
        current={kind === "external" ? { provider: data.provider as IntegrationProvider, event: String(data.event) } : null}
        onChoose={(provider, event) => {
          onChange(chooseAppEvent(data, provider, event));
          setPicked("external");
          setChoosing(null);
        }}
        onBack={() => setChoosing({ at: "list" })}
        onCancel={cancel}
      />
    );
  }
  // Without a kind the step is the list.
  if (!kind) return null;

  const { label, description, ...tile } = TRIGGER_KINDS[kind];
  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center gap-3">
          <TriggerTile {...tile} />
          <h3 ref={heading} tabIndex={-1} className="min-w-0 flex-1 text-[13px] font-semibold leading-tight text-gray-900 outline-none">
            {label}
          </h3>
          <Button variant="outline" size="sm" className="shrink-0" onClick={() => setChoosing({ at: "list" })}>
            Change trigger
          </Button>
        </div>
        <p className="mt-2 text-xs text-gray-600">{description}.</p>
      </div>

      {kind === "external" ? (
        <ExternalEvent
          provider={data.provider as IntegrationProvider}
          event={data.event as BillingEventType}
          onChange={() => setChoosing({ at: "events", app: data.provider as IntegrationProvider, chosen: false })}
        />
      ) : (
        <KindSettings kind={kind} data={data} onChange={onChange} />
      )}
      <TriggerFilters filters={data.filters as ConditionGroup | undefined} onChange={(filters) => onChange({ filters })} />
      <FormField>
        <Label>Label</Label>
        <Input
          value={(data.label as string) || ""}
          onChange={(e) => onChange({ label: e.target.value })}
          placeholder="e.g. Trial started"
        />
      </FormField>
    </div>
  );
}

/** The fields only this kind has; none for a contact added or updated. */
function KindSettings({ kind, data, onChange }: Props & { kind: TriggerKind }) {
  const { events, segments = [], historyRetentionDays, onOpenConnect } = useBuilderContext();
  const nameId = useId();
  const event = typeof data.event === "string" ? data.event : "";

  switch (kind) {
    case "custom": {
      const invalid = event !== "" && !isValidEventName(event);
      const known = events.find((e) => e.name === event);
      return (
        <FormField>
          <Label htmlFor={nameId}>Event name</Label>
          <EventSelect
            id={nameId}
            value={event}
            onChange={(name) => onChange({ event: name, provider: undefined })}
            placeholder="e.g. trial_started"
            withSystem={false}
          />
          <EventDescription name={event} />
          {invalid ? (
            <p className="text-[10px] text-red-600 mt-1">
              Lowercase letters, digits and _ . : -, starting with a letter or digit, up to 64 characters.
            </p>
          ) : onOpenConnect && event !== "" ? (
            <EventStatus received={known?.received ?? false} retentionDays={known?.described ? null : historyRetentionDays} onOpenConnect={onOpenConnect} />
          ) : (
            <p className="text-[10px] text-gray-400 mt-1">
              Send it as <code>event</code> to <code>POST /api/events</code>. Its <code>payload</code> is{" "}
              <code>{"{{event.*}}"}</code> in this automation&apos;s emails.
            </p>
          )}
        </FormField>
      );
    }
    case "segment_entered":
    case "segment_exited":
      return (
        <FormField>
          <Label>Segment</Label>
          <SegmentSelect segments={segments} value={data.segmentId} onChange={(segmentId) => onChange({ segmentId })} />
          <p className="text-[10px] text-gray-400 mt-1">
            {kind === "segment_entered"
              ? "Starts for people who come in from now on, not for those who are in it already."
              : "Starts for people who go out from now on."}
          </p>
        </FormField>
      );
    case "event_stopped": {
      const days = typeof data.days === "number" ? data.days : undefined;
      return (
        <FormField>
          <Label htmlFor={nameId}>What they stopped doing</Label>
          <EventSelect
            id={nameId}
            value={typeof data.stoppedEvent === "string" ? data.stoppedEvent : ""}
            onChange={(stoppedEvent) => onChange({ stoppedEvent })}
            placeholder="e.g. logged_in"
          />
          <div className="mt-2 flex items-center gap-2 text-xs text-gray-600">
            <span>for</span>
            <div className="w-20">
              <Input
                type="number"
                min={1}
                aria-label="Days"
                value={days ?? ""}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  onChange({ days: Number.isInteger(n) && n > 0 ? n : undefined });
                }}
              />
            </div>
            <span>days</span>
          </div>
          <p className="text-[10px] text-gray-400 mt-1">
            Starts once each time someone goes quiet. Send the event every time they do it. People who never did it, or went quiet before the
            automation went live, are left out.
          </p>
        </FormField>
      );
    }
    case "tag_added":
      return (
        <FormField>
          <Label>Only for tag</Label>
          <Input
            value={typeof data.tag === "string" ? data.tag : ""}
            onChange={(e) => onChange({ tag: e.target.value || undefined })}
            placeholder="Any tag"
          />
          <p className="text-[10px] text-gray-400 mt-1">
            Leave empty to start on any tag. Tags come from <code>payload.tags</code> of a <code>tag_added</code> event.
          </p>
        </FormField>
      );
    default:
      return null;
  }
}

/** "Only when": rules on the contact and the event that narrow any trigger. */
function TriggerFilters({ filters, onChange }: { filters?: ConditionGroup; onChange: (filters: ConditionGroup | undefined) => void }) {
  return (
    <FormField>
      <Label>Only when</Label>
      {filters && filters.rules.length > 0 ? (
        <RuleEditor
          group={filters}
          place="trigger"
          onChange={(next) => onChange(next.rules.length > 0 ? next : undefined)}
        />
      ) : (
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onChange({ ...emptyGroup(), rules: [newRule("contact")] })}
          >
            Add a filter
          </Button>
          <p className="text-[10px] text-gray-400 mt-1">
            Start only for some contacts or events, e.g. a contact whose plan is pro, or an order over 100.
          </p>
        </div>
      )}
    </FormField>
  );
}

/** Whether the app has sent the event (within the log's retention), and the way to the code that sends it. */
function EventStatus({
  received,
  retentionDays,
  onOpenConnect,
}: {
  received: boolean;
  retentionDays?: number | null;
  onOpenConnect: () => void;
}) {
  return (
    <div className={`mt-2 space-y-1 rounded-lg border p-3 text-xs ${received ? "border-green-200 bg-green-50" : "border-amber-200 bg-amber-50"}`}>
      <p className="font-semibold text-gray-900">
        {received
          ? "Your app sends this event"
          : retentionDays
            ? `Not received in the last ${retentionDays} ${retentionDays === 1 ? "day" : "days"}`
            : "Not received yet"}
      </p>
      {!received && <p className="text-gray-600">Your app sends this event to start the automation.</p>}
      <button type="button" onClick={onOpenConnect} className="font-semibold text-gray-900 underline underline-offset-2">
        See the code in Connect
      </button>
    </div>
  );
}
