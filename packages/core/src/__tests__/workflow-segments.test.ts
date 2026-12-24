// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { registryEvents } from "../event-registry";
import { triggerAccepts, validateConditionGroup } from "../workflow-conditions";
import { automationEvents } from "../workflow-connect";
import { stoppedEventOf } from "../workflow-events";
import { buildWorkflowExport, instantiateWorkflowExport } from "../workflow-export";
import { validateWorkflowGraph } from "../workflow-graph";
import { exportSegmentRefs, segmentIdsOf } from "../workflow-segments";

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, data });
const nodes = [
  node("t", "trigger", { event: "segment_entered", segmentId: 5 }),
  node("c", "condition", {
    mode: "rules",
    conditions: { op: "and", rules: [{ op: "or", rules: [{ source: "segment", segmentId: 6, in: false }, { source: "contact", path: "plan", operator: "exists" }] }] },
  }),
];
const contact = { email: "ann@x.io" };

describe("segments in an automation", () => {
  it("are found in the trigger and in nested rules", () => {
    expect(segmentIdsOf(nodes)).toEqual([5, 6]);
    expect(segmentIdsOf([node("t", "trigger", { event: "signed_up", segmentId: 5 })])).toEqual([]);
  });

  it("travel by name and come back as the ids of the other workspace", () => {
    const names: Record<number, string> = { 5: "Paying", 6: "Idle" };
    const exp = buildWorkflowExport({ name: "W" }, { nodes, edges: [] }, () => null, (id) => names[id]);
    expect(JSON.stringify(exp)).not.toContain("segmentId");
    expect(exportSegmentRefs(exp)).toEqual(["Paying", "Idle"]);
    let n = 0;
    const graph = instantiateWorkflowExport(exp, new Map(), () => `n${++n}`, new Map([["Paying", 50]]));
    expect(segmentIdsOf(graph.nodes)).toEqual([50]);
    expect(graph.nodes[0].data).toEqual({ event: "segment_entered", segmentId: 50 });
  });

  it("start only on their own segment", () => {
    const event = (segment_id: number) => ({ name: "segment_entered", payload: { segment_id } });
    expect(triggerAccepts(nodes[0].data, event(5), contact)).toBe(true);
    expect(triggerAccepts(nodes[0].data, event(6), contact)).toBe(false);
  });

  it("must be chosen before going live", () => {
    const reasons = (data: Record<string, unknown>) => {
      const check = validateWorkflowGraph([node("t", "trigger", data), node("e", "exit")], [{ source: "t", target: "e" }]);
      return check.valid ? [] : check.reasons;
    };
    expect(reasons({ event: "segment_exited" }).join()).toContain("Choose the segment");
    expect(reasons({ event: "segment_exited", segmentId: 5 })).toEqual([]);
    expect(reasons({ event: "event_stopped", stoppedEvent: "logged_in" }).join()).toContain("stop doing");
    expect(reasons({ event: "event_stopped", stoppedEvent: "logged_in", days: 14 })).toEqual([]);
    expect(validateConditionGroup({ op: "and", rules: [{ source: "segment", segmentId: 0, in: true }] }, "condition")).toHaveLength(1);
    expect(validateConditionGroup({ op: "and", rules: [{ source: "segment", segmentId: 5, in: true }] }, "segment")).toHaveLength(1);
  });
});

describe("an event that stopped", () => {
  it("is read from the trigger, when it is all there", () => {
    expect(stoppedEventOf({ event: "event_stopped", stoppedEvent: "logged_in", days: 14 })).toEqual({ event: "logged_in", days: 14 });
    for (const data of [
      { event: "logged_in", stoppedEvent: "logged_in", days: 14 },
      { event: "event_stopped", stoppedEvent: "segment_entered", days: 14 },
      { event: "event_stopped", stoppedEvent: "logged_in", days: 0 },
      { event: "event_stopped", days: 14 },
    ]) {
      expect(stoppedEventOf(data)).toBeNull();
    }
  });

  it("is what the app has to send, not the trigger's own name", () => {
    const stopped = [node("t", "trigger", { event: "event_stopped", stoppedEvent: "logged_in", days: 14 })];
    expect(automationEvents({ nodes: stopped, edges: [] }, { goal: { event: "logged_in" } })).toEqual([
      { name: "logged_in", system: false, roles: ["stopped", "goal"] },
    ]);
    expect(automationEvents({ nodes, edges: [] }, {})).toEqual([]);
  });

  it("Senlo's own pulls are not on the Events page", () => {
    const activity = [{ name: "segment_entered", lastSeenAt: new Date(), last7Days: 1, last30Days: 1 }];
    const events = registryEvents({ definitions: [], activity: activity as never, uses: new Map(), retentionDays: null });
    expect(events.map((e) => e.name)).not.toContain("segment_entered");
  });
});
