import { describe, expect, it } from "vitest";
import type { Node } from "@xyflow/react";
import { abTestToEmail, emailToAbTest } from "./graphOps";
import { AB_CARD_GAP, AB_CARD_WIDTH, AB_PADDING, STEP_WIDTH, abTestWidth, layoutWorkflow } from "../layout/layoutWorkflow";
import { STEP_META } from "../components/nodes/stepMeta";

describe("A/B test step in the builder", () => {
  it("turns a Send email step into a test and back", () => {
    const ab = emailToAbTest({ triggerId: "5", label: "Welcome", onError: "continue" });
    expect(ab).toEqual({
      label: "Welcome",
      onError: "continue",
      variants: [
        { id: "A", weight: 50, triggerId: "5" },
        { id: "B", weight: 50, triggerId: "5" },
      ],
    });
    const variants = [
      { id: "A", weight: 50, triggerId: "5", subject: "Hi" },
      { id: "B", weight: 50, triggerId: "6" },
    ];
    expect(abTestToEmail({ label: "Welcome", variants })).toEqual({ label: "Welcome", triggerId: "5" });
    expect(abTestToEmail({ variants }, "B")).toEqual({ triggerId: "6" });
    expect(abTestToEmail({ variants }, "Z")).toEqual({ triggerId: "5" });
  });

  it("is as wide as its variants and widens its column", () => {
    expect(abTestWidth(2)).toBe(AB_PADDING * 2 + 2 * AB_CARD_WIDTH + AB_CARD_GAP);
    expect(abTestWidth(4)).toBeGreaterThan(abTestWidth(3));
    const nodes: Node[] = [
      { id: "t", type: "trigger", data: { event: "x" }, position: { x: 0, y: 0 } },
      { id: "ab", type: "ab_test", data: { variants: [{ id: "A" }, { id: "B" }, { id: "C" }] }, position: { x: 0, y: 0 } },
    ];
    const layout = layoutWorkflow(nodes, [{ id: "e", source: "t", target: "ab" }]);
    const abNode = layout.nodes.find((n) => n.id === "ab")!;
    const trigger = layout.nodes.find((n) => n.id === "t")!;
    expect(abNode.width).toBe(abTestWidth(3));
    // Centered under the trigger.
    expect(abNode.position.x + abNode.width! / 2).toBe(trigger.position.x + STEP_WIDTH / 2);
  });

  it("describes itself on the card", () => {
    const summary = (data: Record<string, unknown>) => STEP_META.ab_test.summary(data, { triggers: [] });
    expect(summary({ variants: [{ id: "A", triggerId: "5" }, { id: "B" }] })).toEqual({
      text: "Choose an email for every variant",
      incomplete: true,
    });
    expect(summary({ variants: [{ id: "A", triggerId: "5" }, { id: "B", triggerId: "6" }] })).toEqual({ text: "2 variants" });
  });
});
