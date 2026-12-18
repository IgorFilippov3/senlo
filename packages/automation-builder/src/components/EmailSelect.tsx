// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@senlo/ui";
import { useBuilderContext, type BuilderTrigger } from "./BuilderContext";

/** The "New email" item's value; not an id. */
const NEW_EMAIL = "__new__";

/**
 * Which email a step sends (a trigger of the workspace). The first item makes
 * a new one without leaving the canvas, where the host can; the step then
 * sends it.
 */
export function EmailSelect({
  value,
  triggers,
  placeholder = "Choose an email",
  suggestedName,
  onChange,
}: {
  value: unknown;
  triggers: BuilderTrigger[];
  placeholder?: string;
  /** What a new email is called at first: the step's or the variant's name. */
  suggestedName?: string;
  /** `created`: the name of an email made just now from this list. */
  onChange: (triggerId: string, created?: string) => void;
}) {
  const { onCreateEmail } = useBuilderContext();

  const change = (next: string) => {
    if (next !== NEW_EMAIL) return onChange(next);
    // After the list has closed and given the focus back, so the dialog keeps it.
    setTimeout(() => onCreateEmail?.({ name: suggestedName?.trim() || undefined, onCreated: (email) => onChange(String(email.id), email.name) }), 0);
  };

  return (
    <Select value={value !== undefined && value !== null ? String(value) : ""} onValueChange={change}>
      <SelectTrigger>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {onCreateEmail && (
          <SelectItem value={NEW_EMAIL} className="font-medium">
            + New email
          </SelectItem>
        )}
        {triggers.map((t) => (
          <SelectItem key={t.id} value={String(t.id)}>
            {t.name}
          </SelectItem>
        ))}
        {triggers.length === 0 && !onCreateEmail && (
          <SelectItem value="none" disabled>
            No emails yet: create a trigger first
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  );
}
