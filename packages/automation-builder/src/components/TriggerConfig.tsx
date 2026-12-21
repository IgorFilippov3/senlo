import React, { useId } from "react";
import { isSystemEvent, isValidEventName, type ConditionGroup } from "@senlo/core";
import {
  FormField,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@senlo/ui";
import { Button } from "@senlo/ui";
import { emptyGroup, newRule } from "../conditions/rules";
import { useBuilderContext } from "./BuilderContext";
import { EventDescription, EventSelect } from "./EventSelect";
import { RuleEditor } from "./RuleEditor";

/** The select's value for a custom event; not an event name (no underscore prefix is valid). */
const CUSTOM = "__custom__";

const SYSTEM_OPTIONS = [
  { value: "contact_added", label: "Contact added" },
  { value: "contact_updated", label: "Contact updated" },
  { value: "tag_added", label: "Tag added" },
] as const;

interface Props {
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}

/**
 * What starts the automation: one of the system events, or a custom event
 * the app sends to `POST /api/events`, picked from the workspace's events or
 * described here. A "Tag added" trigger can be narrowed to one tag.
 */
export function TriggerConfig({ data, onChange }: Props) {
  const { events, historyRetentionDays, onOpenConnect } = useBuilderContext();
  const nameId = useId();
  const event = typeof data.event === "string" ? data.event : "";
  const mode = isSystemEvent(event) ? event : CUSTOM;
  const tag = typeof data.tag === "string" ? data.tag : "";
  const filters = data.filters as ConditionGroup | undefined;

  const invalid = mode === CUSTOM && event !== "" && !isValidEventName(event);
  const known = events.find((e) => e.name === event);

  const changeMode = (value: string) => {
    if (value === CUSTOM) {
      onChange({ event: "", tag: undefined });
    } else {
      onChange({ event: value, tag: value === "tag_added" ? data.tag : undefined });
    }
  };

  return (
    <div className="space-y-4">
      <FormField>
        <Label>Starts when</Label>
        <Select value={mode} onValueChange={changeMode}>
          <SelectTrigger>
            <SelectValue placeholder="Choose an event" />
          </SelectTrigger>
          <SelectContent>
            {SYSTEM_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
            <SelectItem value={CUSTOM}>Custom event</SelectItem>
          </SelectContent>
        </Select>
      </FormField>

      {mode === CUSTOM && (
        <FormField>
          <Label htmlFor={nameId}>Event name</Label>
          <EventSelect
            id={nameId}
            value={event}
            onChange={(name) => onChange({ event: name })}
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
      )}

      {mode === "tag_added" && (
        <FormField>
          <Label>Only for tag</Label>
          <Input
            value={tag}
            onChange={(e) => onChange({ tag: e.target.value || undefined })}
            placeholder="Any tag"
          />
          <p className="text-[10px] text-gray-400 mt-1">
            Leave empty to start on any tag. Tags come from <code>payload.tags</code> of a <code>tag_added</code> event.
          </p>
        </FormField>
      )}
      <FormField>
        <Label>Only when</Label>
        {filters && filters.rules.length > 0 ? (
          <RuleEditor
            group={filters}
            place="trigger"
            onChange={(next) => onChange({ filters: next.rules.length > 0 ? next : undefined })}
          />
        ) : (
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onChange({ filters: { ...emptyGroup(), rules: [newRule("contact")] } })}
            >
              Add a filter
            </Button>
            <p className="text-[10px] text-gray-400 mt-1">
              Start only for some contacts or events, e.g. a contact whose plan is pro, or an order over 100.
            </p>
          </div>
        )}
      </FormField>
    </div>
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
