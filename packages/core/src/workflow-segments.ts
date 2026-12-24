// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/** Where an automation refers to segments: its trigger, and the rules of its conditions. Pure. */

import { isConditionGroup, type ConditionGroup, type ConditionRule } from "./workflow-conditions";
import { isSegmentEvent } from "./workflow-events";
import type { WorkflowStatus } from "./domain";
import type { WorkflowSteps } from "./ports";

type Node = { type: string; data: Record<string, unknown> };
type Ref = { segmentId?: unknown; segmentRef?: unknown };

/** The nodes with every reference to a segment put through `change`. */
export function mapSegmentRefs<N extends Node>(nodes: readonly N[], change: (ref: Ref) => Ref): N[] {
  const swap = <T extends object>(holder: T): T => {
    const { segmentId, segmentRef, ...rest } = holder as T & Ref;
    return { ...rest, ...change({ ...(segmentId === undefined ? {} : { segmentId }), ...(segmentRef === undefined ? {} : { segmentRef }) }) } as T;
  };
  const inGroup = (group: ConditionGroup): ConditionGroup => ({
    ...group,
    rules: group.rules.map((rule: ConditionRule | ConditionGroup) => {
      if (!rule || typeof rule !== "object") return rule;
      if (isConditionGroup(rule)) return Array.isArray(rule.rules) ? inGroup(rule) : rule;
      return rule.source === "segment" ? swap(rule) : rule;
    }),
  });
  return nodes.map((node) => {
    if (node.type === "trigger" && isSegmentEvent(node.data?.event)) return { ...node, data: swap(node.data) };
    const conditions = node.type === "condition" ? (node.data?.conditions as ConditionGroup | undefined) : undefined;
    return conditions && Array.isArray(conditions.rules) ? { ...node, data: { ...node.data, conditions: inGroup(conditions) } } : node;
  });
}

function refsOf(nodes: readonly Node[]): Ref[] {
  const refs: Ref[] = [];
  mapSegmentRefs(nodes, (ref) => {
    refs.push(ref);
    return ref;
  });
  return refs;
}

/** Ids of the segments the steps refer to. */
export function segmentIdsOf(nodes: readonly Node[]): number[] {
  return [...new Set(refsOf(nodes).flatMap(({ segmentId }) => (typeof segmentId === "number" ? [segmentId] : [])))];
}

/** What an automation does with a segment: starts when someone enters or leaves it, or asks in a condition. */
export type SegmentRole = "entered" | "exited" | "condition";

/** An automation that uses the segment, in its draft or in the version its runs follow. */
export interface SegmentUse {
  workflowId: number;
  name: string;
  status: WorkflowStatus;
  roles: SegmentRole[];
}

const roleOf = ({ type, data }: Node): SegmentRole =>
  type !== "trigger" ? "condition" : data.event === "segment_entered" ? "entered" : "exited";

export function segmentUses(workflows: readonly WorkflowSteps[], segmentId: number): SegmentUse[] {
  return workflows.flatMap(({ id, name, status, draft, live }) => {
    const nodes = [...(live?.nodes ?? []), ...draft.nodes].filter((node) => segmentIdsOf([node]).includes(segmentId));
    return nodes.length > 0 ? [{ workflowId: id, name, status, roles: [...new Set(nodes.map(roleOf))] }] : [];
  });
}

/** Names of the segments an export's steps refer to. */
export function exportSegmentRefs(exp: { nodes: readonly Node[] }): string[] {
  return [...new Set(refsOf(exp.nodes).flatMap(({ segmentRef }) => (typeof segmentRef === "string" && segmentRef !== "" ? [segmentRef] : [])))];
}
