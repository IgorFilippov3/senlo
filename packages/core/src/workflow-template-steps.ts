// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/** Short ways to write an automation as data: for the template gallery and the lifecycle plan. Not exported from the package. */

import type { ConditionGroup } from "./workflow-conditions";
import type { WorkflowExportEdge, WorkflowExportNode } from "./workflow-export";

export const node = (id: string, type: string, data: Record<string, unknown> = {}): WorkflowExportNode => ({ id, type, data });
export const edge = (source: string, target: string, sourceHandle: "yes" | "no" | null = null): WorkflowExportEdge => ({
  id: `${source}-${target}`,
  source,
  target,
  sourceHandle,
});
/** A linear run of steps: each to the next. */
export const chain = (...ids: string[]): WorkflowExportEdge[] => ids.slice(1).map((id, i) => edge(ids[i], id));

export const trigger = (event: string, extra: Record<string, unknown> = {}) => node("t", "trigger", { event, ...extra });
export const email = (id: string, name: string) => node(id, "action", { label: name, emailRef: name });
export const wait = (id: string, duration: number, unit: "minutes" | "hours" | "days") => node(id, "delay", { duration, unit });
export const waitUntil = (id: string, path: string, days: number) =>
  node(id, "delay", {
    mode: "until",
    until: { source: "event", path, offset: { duration: days, unit: "days", direction: "before" } },
  });
export const waitFor = (id: string, event: string, duration: number, unit: "minutes" | "hours" | "days") =>
  node(id, "wait_event", { event, timeout: { duration, unit } });
export const rules = (id: string, conditions: ConditionGroup, label?: string) =>
  node(id, "condition", { mode: "rules", conditions, ...(label ? { label } : {}) });
/** A message to the team's Slack. A broken webhook must not hold back the customer's emails. */
export const slack = (id: string, label: string, text: string) => node(id, "send_slack", { label, text, onError: "continue" });
/** A text to the contact. A failed or skipped SMS (no phone, opted out) must not hold back the rest. */
export const sms = (id: string, label: string, text: string) => node(id, "send_sms", { label, text, onError: "continue" });
export const end = (id: string) => node(id, "exit");
