// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AutomationEventRole, EventSource, RegistryEvent } from "@senlo/core";
import { timeAgo } from "../shared/timeAgo";

export const SOURCE_LABELS: Record<EventSource, string> = {
  server: "Server",
  browser: "Browser",
  integration: "Integration",
};

export const ROLE_LABELS: Record<AutomationEventRole, string> = {
  trigger: "starts it",
  stopped: "starts it when it stops coming",
  wait: "a step waits for it",
  goal: "its goal",
  history: "a step checks it",
};

/** "3 days ago", or why there is no date. */
export function lastSeenText(event: Pick<RegistryEvent, "kind" | "lastSeenAt">, retentionDays: number | null): string {
  if (event.lastSeenAt) return timeAgo(event.lastSeenAt);
  // Only a described event keeps its date past the log; for any other, an empty log may mean it came earlier.
  if (event.kind === "described" || retentionDays === null) return "Not received yet";
  return `None in the last ${retentionDays} ${retentionDays === 1 ? "day" : "days"}`;
}
