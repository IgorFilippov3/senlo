// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * What can start an automation, as the trigger panel offers it: first the
 * list of kinds, then the chosen one's own settings. Apart from React, so
 * that what a trigger's data means here is tested on its own (`kinds.test.ts`).
 */

import { BILLING_EVENT_INFO, isConditionGroup, isSegmentEvent, type BillingEventType, type ConditionGroup, type IntegrationProvider } from "@senlo/core";
import type { LucideIcon } from "lucide-react";
import { Blocks, Hourglass, Tag, UserMinus, UserPen, UserPlus, Users, Zap } from "lucide-react";

type Data = Record<string, unknown>;

/** Senlo's own events under their names, any other event, and an event of a connected service. */
export type TriggerKind =
  | "contact_added"
  | "contact_updated"
  | "tag_added"
  | "segment_entered"
  | "segment_exited"
  | "event_stopped"
  | "custom"
  | "external";

export interface TriggerKindInfo {
  label: string;
  /** When it starts the automation. */
  description: string;
  icon: LucideIcon;
  /** Tailwind text color class for the icon. */
  tone: string;
}

export const TRIGGER_KINDS: Readonly<Record<TriggerKind, TriggerKindInfo>> = {
  contact_added: { label: "Contact added", description: "When a contact is created", icon: UserPlus, tone: "text-emerald-600" },
  contact_updated: { label: "Contact updated", description: "When a contact's data changes", icon: UserPen, tone: "text-orange-600" },
  tag_added: { label: "Tag added", description: "When a contact gets a tag", icon: Tag, tone: "text-violet-600" },
  segment_entered: { label: "Contact entered a segment", description: "When someone starts to match a segment", icon: Users, tone: "text-sky-600" },
  segment_exited: { label: "Contact left a segment", description: "When someone stops matching a segment", icon: UserMinus, tone: "text-sky-600" },
  event_stopped: { label: "Contact stopped doing something", description: "When an event has not come for some days", icon: Hourglass, tone: "text-fuchsia-700" },
  custom: { label: "Custom event", description: "When your app sends an event", icon: Zap, tone: "text-amber-600" },
  external: { label: "External app", description: "When something happens in Stripe or Paddle", icon: Blocks, tone: "text-indigo-600" },
};

/** The list, in order. */
export const OFFERED_TRIGGER_KINDS: readonly TriggerKind[] = [
  "contact_added",
  "contact_updated",
  "tag_added",
  "segment_entered",
  "segment_exited",
  "event_stopped",
  "custom",
  "external",
];

const DEFAULT_STOPPED_DAYS = 14;

/** What the trigger is set to; null when nothing is chosen, or a custom event has no name yet. */
export function triggerKindOf(data: Data): TriggerKind | null {
  const { event, provider } = data;
  if (typeof provider === "string" && provider !== "") return "external";
  if (typeof event !== "string" || event === "") return null;
  return event !== "custom" && event !== "external" && Object.hasOwn(TRIGGER_KINDS, event) ? (event as TriggerKind) : "custom";
}

/**
 * What to change in the data to start on another kind. Settings of the kind
 * before go (undefined), those both have stay: one segment for the other,
 * and filters that read only the contact.
 */
export function changeTriggerKind(data: Data, kind: TriggerKind): Data {
  const stopped = kind === "event_stopped";
  return {
    event: kind === "custom" || kind === "external" ? "" : kind,
    provider: undefined,
    tag: undefined,
    segmentId: isSegmentEvent(kind) ? data.segmentId : undefined,
    stoppedEvent: stopped ? "" : undefined,
    days: stopped ? DEFAULT_STOPPED_DAYS : undefined,
    filters: readsOnly(data.filters) ? data.filters : undefined,
  };
}

/**
 * What to change in the data to start on an app's event. From another event
 * of an app, filters on the fields both carry (the amount, the plan) stay.
 */
export function chooseAppEvent(data: Data, provider: IntegrationProvider, event: BillingEventType): Data {
  const fields = BILLING_EVENT_INFO[event].fields.map((f) => f.name);
  return {
    ...changeTriggerKind(data, "external"),
    provider,
    event,
    filters: readsOnly(data.filters, triggerKindOf(data) === "external" ? fields : []) ? data.filters : undefined,
  };
}

/**
 * Whether the rules read the contact, and of the event only `eventFields`.
 * Another event has another payload: a rule about a field it does not carry
 * would let nobody in.
 */
function readsOnly(filters: unknown, eventFields: readonly string[] = []): boolean {
  const group = filters as ConditionGroup | undefined;
  if (!group || !Array.isArray(group.rules)) return false;
  return group.rules.every((r) =>
    isConditionGroup(r) ? readsOnly(r, eventFields) : r.source === "contact" || (r.source === "event" && eventFields.includes(r.path)),
  );
}
