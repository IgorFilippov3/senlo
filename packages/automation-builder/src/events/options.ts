// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { EventField, EventFieldType } from "@senlo/core";

/** An event the workspace knows, as the builder's event fields offer it. */
export interface BuilderEvent {
  name: string;
  description: string | null;
  /** Its described payload fields. */
  fields: EventField[];
  /** Whether one has come; for an event nobody described, only as far back as the event log goes. */
  received: boolean;
  /** Somebody described it, so `received` covers all time. */
  described: boolean;
}

/** Those whose name or description has the typed text; names that start with it first. */
export function matchByName<T extends { name: string; description: string | null }>(items: readonly T[], typed: string): T[] {
  const query = typed.trim().toLowerCase();
  if (query === "") return [...items];
  const rank = (e: T) =>
    e.name.toLowerCase().startsWith(query) ? 0 : e.name.toLowerCase().includes(query) ? 1 : e.description?.toLowerCase().includes(query) ? 2 : 3;
  return items
    .map((item) => ({ item, rank: rank(item) }))
    .filter((m) => m.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map((m) => m.item);
}

const TYPE_NAMES: Record<EventFieldType, string> = {
  string: "Text",
  number: "Number",
  boolean: "Yes / no",
  date: "Date",
  array: "List",
  object: "Object",
};

/** "Number · How many seats". */
export function fieldDetail(field: Pick<EventField, "type" | "description">): string {
  return [TYPE_NAMES[field.type], field.description].filter(Boolean).join(" · ");
}

/** A name a new event can start with, from what was typed: "Trial started!" is `trial_started`. */
export function eventNameFrom(typed: string): string {
  return typed
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, "_")
    .replace(/^[^a-z0-9]+|_+$/g, "")
    .slice(0, 64);
}
