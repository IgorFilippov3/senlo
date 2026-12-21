// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { Activity, Plus } from "lucide-react";
import type { EventFieldSuggestions, RegistryEvent } from "@senlo/core";
import { Button, Card, EmptyState, PageHeader } from "@senlo/ui";
import { useDeleteEvent, useProjectEvents, useSuggestEventFields } from "../data/events";
import { ConfirmDialog } from "../shared/ConfirmDialog";
import { useCurrentWorkspace } from "../workspaces/WorkspaceScope";
import { EventDetailsDialog } from "./EventDetailsDialog";
import { EventFormDialog } from "./EventFormDialog";
import { EventList } from "./EventList";

export interface EventsScreenProps {
  /** Full URL of `POST /api/events`, from the server's configured app URL. */
  eventsEndpoint: string;
}

/** An open event is kept by name, so its dialog shows the list's latest data. */
type Open =
  | { dialog: "add" }
  | { dialog: "details" | "delete"; name: string }
  | { dialog: "edit"; name: string; suggestions?: EventFieldSuggestions };

/** The workspace's events: what each means, when it came, which automations use it and how to send it. */
export function EventsScreen({ eventsEndpoint }: EventsScreenProps) {
  const workspace = useCurrentWorkspace();
  const { data, isLoading, error } = useProjectEvents(workspace.id);
  const remove = useDeleteEvent(workspace.id);
  const suggest = useSuggestEventFields(workspace.id);
  const [open, setOpen] = useState<Open | null>(null);

  const events = data?.events ?? [];
  const retentionDays = data?.retentionDays ?? null;
  const event = open && "name" in open ? events.find((e) => e.name === open.name) : undefined;
  const show = (next: Open | null) => {
    // The user went on while a form was being prepared: it must not open after that.
    suggest.reset();
    setOpen(next);
  };
  const close = () => show(null);
  /** The form for an event nobody described opens once its fields are known, or could not be read. */
  const edit = ({ name, kind }: RegistryEvent) => {
    if (kind === "described") setOpen({ dialog: "edit", name });
    else suggest.mutate(name, { onSettled: (suggestions) => setOpen({ dialog: "edit", name, suggestions }) });
  };
  const closeDelete = () => {
    remove.reset();
    close();
  };
  const addButton = (
    <Button onClick={() => show({ dialog: "add" })}>
      <Plus className="w-4 h-4 mr-2" />
      Add event
    </Button>
  );

  return (
    <div className="max-w-7xl mx-auto py-10 px-8 space-y-8">
      <PageHeader
        title="Events"
        description="What happens in your product and starts, continues or ends automations."
        actions={addButton}
      />

      {data && !events.some((e) => e.source) && (
        <Card className="border-zinc-200">
          <EmptyState
            icon={<Activity className="w-12 h-12" />}
            title="No events from your app yet"
            description="Send one and it appears here by itself, or describe one first to use it in an automation. Below are the events Senlo has from the start."
          />
        </Card>
      )}

      {error ? (
        <p className="text-sm text-red-600">{error.message}</p>
      ) : (
        <EventList
          events={events}
          retentionDays={retentionDays}
          isLoading={isLoading}
          onOpen={(e) => show({ dialog: "details", name: e.name })}
          onDescribe={edit}
          describing={suggest.isPending ? suggest.variables : null}
        />
      )}

      {open?.dialog === "add" && (
        <EventFormDialog
          projectId={workspace.id}
          onClose={close}
          // Straight to the code that sends it.
          onSaved={(saved) => setOpen({ dialog: "details", name: saved.name })}
        />
      )}
      {event && open?.dialog === "details" && (
        <EventDetailsDialog
          projectId={workspace.id}
          event={event}
          retentionDays={retentionDays}
          endpoint={eventsEndpoint}
          onClose={close}
          onEdit={() => edit(event)}
          isOpeningForm={suggest.isPending}
          onDelete={() => show({ dialog: "delete", name: event.name })}
        />
      )}
      {event && open?.dialog === "edit" && (
        <EventFormDialog
          projectId={workspace.id}
          event={event}
          suggestions={open.suggestions}
          onClose={close}
          onSaved={(saved) => setOpen({ dialog: "details", name: saved.name })}
        />
      )}
      <ConfirmDialog
        isOpen={!!event && open?.dialog === "delete"}
        onClose={closeDelete}
        title={`Delete ${event?.name ?? "event"}?`}
        description="This removes its description and fields. Senlo still accepts the event, and automations still react to it."
        confirmLabel="Delete"
        pendingLabel="Deleting..."
        isPending={remove.isPending}
        error={remove.error?.message}
        onConfirm={() => event && remove.mutate(event.name, { onSuccess: closeDelete })}
      >
        {!!event?.usedBy.length && (
          <div className="mb-4 space-y-1 text-sm text-zinc-600">
            <p className="font-medium text-zinc-900">Used in</p>
            <ul className="list-disc pl-5">
              {event.usedBy.map((use) => (
                <li key={use.workflowId}>{use.name}</li>
              ))}
            </ul>
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}
