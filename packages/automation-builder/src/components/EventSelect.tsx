// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { isSystemEvent, isValidEventName } from "@senlo/core";
import { eventNameFrom, matchByName } from "../events/options";
import { useBuilderContext } from "./BuilderContext";
import { SuggestInput } from "./SuggestInput";

interface Props {
  id?: string;
  value: string;
  onChange: (name: string) => void;
  placeholder?: string;
  className?: string;
  "aria-label"?: string;
  /** Senlo's own events are offered too; the trigger has them in its own list. */
  withSystem?: boolean;
}

/**
 * An event name: picked from the workspace's events, described right here
 * ("Create event"), or typed as it is.
 */
export function EventSelect({ value, onChange, withSystem = true, ...rest }: Props) {
  const { events, onCreateEvent } = useBuilderContext();
  const offered = withSystem ? events : events.filter((e) => !isSystemEvent(e.name));
  const current = events.find((e) => e.name === value);

  return (
    <SuggestInput
      value={value}
      onChange={(name) => onChange(name.toLowerCase())}
      invalid={value !== "" && !isValidEventName(value)}
      match={(typed) =>
        matchByName(offered, typed).map((e) => ({
          value: e.name,
          detail: [e.description, e.received ? null : "Not received yet"].filter(Boolean).join(" · "),
        }))
      }
      action={(isTyping) => {
        if (!onCreateEvent || current?.described) return null;
        const name = isTyping || !current ? eventNameFrom(value) : "";
        return {
          label: name ? `Create event ${name}` : "Create event",
          onSelect: () => onCreateEvent({ name: name || undefined, onCreated: onChange }),
        };
      }}
      {...rest}
    />
  );
}

/** What the chosen event means, under its field; nothing for an event nobody described. */
export function EventDescription({ name }: { name: string }) {
  const { events } = useBuilderContext();
  const description = events.find((e) => e.name === name)?.description;
  return description ? <p className="mt-1 text-[11px] text-gray-600">{description}</p> : null;
}
