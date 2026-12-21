// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/** The tabs of an automation's page, in order; each is the last segment of its address. */
export const WORKFLOW_TABS = ["overview", "workflow", "messages", "ab-tests", "runs", "sent", "connect"] as const;
export type WorkflowTab = (typeof WORKFLOW_TABS)[number];

export const WORKFLOW_TAB_LABELS: Record<WorkflowTab, string> = {
  overview: "Overview",
  workflow: "Workflow",
  messages: "Messages",
  "ab-tests": "A/B tests",
  runs: "Runs",
  sent: "Sent",
  connect: "Connect",
};

export function isWorkflowTab(value: unknown): value is WorkflowTab {
  return typeof value === "string" && (WORKFLOW_TABS as readonly string[]).includes(value);
}

/** Where an automation opens without a tab: Overview, whatever its status (a draft's says it is a draft). */
export function defaultWorkflowTab(): WorkflowTab {
  return "overview";
}
