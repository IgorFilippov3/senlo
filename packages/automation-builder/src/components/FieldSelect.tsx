// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import type { ConditionSource, EventField } from "@senlo/core";
import { fieldOptions } from "../conditions/rules";
import { fieldDetail, matchByName } from "../events/options";
import { useBuilderContext } from "./BuilderContext";
import { SuggestInput } from "./SuggestInput";

interface Props {
  /** Whose field: the contact's, or an event's. */
  source: ConditionSource;
  value: string;
  onChange: (path: string) => void;
  /** The fields of the event meant, when it is not the one that starts the automation. */
  eventFields?: EventField[];
  placeholder?: string;
  className?: string;
}

/** A field of the contact or of an event's data: picked from those known, with what they are, or typed. */
export function FieldSelect({ source, value, onChange, eventFields, ...rest }: Props) {
  const { fieldSuggestions } = useBuilderContext();
  const described = eventFields ?? fieldSuggestions.described ?? [];
  const names = fieldOptions(source, eventFields ? { contact: [], event: eventFields.map((f) => f.name) } : fieldSuggestions);
  const options = names.map((name) => {
    const field = source === "event" ? described.find((f) => f.name === name) : undefined;
    return { name, description: field ? fieldDetail(field) : null };
  });

  return (
    <SuggestInput
      aria-label="Field"
      value={value}
      onChange={onChange}
      match={(typed) => matchByName(options, typed).map((o) => ({ value: o.name, detail: o.description }))}
      emptyText={source === "event" ? "No fields are known for this event yet. Type a name, or add fields to the event on the Events page." : undefined}
      {...rest}
    />
  );
}
