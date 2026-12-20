// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import type { EventSource, RegistryEvent } from "@senlo/core";
import { Badge, Card, Input } from "@senlo/ui";
import { LoadingState } from "../shared/Loading";
import { SOURCE_LABELS, lastSeenText } from "./eventText";

const SOURCE_FILTERS: { id: EventSource; label: string }[] = [
  { id: "server", label: "Server" },
  { id: "browser", label: "Browser" },
  { id: "integration", label: "Integrations" },
];

/** Where an event comes from; Senlo's own are marked so. */
export function EventSourceBadge({ event }: { event: Pick<RegistryEvent, "source"> }) {
  return <Badge variant="secondary">{event.source ? SOURCE_LABELS[event.source] : "Senlo"}</Badge>;
}

export interface EventListProps {
  events: RegistryEvent[];
  retentionDays: number | null;
  isLoading?: boolean;
  onOpen: (event: RegistryEvent) => void;
  /** For an event nobody described: opens the form that does. */
  onDescribe: (event: RegistryEvent) => void;
  /** The event whose form is being prepared. */
  describing?: string | null;
}

/** Every event of the workspace in one table, filtered by where it comes from. */
export function EventList({ events, retentionDays, isLoading, onOpen, onDescribe, describing }: EventListProps) {
  const [source, setSource] = useState<EventSource | null>(null);
  const [search, setSearch] = useState("");

  if (isLoading) return <LoadingState label="Loading events..." />;

  // Only the sources this workspace has.
  const filters = SOURCE_FILTERS.filter((f) => events.some((e) => e.source === f.id));
  // The last event of a source may be gone since it was picked.
  const active = filters.some((f) => f.id === source) ? source : null;
  const query = search.trim().toLowerCase();
  const shown = events.filter(
    (e) =>
      (active === null || e.source === active) &&
      (e.name.includes(query) || (e.description ?? "").toLowerCase().includes(query)),
  );
  // A column that would be empty for everyone (a log shorter than it) is left out.
  const has7 = events.some((e) => e.last7Days !== null);
  const has30 = events.some((e) => e.last30Days !== null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filter by source" className="flex flex-wrap gap-1.5">
          {[{ id: null, label: "All" }, ...filters].map((f) => (
            <button
              key={f.label}
              type="button"
              aria-pressed={active === f.id}
              onClick={() => setSource(f.id)}
              className={`h-9 rounded-lg border px-3 text-sm font-medium ${
                active === f.id ? "border-zinc-400 bg-zinc-100 text-zinc-900" : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="w-full sm:w-64">
          <Input type="search" aria-label="Search events" placeholder="Search events" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      <Card className="overflow-hidden border-zinc-200 shadow-sm">
        {shown.length === 0 ? (
          <p className="p-12 text-center text-sm text-zinc-500">No events match.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="bg-zinc-50/80 border-b border-zinc-200 text-zinc-700">
                  <th className="px-6 py-3 font-semibold">Event</th>
                  <th className="px-4 py-3 font-semibold">Source</th>
                  <th className="px-4 py-3 font-semibold">Last received</th>
                  {has7 && <th className="px-4 py-3 font-semibold text-right">7 days</th>}
                  {has30 && <th className="px-4 py-3 font-semibold text-right">30 days</th>}
                  <th className="px-6 py-3 font-semibold">Used in</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {shown.map((event) => (
                  <tr key={event.name} className="cursor-pointer hover:bg-zinc-50/50 transition-colors" onClick={() => onOpen(event)}>
                    <td className="px-6 py-4 max-w-md">
                      {/* The row is for the mouse; the name is what the keyboard and screen readers open. */}
                      <button
                        type="button"
                        className="break-all text-left font-mono font-medium text-zinc-900 hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpen(event);
                        }}
                      >
                        {event.name}
                      </button>
                      {event.kind === "discovered" || event.kind === "expected" ? (
                        <button
                          type="button"
                          aria-label={`Describe ${event.name}`}
                          className="mt-0.5 block text-xs font-medium text-zinc-700 underline underline-offset-4 hover:text-zinc-900 disabled:opacity-50"
                          disabled={!!describing}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDescribe(event);
                          }}
                        >
                          Describe
                        </button>
                      ) : (
                        <p className={`mt-0.5 text-xs ${event.description ? "text-zinc-600" : "text-zinc-500"}`}>
                          {event.description ?? "No description"}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-4">
                      <EventSourceBadge event={event} />
                    </td>
                    <td className={`px-4 py-4 whitespace-nowrap ${!event.lastSeenAt && event.usedBy.length > 0 && event.source ? "text-amber-800" : "text-zinc-600"}`}>
                      {lastSeenText(event, retentionDays)}
                    </td>
                    {has7 && <td className="px-4 py-4 text-right tabular-nums text-zinc-600">{event.last7Days?.toLocaleString("en-US")}</td>}
                    {has30 && <td className="px-4 py-4 text-right tabular-nums text-zinc-600">{event.last30Days?.toLocaleString("en-US")}</td>}
                    <td className="px-6 py-4 text-zinc-600">
                      {event.usedBy.length === 0
                        ? "Not used"
                        : event.usedBy.length === 1
                          ? event.usedBy[0]!.name
                          : `${event.usedBy.length} automations`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
