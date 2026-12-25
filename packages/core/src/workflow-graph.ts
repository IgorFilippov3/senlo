// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Structural rules for an automation graph: which connections the builder
 * may draw, and whether a whole graph can go live. Pure and isomorphic: the
 * builder checks as you draw, `WorkflowService` checks again before a
 * workflow is activated.
 */

import { triggerProviderProblem } from "./billing-events";
import { isSegmentEvent, isValidEventName, stoppedEventOf } from "./workflow-events";
import { validateConditionGroup } from "./workflow-conditions";
import { validateHttpStep } from "./workflow-http";
import { validateSlackStep } from "./workflow-slack";
import { validateDiscordStep } from "./workflow-discord";
import { validateTeamsStep } from "./workflow-teams";
import { validateTelegramStep } from "./workflow-telegram";
import { validateSmsStep } from "./workflow-sms";
import { validateAbTestStep } from "./workflow-ab";
import { PHONE_FORMAT_HINT, readPhoneField } from "./phone";

export type GraphNodeRef = {
  id: string;
  type?: string | null;
  /** The node's settings; go-live checks the trigger's event in it. */
  data?: Record<string, unknown> | null;
};

export type GraphEdgeRef = {
  source: string;
  target: string;
  sourceHandle?: string | null;
};

export type ConnectionLike = {
  source: string | null;
  target: string | null;
  sourceHandle?: string | null;
};

export type ConnectionValidationResult =
  | { valid: true }
  | { valid: false; reason: string };

export type GraphValidationResult =
  | { valid: true }
  | { valid: false; reasons: string[] };

const LINEAR_NODE_TYPES = new Set([
  "trigger",
  "action",
  "delay",
  "update_contact",
  "http_request",
  "send_slack",
  "send_discord",
  "send_teams",
  "send_telegram",
  "send_sms",
]);

/** Steps that send the contact an email: a Send email step and an A/B test. */
export function isEmailStepType(type: string | null | undefined): boolean {
  return type === "action" || type === "ab_test";
}

/**
 * Steps that send a message, by the channel they send on: what an
 * automation's report counts as sent.
 */
export const MESSAGE_STEP_CHANNELS: Readonly<Record<string, string>> = {
  action: "email",
  ab_test: "email",
  send_sms: "sms",
  send_slack: "slack",
  send_discord: "discord",
  send_teams: "teams",
  send_telegram: "telegram",
};

const CONDITION_HANDLES = new Set(["yes", "no"]);

/** Steps with a Yes and a No branch. */
const BRANCHING_TYPES: Record<string, string> = { condition: "Condition", wait_event: "Wait for event" };

export function isBranchingType(type?: string | null): boolean {
  return !!type && type in BRANCHING_TYPES;
}

const VIRTUAL_CHILD_ID = "__virtual_child__";

export function normalizeHandle(handle?: string | null): string | null {
  if (!handle) return null;
  return handle;
}

export function hasOutgoingOnHandle(
  edges: GraphEdgeRef[],
  sourceId: string,
  sourceHandle?: string | null,
): boolean {
  return outgoingEdges(edges, sourceId, sourceHandle).length > 0;
}

function outgoingEdges(
  edges: GraphEdgeRef[],
  sourceId: string,
  sourceHandle?: string | null,
): GraphEdgeRef[] {
  const fromSource = edges.filter((edge) => edge.source === sourceId);
  const handle = normalizeHandle(sourceHandle);

  if (handle === "yes" || handle === "no") {
    return fromSource.filter(
      (edge) => normalizeHandle(edge.sourceHandle) === handle,
    );
  }

  return fromSource;
}

function incomingEdges(edges: GraphEdgeRef[], targetId: string): GraphEdgeRef[] {
  return edges.filter((edge) => edge.target === targetId);
}

function canReach(fromId: string, toId: string, edges: GraphEdgeRef[]): boolean {
  const seen = new Set<string>();
  const stack = [fromId];

  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === toId) return true;
    if (seen.has(id)) continue;
    seen.add(id);

    for (const edge of edges) {
      if (edge.source === id) {
        stack.push(edge.target);
      }
    }
  }

  return false;
}

function graphHasCycle(nodes: GraphNodeRef[], edges: GraphEdgeRef[]): boolean {
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    const targets = outgoing.get(edge.source);
    if (targets) {
      targets.push(edge.target);
    } else {
      outgoing.set(edge.source, [edge.target]);
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();

  const dfs = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;

    visiting.add(id);
    for (const next of outgoing.get(id) ?? []) {
      if (dfs(next)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };

  for (const node of nodes) {
    if (dfs(node.id)) return true;
  }

  return false;
}

function reachableFrom(startId: string, edges: GraphEdgeRef[]): Set<string> {
  const seen = new Set<string>([startId]);
  const queue = [startId];

  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const edge of edges) {
      if (edge.source === id && !seen.has(edge.target)) {
        seen.add(edge.target);
        queue.push(edge.target);
      }
    }
  }

  return seen;
}

/**
 * Whether a new edge can be added. Used by drag-connect, onConnect, and add-child.
 */
export function validateWorkflowConnection(
  nodes: GraphNodeRef[],
  edges: GraphEdgeRef[],
  connection: ConnectionLike,
): ConnectionValidationResult {
  const sourceId = connection.source;
  const targetId = connection.target;

  if (!sourceId || !targetId) {
    return { valid: false, reason: "Incomplete connection." };
  }

  if (sourceId === targetId) {
    return { valid: false, reason: "A step cannot connect to itself." };
  }

  const sourceNode = nodes.find((node) => node.id === sourceId);
  const targetNode = nodes.find((node) => node.id === targetId);

  if (!sourceNode || !targetNode) {
    return { valid: false, reason: "Unknown step." };
  }

  if (targetNode.type === "trigger") {
    return {
      valid: false,
      reason: "Trigger cannot have incoming connections.",
    };
  }

  if (sourceNode.type === "exit") {
    return { valid: false, reason: "Exit cannot have outgoing steps." };
  }

  const sourceHandle = normalizeHandle(connection.sourceHandle);

  const duplicate = edges.some(
    (edge) =>
      edge.source === sourceId &&
      edge.target === targetId &&
      normalizeHandle(edge.sourceHandle) === sourceHandle,
  );
  if (duplicate) {
    return { valid: false, reason: "These steps are already connected." };
  }

  if (isBranchingType(sourceNode.type)) {
    if (!sourceHandle || !CONDITION_HANDLES.has(sourceHandle)) {
      return {
        valid: false,
        reason: `${BRANCHING_TYPES[sourceNode.type!]} branches must use Yes or No.`,
      };
    }

    if (outgoingEdges(edges, sourceId, sourceHandle).length >= 1) {
      return {
        valid: false,
        reason: "This branch already has a next step.",
      };
    }
  } else if (LINEAR_NODE_TYPES.has(sourceNode.type ?? "")) {
    if (outgoingEdges(edges, sourceId).length >= 1) {
      return {
        valid: false,
        reason: "This step already has a next step.",
      };
    }
  }

  if (canReach(targetId, sourceId, edges)) {
    return {
      valid: false,
      reason: "This connection would create a loop.",
    };
  }

  return { valid: true };
}

/**
 * Validate inserting a new child from the + button (target node does not exist yet).
 */
export function validateAddChild(
  nodes: GraphNodeRef[],
  edges: GraphEdgeRef[],
  parentId: string,
  childType: string,
  sourceHandle?: string | null,
): ConnectionValidationResult {
  if (childType === "trigger") {
    return {
      valid: false,
      reason: "Trigger must be the start of the workflow.",
    };
  }

  const virtualNodes: GraphNodeRef[] = [
    ...nodes,
    { id: VIRTUAL_CHILD_ID, type: childType },
  ];

  return validateWorkflowConnection(virtualNodes, edges, {
    source: parentId,
    target: VIRTUAL_CHILD_ID,
    sourceHandle: sourceHandle ?? null,
  });
}

/**
 * Full-graph checks for Go Live. Draft save is allowed to remain incomplete.
 */
export function validateWorkflowGraph(
  nodes: GraphNodeRef[],
  edges: GraphEdgeRef[],
): GraphValidationResult {
  const reasons: string[] = [];
  const triggers = nodes.filter((node) => node.type === "trigger");

  if (triggers.length === 0) {
    reasons.push("Add a trigger before going live.");
  } else if (triggers.length > 1) {
    reasons.push("Automation can only have one trigger.");
  }

  if (graphHasCycle(nodes, edges)) {
    reasons.push("This workflow contains a loop.");
  }

  for (const node of nodes) {
    const outgoing = outgoingEdges(edges, node.id);
    const incoming = incomingEdges(edges, node.id);

    if (node.type === "trigger" && incoming.length > 0) {
      reasons.push("Trigger cannot have incoming connections.");
    }

    if (node.type === "trigger" && node.data !== undefined) {
      const event = node.data?.event;
      if (typeof event !== "string" || event === "") {
        reasons.push("Choose the event that starts the automation.");
      } else if (!isValidEventName(event)) {
        reasons.push(`"${event}" is not a valid event name.`);
      } else if (isSegmentEvent(event)) {
        const id = node.data?.segmentId;
        if (typeof id !== "number" || !Number.isInteger(id) || id < 1) reasons.push("Choose the segment that starts the automation.");
      } else if (event === "event_stopped" && !stoppedEventOf(node.data ?? undefined)) {
        reasons.push("Choose the event people stop doing, and after how many days the automation starts.");
      }
      const problem = triggerProviderProblem(node.data ?? {});
      if (problem) reasons.push(problem);
      if (node.data?.filters !== undefined) {
        reasons.push(...validateConditionGroup(node.data.filters, "trigger").map((r) => `Trigger filters: ${r}`));
      }
    }

    if (node.type === "condition" && node.data !== undefined) {
      const data = node.data ?? {};
      if (data.mode === "rules") {
        reasons.push(
          ...validateConditionGroup(data.conditions, "condition", {
            emailNodeIds: nodes.filter((n) => isEmailStepType(n.type)).map((n) => n.id),
            stepNodeIds: nodes.map((n) => n.id),
          }),
        );
      } else if (data.mode === "api") {
        if (typeof data.url !== "string" || data.url.trim() === "") reasons.push("A Condition has no URL to call.");
      } else {
        reasons.push("Choose how a Condition decides: rules or your API.");
      }
    }

    if (node.type === "wait_event" && node.data !== undefined) {
      const data = node.data ?? {};
      if (typeof data.event !== "string" || !isValidEventName(data.event)) {
        reasons.push("A Wait for event step needs a valid event name.");
      }
      const timeout = data.timeout as { duration?: unknown; unit?: unknown } | undefined;
      if (!timeout || !Number.isInteger(timeout.duration) || (timeout.duration as number) < 1 || !["minutes", "hours", "days"].includes(timeout.unit as string)) {
        reasons.push("A Wait for event step needs a timeout.");
      }
      if (data.filters !== undefined) {
        reasons.push(...validateConditionGroup(data.filters, "trigger").map((r) => `Wait for event filters: ${r.replace("A trigger filter", "A filter")}`));
      }
    }

    if (node.type === "action" && node.data !== undefined) {
      const triggerId = node.data?.triggerId;
      if (triggerId === undefined || triggerId === null || triggerId === "") {
        reasons.push("Choose the email for every Send email step.");
      }
    }

    if (node.type === "ab_test" && node.data !== undefined) {
      reasons.push(...validateAbTestStep(node.data));
    }

    if (node.type === "http_request" && node.data !== undefined) {
      reasons.push(...validateHttpStep(node.data));
    }

    if (node.type === "send_slack" && node.data !== undefined) {
      reasons.push(...validateSlackStep(node.data));
    }

    if (node.type === "send_discord" && node.data !== undefined) {
      reasons.push(...validateDiscordStep(node.data));
    }

    if (node.type === "send_teams" && node.data !== undefined) {
      reasons.push(...validateTeamsStep(node.data));
    }

    if (node.type === "send_telegram" && node.data !== undefined) {
      reasons.push(...validateTelegramStep(node.data));
    }

    if (node.type === "send_sms" && node.data !== undefined) {
      reasons.push(...validateSmsStep(node.data));
    }

    if (node.type === "update_contact") {
      const updates = node.data?.updates as { phone?: unknown } | null | undefined;
      if (updates && typeof updates === "object" && readPhoneField(updates.phone).warning) {
        reasons.push(`An Update contact step has a phone that is not a number. ${PHONE_FORMAT_HINT}.`);
      }
    }

    if (node.type === "delay" && node.data?.mode === "until") {
      const until = node.data.until as { source?: unknown; path?: unknown } | undefined;
      if (!until || (until.source !== "event" && until.source !== "contact") || typeof until.path !== "string" || until.path.trim() === "") {
        reasons.push("A Wait until step has no date field.");
      }
    }

    if (node.type === "exit" && outgoing.length > 0) {
      reasons.push("Exit must be the end of a branch.");
    }

    if (LINEAR_NODE_TYPES.has(node.type ?? "") && outgoing.length > 1) {
      reasons.push("A step has more than one next step.");
    }

    if (isBranchingType(node.type)) {
      const label = BRANCHING_TYPES[node.type!];
      const yesEdges = outgoingEdges(edges, node.id, "yes");
      const noEdges = outgoingEdges(edges, node.id, "no");
      const invalidHandles = outgoing.filter((edge) => {
        const handle = normalizeHandle(edge.sourceHandle);
        return handle !== "yes" && handle !== "no";
      });

      if (invalidHandles.length > 0) {
        reasons.push(`${label} branches must use Yes or No.`);
      }
      if (yesEdges.length > 1 || noEdges.length > 1) {
        reasons.push(`A ${label} branch has more than one next step.`);
      }
      if (yesEdges.length === 0) {
        reasons.push(`A ${label} is missing a Yes branch.`);
      }
      if (noEdges.length === 0) {
        reasons.push(`A ${label} is missing a No branch.`);
      }
    }
  }

  if (triggers.length === 1) {
    const reachable = reachableFrom(triggers[0].id, edges);
    const dangling = nodes.some((node) => !reachable.has(node.id));
    if (dangling) {
      reasons.push("Some steps are not connected to the trigger.");
    }
  }

  const unique = [...new Set(reasons)];
  if (unique.length > 0) {
    return { valid: false, reasons: unique };
  }

  return { valid: true };
}
