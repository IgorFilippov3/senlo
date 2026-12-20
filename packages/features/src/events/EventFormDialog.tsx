// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { Plus, X } from "lucide-react";
import { EVENT_FIELD_TYPES, type EventDefinition, type EventField, type EventFieldSuggestions, type EventFieldType, type RegistryEvent } from "@senlo/core";
import { Button, Dialog, FormField, Input, Textarea } from "@senlo/ui";
import { useSaveEvent } from "../data/events";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { readForm } from "../shared/readForm";

const TYPE_LABELS: Record<EventFieldType, string> = {
  string: "Text",
  number: "Number",
  boolean: "Yes / no",
  date: "Date",
  array: "List",
  object: "Object",
};

type FieldRow = EventField & { key: number };

export interface EventFormDialogProps {
  projectId: number;
  /** The event to edit, or to describe when nobody has yet; without one, a new event. */
  event?: RegistryEvent;
  /** The name a new event starts with. */
  initialName?: string;
  /** Fields to start from when `event` has no description yet. */
  suggestions?: EventFieldSuggestions;
  onClose: () => void;
  onSaved: (event: EventDefinition) => void;
}

const SUGGESTED_FROM = {
  events: "Filled in from recent events. Check the types and remove what you do not need.",
  automations: "Filled in from what your automations read, as no event has carried any fields yet.",
} as const;

/** Describes an event: its name (once), what it means and what its payload carries. */
export function EventFormDialog({ projectId, event, initialName, suggestions, onClose, onSaved }: EventFormDialogProps) {
  const save = useSaveEvent(projectId);
  const [rows, setRows] = useState<FieldRow[]>(() => (suggestions?.fields ?? event?.fields ?? []).map((f, key) => ({ ...f, key })));

  const change = (key: number, part: Partial<EventField>) =>
    setRows((old) => old.map((row) => (row.key === key ? { ...row, ...part } : row)));
  const add = () =>
    setRows((old) => [...old, { key: Math.max(-1, ...old.map((r) => r.key)) + 1, name: "", type: "string" }]);

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { name = "", description = "" } = readForm(e.currentTarget);
    const fields = rows
      // A row left empty is not a field.
      .filter((row) => row.name.trim() || row.description?.trim())
      .map(({ key: _key, ...field }) => field);
    save.mutate(
      event?.kind === "described"
        ? { mode: "update", name: event.name, values: { description, fields } }
        : { mode: "create", values: { name: event?.name ?? name, source: "server", description, fields } },
      { onSuccess: onSaved },
    );
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      size="lg"
      title={!event ? "Add event" : event.kind === "described" ? `Edit ${event.name}` : `Describe ${event.name}`}
      description={event ? "The name stays: your app and automations refer to it." : "Describe an event your server sends, or will send later."}
    >
      <form onSubmit={submit} className="space-y-5">
        {!event && (
          <FormField label="Name" required hint="Lowercase letters, digits and _ . : - It cannot be changed later.">
            <Input name="name" defaultValue={initialName} placeholder="trial_started" maxLength={64} required autoFocus className="font-mono" />
          </FormField>
        )}
        <FormField label="Description" hint="When it happens, for you and your team">
          <Textarea name="description" defaultValue={event?.description ?? ""} placeholder="A user started a free trial" maxLength={500} minRows={2} autoFocus={!!event} />
        </FormField>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-zinc-900">Data sent with the event</legend>
          <p className="text-xs text-zinc-500">
            For example, the plan a user chose. Use it in emails as {"{{event.plan}}"}. This list is a reference for your team: events with other
            fields are accepted too.
          </p>
          {suggestions?.from && <p className="text-xs font-medium text-zinc-700">{SUGGESTED_FROM[suggestions.from]}</p>}
          {rows.map((row) => (
            <div key={row.key} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <Input
                aria-label="Field name"
                placeholder="plan"
                value={row.name}
                maxLength={100}
                className="font-mono"
                onChange={(e) => change(row.key, { name: e.target.value })}
              />
              <select
                aria-label={`Type of ${row.name || "the field"}`}
                className="h-9 shrink-0 rounded-md border border-zinc-200 bg-white px-3 text-sm focus:outline-none focus:ring-1 focus:ring-[color:var(--sl-color-border-focus)]"
                value={row.type}
                onChange={(e) => change(row.key, { type: e.target.value as EventFieldType })}
              >
                {EVENT_FIELD_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
              <Input
                aria-label={`Description of ${row.name || "the field"}`}
                placeholder="What it is (optional)"
                value={row.description ?? ""}
                maxLength={300}
                onChange={(e) => change(row.key, { description: e.target.value })}
              />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${row.name || "the field"}`}
                onClick={() => setRows((old) => old.filter((r) => r.key !== row.key))}
              >
                <X size={16} />
              </Button>
            </div>
          ))}
          <Button variant="outline" size="sm" onClick={add}>
            <Plus size={14} className="mr-1.5" />
            Add field
          </Button>
        </fieldset>

        <FormErrorBanner error={save.error?.message} />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Saving..." : event ? "Save" : "Add event"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
