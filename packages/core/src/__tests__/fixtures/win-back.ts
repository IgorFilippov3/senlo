// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The win-back automation an agent built from a vague prompt (02.12.2026):
 * guessed event names and fields, a wait and a check on the goal's own
 * event, and an email of variants by reason with no fallback and a button
 * to the home page. Trimmed to what the warnings read.
 */

import type { WorkflowGraphSnapshot, WorkflowSettings } from "../../domain";

export const winBackSettings: WorkflowSettings = {
  kind: "lifecycle",
  goal: { event: "subscription_resumed" },
  entry: { mode: "once" },
};

export const winBackGraph: WorkflowGraphSnapshot = {
  nodes: [
    {
      id: "n-trigger",
      type: "trigger",
      data: {
        event: "subscription_cancel",
        filters: { op: "and", rules: [{ source: "event", path: "reason", operator: "neq", value: "account_deleted" }] },
      },
    },
    { id: "n-delay", type: "delay", data: { duration: 7, unit: "days" } },
    {
      id: "n-check",
      type: "condition",
      data: {
        mode: "rules",
        conditions: { op: "and", rules: [{ source: "history", event: "subscription_resumed", did: false, withinDays: 7 }] },
      },
    },
    { id: "n-email1", type: "action", data: { triggerId: "6", label: "Day 7: What went wrong?" } },
    { id: "n-wait", type: "wait_event", data: { event: "subscription_resumed", timeout: { duration: 7, unit: "days" } } },
    { id: "n-email2", type: "action", data: { triggerId: "7", label: "Day 14: Offer by reason" } },
    { id: "n-exit", type: "exit", data: {} },
  ],
  edges: [
    { id: "e1", sourceNodeId: "n-trigger", targetNodeId: "n-delay", sourceHandle: null },
    { id: "e2", sourceNodeId: "n-delay", targetNodeId: "n-check", sourceHandle: null },
    { id: "e3", sourceNodeId: "n-check", targetNodeId: "n-email1", sourceHandle: "yes" },
    { id: "e4", sourceNodeId: "n-email1", targetNodeId: "n-wait", sourceHandle: null },
    { id: "e5", sourceNodeId: "n-wait", targetNodeId: "n-exit", sourceHandle: "yes" },
    { id: "e6", sourceNodeId: "n-wait", targetNodeId: "n-email2", sourceHandle: "no" },
  ],
};

const reasonRow = (id: string, value: string) => ({
  id,
  type: "row",
  settings: {},
  condition: { variable: "event.reason", operator: "equals", value },
  columns: [{ id: `${id}-c`, width: 100, blocks: [{ id: `${id}-p`, type: "paragraph", data: { text: `About ${value}` } }] }],
});

/** "Win-back 2: Offer by reason": a row per reason, none for any other, and a button to the home page. */
export const offerByReasonDesign = {
  version: 4,
  settings: {},
  rows: [
    {
      id: "r-top",
      type: "row",
      settings: {},
      columns: [{ id: "c-top", width: 100, blocks: [{ id: "b-hi", type: "paragraph", data: { text: "Hi {{contact.first_name}}" } }] }],
    },
    reasonRow("r-price", "too_expensive"),
    reasonRow("r-feature", "missing_feature"),
    reasonRow("r-notusing", "not_using"),
    {
      id: "r-cta",
      type: "row",
      settings: {},
      columns: [
        {
          id: "c-cta",
          width: 100,
          blocks: [
            { id: "b-btn", type: "button", data: { text: "Reactivate my subscription", href: "https://senlo.io" } },
            { id: "b-foot", type: "paragraph", data: { text: "Unsubscribe", href: "{{unsubscribeUrl}}" } },
          ],
        },
      ],
    },
  ],
};

/** "Win-back 1: What went wrong?": nothing to warn about. */
export const whatWentWrongDesign = {
  version: 4,
  settings: {},
  rows: [
    {
      id: "r-1",
      type: "row",
      settings: {},
      columns: [
        {
          id: "c-1",
          width: 100,
          blocks: [
            { id: "b-1", type: "paragraph", data: { text: "Hi {{contact.first_name}}, why did you leave?" } },
            { id: "b-2", type: "button", data: { text: "Tell us", href: "https://senlo.io/feedback?from=win-back" } },
          ],
        },
      ],
    },
  ],
};
