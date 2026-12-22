// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { LifecyclePlanItem, LifecyclePlanItemState, LifecyclePlanState } from "@senlo/core";
import { timeAgo } from "../shared/timeAgo";

/** What the plan says about its automations, in words for someone who never saw an event name. Pure. */

const THING: Record<string, string> = {
  trial_started: "trial",
  subscription_started: "new subscription",
  payment_failed: "failed payment",
  subscription_canceled: "cancellation",
};
const thingOf = (event: string) => THING[event] ?? event;

export type PlanStatus = { label: string; variant: "outline" | "secondary" | "success" | "warning" };

export function planStatus(state: Pick<LifecyclePlanItemState, "workflow">): PlanStatus {
  switch (state.workflow?.status) {
    case undefined:
      return { label: "Not added", variant: "outline" };
    case "ACTIVE":
      return { label: "On", variant: "success" };
    case "PAUSED":
      return { label: "Paused", variant: "warning" };
    case "ARCHIVED":
      return { label: "Archived", variant: "secondary" };
    default:
      return { label: "Draft", variant: "secondary" };
  }
}

/** Whether what starts the automation has ever happened. */
export function planEventLine({ event }: Pick<LifecyclePlanItemState, "event">, now?: Date): string {
  return event.lastSeenAt ? `Last ${thingOf(event.name)}: ${timeAgo(event.lastSeenAt, now)}` : `Waits for the first ${thingOf(event.name)}`;
}

/** Null for an automation nobody has entered. */
export function planRunsLine(item: LifecyclePlanItem, { runs }: Pick<LifecyclePlanItemState, "runs">): string | null {
  if (!runs || runs.started === 0) return null;
  const n = (count: number) => count.toLocaleString("en-US");
  const started = `Started ${n(runs.started)} ${runs.started === 1 ? "time" : "times"}`;
  if (!item.workflow.settings.goal) return started;
  return `${started}, ${n(runs.goal)} reached the goal (${Math.round((runs.goal / runs.started) * 100)}%)`;
}

/** What to know before a second automation answers the same event; null when there is none. */
export function similarWarning(similar: LifecyclePlanItemState["similar"]): string | null {
  const others = similar.filter((w) => w.status !== "ARCHIVED");
  if (others.length === 0) return null;
  const names = others.map((w) => `"${w.name}"`).join(", ");
  return `You already have ${names} for the same moment. With both on, customers get emails from both.`;
}

/** What "Turn on" is about to do. */
export function turnOnDescription({ event, emails }: Pick<LifecyclePlanItemState, "event" | "emails">): string {
  const count = emails.length === 1 ? "its email" : `its ${emails.length} emails`;
  return `From now on, every ${thingOf(event.name)} starts it, and it sends ${count} to that customer by itself. Customers from before today get nothing.`;
}

/** Nothing left to add, and nothing left to turn on for the first time. */
export function isPlanDone({ items }: Pick<LifecyclePlanState, "items">): boolean {
  return items.every((i) => i.workflow !== null && i.workflow.status !== "DRAFT");
}
