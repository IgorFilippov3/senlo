// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { eventSnippet, type RegistryEvent } from "@senlo/core";
import { Badge, Button, Dialog } from "@senlo/ui";
import { useApiKeys } from "../data/api-keys";
import { useFieldSuggestions } from "../data/workflows";
import { useSenloNavigation } from "../layout/navigation-context";
import { CodeTabs } from "../shared/CodeTabs";
import { EventSourceBadge } from "./EventList";
import { ROLE_LABELS, lastSeenText } from "./eventText";

export interface EventDetailsDialogProps {
  projectId: number;
  event: RegistryEvent;
  retentionDays: number | null;
  /** Full URL of `POST /api/events`. */
  endpoint: string;
  onClose: () => void;
  /** Opens the form: to edit the description, or to write the first one. */
  onEdit: () => void;
  /** The form is being prepared. */
  isOpeningForm?: boolean;
  onDelete: () => void;
}

/** One event: what it means, its fields, the automations that use it and the code that sends it. */
export function EventDetailsDialog({ projectId, event, retentionDays, endpoint, onClose, onEdit, isOpeningForm, onDelete }: EventDetailsDialogProps) {
  const { paths, renderLink } = useSenloNavigation();
  const suggestions = useFieldSuggestions(projectId, event.name);
  const apiKeys = useApiKeys(projectId);
  // Nothing described: the code shows the fields that came.
  const seenFields = event.fields.length === 0 ? (suggestions.data?.event ?? []) : [];
  const example = {
    name: event.name,
    fields: event.fields.length > 0 ? event.fields.map((f) => f.name) : seenFields,
    types: Object.fromEntries(event.fields.map((f) => [f.name, f.type])),
  };
  // Opened once what it shows is known, so it does not grow on screen. A failed request is not waited for.
  const isWaiting = (query: { isLoading: boolean; failureCount: number }) => query.isLoading && query.failureCount === 0;
  if ((event.fields.length === 0 && isWaiting(suggestions)) || isWaiting(apiKeys)) return null;

  const link = "font-medium text-zinc-900 underline underline-offset-4";

  return (
    <Dialog
      isOpen
      onClose={onClose}
      size="lg"
      title={event.name}
      description={event.description ?? "No description yet."}
      footer={
        event.kind === "described" ? (
          <>
            <Button variant="ghost" onClick={onDelete}>
              Delete
            </Button>
            <Button variant="outline" onClick={onEdit}>
              Edit
            </Button>
          </>
        ) : event.kind !== "system" ? (
          <Button onClick={onEdit} disabled={isOpeningForm}>
            Describe
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-6 text-sm">
        <div className="flex flex-wrap items-center gap-3 text-zinc-600">
          <EventSourceBadge event={event} />
          <span>{event.lastSeenAt ? `Last received ${lastSeenText(event, retentionDays)}` : lastSeenText(event, retentionDays)}</span>
        </div>

        {(event.fields.length > 0 || seenFields.length > 0) && (
          <section className="space-y-2">
            <h3 className="font-semibold text-zinc-900">{event.fields.length > 0 ? "Data sent with the event" : "Data in recent events"}</h3>
            <ul className="space-y-1.5">
              {event.fields.map((f) => (
                <li key={f.name} className="flex flex-wrap items-baseline gap-x-2">
                  <code className="break-all font-mono text-zinc-900">{f.name}</code>
                  <span className="text-xs text-zinc-500">{f.type}</span>
                  {f.description && <span className="text-zinc-600">{f.description}</span>}
                </li>
              ))}
              {seenFields.map((name) => (
                <li key={name}>
                  <code className="break-all font-mono text-zinc-900">{name}</code>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="space-y-2">
          <h3 className="font-semibold text-zinc-900">Used in</h3>
          {event.usedBy.length === 0 ? (
            <p className="text-zinc-600">No automation uses this event.</p>
          ) : (
            <ul className="space-y-1.5">
              {event.usedBy.map((use) => (
                <li key={use.workflowId} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {renderLink(paths.automation(projectId, use.workflowId), use.name, link)}
                  <Badge variant={use.status === "ACTIVE" ? "success" : "secondary"}>{use.status}</Badge>
                  <span className="text-zinc-600">{use.roles.map((r) => ROLE_LABELS[r]).join(", ")}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {event.source === "integration" ? (
          <p className="text-zinc-600">It comes from {renderLink(paths.integrations(projectId), "a connected service", link)}. There is nothing to send from your app.</p>
        ) : (
          <section className="space-y-3">
            <h3 className="font-semibold text-zinc-900">How to send it</h3>
            <CodeTabs
              views={[
                { id: "curl", label: "curl", code: eventSnippet("curl", endpoint, example) },
                { id: "node", label: "Node", code: eventSnippet("node", endpoint, example) },
              ]}
            />
            <p className="text-xs leading-relaxed text-zinc-600">
              {event.name === "contact_added" && "Senlo also fires this event by itself when a contact is created. "}
              Put the person&apos;s address in <code>email</code>, and send from your server, so the key stays secret.
            </p>
            {apiKeys.data && !apiKeys.data.some((k) => k.permissions.includes("send")) && (
              <p className="text-zinc-600">
                This workspace has no API key that can send events. {renderLink(paths.apiKeys(projectId), "Create API key", link)}
              </p>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
