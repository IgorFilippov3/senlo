// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import {
  connectPrompt,
  eventSnippet,
  type AutomationEventInfo,
  type AutomationEventRole,
  type WorkflowStatus,
} from "@senlo/core";
import { Button, Card, Dialog } from "@senlo/ui";
import { CodeTabs } from "../shared/CodeTabs";
import { serviceNames, type EventServices } from "../integrations/billingConnection";
import { timeAgo } from "../shared/timeAgo";

const ROLE_TEXT: Record<AutomationEventRole, string> = {
  trigger: "Starts the automation",
  stopped: "Starts the automation when it stops coming",
  wait: "A step waits for it",
  goal: "The goal: ends the run",
  history: "A step checks if it happened",
};

/** The event that starts the automation, by coming or by no longer coming. */
export const triggerEventOf = (events: readonly AutomationEventInfo[] | undefined) =>
  events?.find((e) => e.roles.includes("trigger") || e.roles.includes("stopped"));

const startsWhenStopped = (event: AutomationEventInfo) => event.roles.includes("stopped");

/**
 * The automation is ready and only the app's first event is missing: nothing
 * ran and the event is not in the log. One of Senlo's own events may come by
 * itself, so nothing waits for the app then. A run counts as proof: the log
 * forgets events after the workspace's retention, runs stay.
 */
export function isWaitingForFirstEvent(status: WorkflowStatus, events: readonly AutomationEventInfo[] | undefined, runsStarted: number | undefined): boolean {
  const trigger = triggerEventOf(events);
  return status === "ACTIVE" && !!trigger && !trigger.system && trigger.lastSeenAt === null && runsStarted === 0;
}

/** One event's request in curl or Node, or a prompt that connects every event, with a copy button. */
function ConnectCode({
  automationName,
  endpoint,
  event,
  events,
}: {
  automationName: string;
  endpoint: string;
  event: AutomationEventInfo;
  events: readonly AutomationEventInfo[];
}) {
  return (
    <CodeTabs
      views={[
        { id: "curl", label: "curl", code: eventSnippet("curl", endpoint, event) },
        { id: "node", label: "Node", code: eventSnippet("node", endpoint, event) },
        { id: "prompt", label: "Prompt for an AI agent", code: connectPrompt(automationName, endpoint, events.filter((e) => !e.provider)) },
      ]}
    />
  );
}

/** How an event comes without code: the service that sends it, or the buttons to connect one. Null: only the app can send it. */
export interface EventServiceView extends EventServices {
  connect: React.ReactNode;
}
export type ServiceOfEvent = (event: Pick<AutomationEventInfo, "name" | "provider">) => EventServiceView | null;
const noService: ServiceOfEvent = () => null;

export interface ConnectTabProps {
  automationName: string;
  status: WorkflowStatus;
  /** The saved automation's events (`useWorkflowConnect`). */
  events: AutomationEventInfo[] | undefined;
  isLoading: boolean;
  error?: Error | null;
  /** Full URL of `POST /api/events`, from the server's configured app URL. */
  endpoint: string;
  /** Runs started so far, tests left out; undefined while loading. */
  runsStarted: number | undefined;
  /** Days the event log is kept; null: forever, undefined: unknown. */
  retentionDays?: number | null;
  /** The canvas has events the saved automation does not: the tab shows the saved ones. */
  hasUnsavedEvents: boolean;
  /** Where to create an API key, shown while the workspace has none that may send events. */
  apiKeyLink: React.ReactNode | null;
  onOpenRuns: () => void;
  serviceOf?: ServiceOfEvent;
  /** Entering or leaving a segment starts it: nothing the app sends does. */
  startsOnSegment?: boolean;
}

/** What the app sends for this automation to run: each event, whether it has come, and the code that sends it. */
export function ConnectTab({
  automationName,
  status,
  events,
  isLoading,
  error,
  endpoint,
  runsStarted,
  retentionDays,
  hasUnsavedEvents,
  apiKeyLink,
  onOpenRuns,
  serviceOf = noService,
  startsOnSegment = false,
}: ConnectTabProps) {
  const [selected, setSelected] = useState<string | null>(null);
  if (error) return <p className="text-sm text-red-600">{error.message}</p>;
  if (isLoading || !events) return <div className="h-64 rounded-lg bg-zinc-100 animate-pulse" />;

  const event = events.find((e) => e.name === selected) ?? events[0];
  if (!event) {
    return (
      <Card className="p-6 border-zinc-200 text-sm text-zinc-600">
        {startsOnSegment
          ? "Senlo starts this automation by itself, when someone enters or leaves its segment. There is nothing to send from your app."
          : "This automation listens for no event yet. Choose what starts it in the trigger step, then save: the code to send the event appears here."}
      </Card>
    );
  }

  const service = serviceOf(event);
  const trigger = triggerEventOf(events);

  const seen = (e: AutomationEventInfo) => {
    if (e.lastSeenAt) return `Received ${timeAgo(e.lastSeenAt)}`;
    // Once runs exist, an empty log may only mean the event is older than the log.
    return (runsStarted ?? 0) > 0 && retentionDays ? `None in the last ${retentionDays} ${retentionDays === 1 ? "day" : "days"}` : "Not received yet";
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <ConnectStatus
        status={status}
        trigger={trigger}
        service={trigger ? serviceOf(trigger) : null}
        waiting={isWaitingForFirstEvent(status, events, runsStarted)}
        runsStarted={runsStarted}
        onOpenRuns={onOpenRuns}
      />
      {hasUnsavedEvents && (
        <p className="text-sm text-zinc-600">The canvas has unsaved changes to its events. Save the automation to see them here.</p>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
        <Card className="p-5 border-zinc-200 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900">Events it runs on</h3>
            <p className="mt-1 text-xs text-zinc-500">Taken from this automation&apos;s steps. Pick one to see how it comes.</p>
          </div>
          {events.map((e) => (
            <button
              key={e.name}
              type="button"
              aria-pressed={e.name === event.name}
              onClick={() => setSelected(e.name)}
              className={`block w-full space-y-1 rounded-lg border p-3 text-left ${
                e.name === event.name ? "border-zinc-900 bg-zinc-50" : "border-zinc-200 bg-white hover:border-zinc-300"
              }`}
            >
              <span className="block break-all font-mono text-sm text-zinc-900">{e.name}</span>
              <span className="block text-xs text-zinc-600">{e.roles.map((r) => ROLE_TEXT[r]).join(" · ")}</span>
              <span className={`block text-xs font-medium ${e.lastSeenAt ? "text-green-700" : "text-amber-800"}`}>{seen(e)}</span>
            </button>
          ))}
        </Card>
        <Card className="p-5 border-zinc-200 space-y-4 lg:col-span-2 min-w-0">
          {service?.connected ? (
            <div className="space-y-1">
              <p className="text-sm font-semibold text-zinc-900">{service.connected.name} sends this event by itself</p>
              <p className="text-sm text-zinc-600">It is connected, so there is nothing to add to your app.</p>
            </div>
          ) : event.provider ? (
            // Only the service itself starts it: code would do nothing.
            service && <ConnectFirst service={service} only />
          ) : (
            <>
              {service && <ConnectFirst service={service} />}
              <ConnectCode automationName={automationName} endpoint={endpoint} event={event} events={events} />
              <p className="text-xs leading-relaxed text-zinc-600">
                {event.name === "contact_added" && "Senlo also fires this event by itself when a contact is created. "}
                {event.fields.length > 0 && "Replace the sample payload values with your own. "}
                Put the person&apos;s address in <code>email</code>, and send from your server, so the key stays secret.
              </p>
              {apiKeyLink && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-4">
                  <div>
                    <p className="text-sm font-semibold text-zinc-900">This workspace has no API key that can send events</p>
                    <p className="text-xs text-zinc-500">Your app needs one. It is shown once, when you create it.</p>
                  </div>
                  {apiKeyLink}
                </div>
              )}
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

/** The way without code, above the code; `only`: there is no other way. */
function ConnectFirst({ service, only = false }: { service: EventServiceView; only?: boolean }) {
  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-lg border border-zinc-200 bg-zinc-50 p-4">
        <p className="text-sm text-zinc-700">Connect {serviceNames(service.available)}, and this event comes by itself, without code.{only && " Nothing else starts this automation."}</p>
        {service.connect}
      </div>
      {!only && <p className="text-sm font-semibold text-zinc-900">Or send it from your own app</p>}
    </div>
  );
}

/** The line on top: what the automation is waiting for, or when its event last came. */
function ConnectStatus({
  status,
  trigger,
  service,
  waiting,
  runsStarted,
  onOpenRuns,
}: {
  status: WorkflowStatus;
  trigger: AutomationEventInfo | undefined;
  service: EventServiceView | null;
  waiting: boolean;
  runsStarted: number | undefined;
  onOpenRuns: () => void;
}) {
  if (!trigger) return null;
  const name = <code className="font-mono">{trigger.name}</code>;
  if (status !== "ACTIVE") {
    return (
      <Banner tone="plain" title={status === "PAUSED" ? "This automation is paused" : "This automation is a draft"}>
        {service?.connected
          ? `${service.connected.name} is connected.`
          : service
            ? `You can connect ${serviceNames(service.available)} now.`
            : "You can connect your app now."}{" "}
        {startsWhenStopped(trigger) ? <>Runs start when {name} stops coming, once the automation is live.</> : <>{name} starts runs once the automation is live.</>}
      </Banner>
    );
  }
  if (waiting) {
    return (
      <Banner tone="waiting" title={<>Waiting for the first {name}</>}>
        {service?.connected
          ? `${service.connected.name} is connected and sends it by itself, so there is nothing left to do.`
          : startsWhenStopped(trigger)
            ? "The automation is live. Send this event every time someone does it: the automation starts for them when they stop."
            : service
              ? "The automation is live and starts when this event comes."
              : "The automation is live and starts when your app sends this event."}{" "}
        This page updates by itself.
      </Banner>
    );
  }
  if (!trigger.lastSeenAt) return null;
  return (
    <Banner
      tone="received"
      title={
        <>
          {name} received {timeAgo(trigger.lastSeenAt)}
        </>
      }
      action={
        runsStarted ? (
          <Button variant="outline" size="sm" onClick={onOpenRuns}>
            See runs
          </Button>
        ) : undefined
      }
    >
      {runsStarted === 0 && startsWhenStopped(trigger)
        ? "No run has started yet: nobody has gone quiet for long enough since the automation went live."
        : runsStarted === 0
        ? "No run has started yet: an event sent before the automation went live, or one the trigger's filter leaves out, starts nothing."
        : `${service?.connected?.name ?? "Your app"} is connected.`}
    </Banner>
  );
}

const TONES = {
  plain: "border-zinc-200 bg-white",
  waiting: "border-amber-200 bg-amber-50",
  received: "border-green-200 bg-green-50",
} as const;

function Banner({ tone, title, action, children }: { tone: keyof typeof TONES; title: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div role="status" className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-5 py-4 ${TONES[tone]}`}>
      <div className="space-y-1">
        <p className="text-sm font-semibold text-zinc-900">{title}</p>
        <p className="text-sm text-zinc-600">{children}</p>
      </div>
      {action}
    </div>
  );
}

/** Right after Go Live, while the event that starts the automation has never come: how to make it come. */
export function WentLiveDialog({
  isOpen,
  onClose,
  onOpenConnect,
  automationName,
  endpoint,
  events,
  serviceOf = noService,
}: {
  isOpen: boolean;
  onClose: () => void;
  onOpenConnect: () => void;
  automationName: string;
  endpoint: string;
  events: AutomationEventInfo[] | undefined;
  serviceOf?: ServiceOfEvent;
}) {
  const trigger = triggerEventOf(events);
  if (!isOpen || !events || !trigger) return null;
  const service = serviceOf(trigger);
  if (service?.connected) {
    return (
      <Dialog
        isOpen
        onClose={onClose}
        title={`${automationName} is live`}
        description={`${service.connected.name} is connected and starts it by itself. There is nothing left to do.`}
        footer={<Button onClick={onClose}>Got it</Button>}
      >
        <p className="text-sm text-zinc-600">It starts with the next event. Customers from before now get nothing.</p>
      </Dialog>
    );
  }
  const others = events.length - 1;
  return (
    <Dialog
      isOpen
      onClose={onClose}
      size="lg"
      title={`${automationName} is live`}
      description={
        service
          ? `Nothing starts it yet: it waits for ${trigger.name}.`
          : startsWhenStopped(trigger)
            ? `It starts for people who stop doing ${trigger.name}. Add this call where that happens, so it runs every time.`
            : `It starts when your app sends ${trigger.name}. Add this call where that happens.`
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Later
          </Button>
          <Button variant="outline" onClick={onOpenConnect}>
            Open Connect
          </Button>
        </>
      }
    >
      {service && <ConnectFirst service={service} only={!!trigger.provider} />}
      {!trigger.provider && (
        <div className={service ? "mt-3" : ""}>
          <ConnectCode automationName={automationName} endpoint={endpoint} event={trigger} events={events} />
        </div>
      )}
      {others > 0 && (
        <p className="mt-3 text-xs text-zinc-500">
          {others} more {others === 1 ? "event is" : "events are"} in the Connect tab.
        </p>
      )}
    </Dialog>
  );
}
