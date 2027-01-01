// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { Activity, Globe, GitBranch, Mail, MessageSquare } from "lucide-react";
import { isSegmentEvent, type Contact, type ContactTimelineEntry } from "@senlo/core";
import { Badge, Button, Card, Dialog } from "@senlo/ui";
import { RunTimeline } from "../automations/RunsPanel";
import { useContactTimeline } from "../data/contacts";
import { useLogRetention } from "../data/workspaces";
import { LoadingState } from "../shared/Loading";
import { sendStatusBadge } from "../shared/sendStatus";
import { groupByDay, runOutcome, visitText } from "./contactText";

/** The contact's events, emails, texts, site visits and automation runs in one list, newest first. */
export function ContactTimeline({ contact }: { contact: Pick<Contact, "id" | "projectId"> }) {
  const { data, error, isLoading, hasNextPage, fetchNextPage, isFetchingNextPage } = useContactTimeline(contact.id);
  const { data: retention } = useLogRetention(contact.projectId);
  const [runId, setRunId] = useState<number | null>(null);
  const days = groupByDay(data?.pages.flatMap((p) => p.entries) ?? []);

  return (
    <Card className="border-zinc-200 p-5">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold text-zinc-900">Activity</h2>
        {!!retention?.days && (
          <span className="text-xs text-zinc-500">Events and messages are kept for {retention.days} days.</span>
        )}
      </div>

      {isLoading ? (
        <LoadingState className="h-40" />
      ) : days.length === 0 ? (
        error ? null : <p className="py-8 text-center text-sm text-zinc-500">Nothing happened to this contact yet.</p>
      ) : (
        <div className="space-y-6">
          {days.map(({ day, entries }) => (
            <section key={day}>
              <h3 className="mb-2 text-xs font-medium text-zinc-500">{day}</h3>
              <ol className="divide-y divide-zinc-100 border-y border-zinc-100">
                {entries.map((entry) => (
                  <Entry key={`${entry.kind}-${"channel" in entry ? entry.channel : ""}-${entry.id}`} entry={entry} onOpenRun={setRunId} />
                ))}
              </ol>
            </section>
          ))}
        </div>
      )}
      {error && <p className="mt-3 text-sm text-red-600">{error.message}</p>}
      {hasNextPage && (
        <div className="mt-4 text-center">
          <Button variant="outline" size="sm" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>
            {isFetchingNextPage ? "Loading..." : "Show older"}
          </Button>
        </div>
      )}

      <Dialog isOpen={runId !== null} onClose={() => setRunId(null)} title="Automation run" size="lg">
        {runId !== null && <RunTimeline runId={runId} />}
      </Dialog>
    </Card>
  );
}

const ICONS = { event: Activity, email: Mail, sms: MessageSquare, run: GitBranch, visit: Globe };

function Entry({ entry, onOpenRun }: { entry: ContactTimelineEntry; onOpenRun: (runId: number) => void }) {
  const Icon = ICONS[entry.kind === "message" ? entry.channel : entry.kind];
  return (
    <li className="flex gap-3 py-3">
      <Icon size={16} className="mt-0.5 shrink-0 text-zinc-400" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-sm">
        <EntryText entry={entry} onOpenRun={onOpenRun} />
      </div>
      <time className="shrink-0 text-xs text-zinc-500" dateTime={new Date(entry.at).toISOString()}>
        {new Date(entry.at).toLocaleTimeString(undefined, { timeStyle: "short" })}
      </time>
    </li>
  );
}

function EntryText({ entry, onOpenRun }: { entry: ContactTimelineEntry; onOpenRun: (runId: number) => void }) {
  const runLink = (runId: number, text: string) => (
    <button type="button" className="text-zinc-600 underline underline-offset-4 hover:text-zinc-900" onClick={() => onOpenRun(runId)}>
      {text}
    </button>
  );
  switch (entry.kind) {
    case "event":
      if (isSegmentEvent(entry.name)) {
        return (
          <span className="text-zinc-900">
            {entry.name === "segment_entered" ? "Entered" : "Left"} the segment {String(entry.payload.segment_name)}
          </span>
        );
      }
      return Object.keys(entry.payload).length === 0 ? (
        <code className="font-mono text-zinc-900">{entry.name}</code>
      ) : (
        <details>
          <summary className="cursor-pointer">
            <code className="font-mono text-zinc-900">{entry.name}</code>
          </summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs">
            {JSON.stringify(entry.payload, null, 2)}
          </pre>
        </details>
      );
    case "message": {
      const status = sendStatusBadge(entry.status);
      return (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-zinc-900">{entry.channel === "sms" ? `SMS to ${entry.recipient}` : `Email: ${entry.name}`}</span>
            <Badge variant={status.variant}>{status.label}</Badge>
            {entry.clicked ? <Badge variant="success">Clicked</Badge> : entry.opened && <Badge variant="success">Opened</Badge>}
            {entry.runId !== null && runLink(entry.runId, "Automation run")}
          </div>
          {entry.error && <p className="mt-1 break-words text-xs text-red-600">{entry.error}</p>}
        </>
      );
    }
    case "visit": {
      const { title, pages } = visitText(entry);
      return (
        <>
          <span className="text-zinc-900">{title}</span>
          <p className="mt-1 break-words text-xs text-zinc-500">{pages}</p>
        </>
      );
    }
    case "run":
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-zinc-900">
            {entry.isTest ? "Test run of" : "Started"} {entry.workflowName}
          </span>
          {runLink(entry.id, runOutcome(entry))}
        </div>
      );
  }
}
