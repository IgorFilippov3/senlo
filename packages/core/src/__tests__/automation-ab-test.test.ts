import { describe, expect, it, vi } from "vitest";
import type { Contact, WorkflowEdge, WorkflowNode } from "../domain";
import type { Logger } from "../logger";
import { AutomationService } from "../services/automationService";
import { abBucket, evenAbWeights, pickAbVariant, validateAbTestStep } from "../workflow-ab";
import { validateWorkflowGraph } from "../workflow-graph";
import { buildWorkflowExport, exportEmailRefs, instantiateWorkflowExport } from "../workflow-export";
import { fakeExecutions } from "./fakes/executions";

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const variants = [
  { id: "A", weight: 50, triggerId: "5" },
  { id: "B", weight: 50, triggerId: "6", subject: "Your first project" },
];

describe("A/B variants", () => {
  it("gives a contact the same variant every time, by weight", () => {
    expect(pickAbVariant(variants, 3, "ab")).toEqual(pickAbVariant(variants, 3, "ab"));
    expect(abBucket(3, "ab")).toBeGreaterThanOrEqual(0);
    expect(abBucket(3, "ab")).toBeLessThan(100);

    const counts = { A: 0, B: 0 } as Record<string, number>;
    for (let contactId = 1; contactId <= 4000; contactId++) counts[pickAbVariant(variants, contactId, "ab")!.id]++;
    expect(counts.A / 4000).toBeGreaterThan(0.45);
    expect(counts.A / 4000).toBeLessThan(0.55);

    const skewed = [
      { id: "A", weight: 90, triggerId: "5" },
      { id: "B", weight: 10, triggerId: "6" },
    ];
    let b = 0;
    for (let contactId = 1; contactId <= 4000; contactId++) if (pickAbVariant(skewed, contactId, "ab")!.id === "B") b++;
    expect(b / 4000).toBeGreaterThan(0.07);
    expect(b / 4000).toBeLessThan(0.13);
  });

  it("gives everyone the winner once there is one, and never a variant with weight 0", () => {
    for (let contactId = 1; contactId <= 200; contactId++) expect(pickAbVariant(variants, contactId, "ab", "B")!.id).toBe("B");
    const off = [
      { id: "A", weight: 100, triggerId: "5" },
      { id: "B", weight: 0, triggerId: "6" },
    ];
    for (let contactId = 1; contactId <= 200; contactId++) expect(pickAbVariant(off, contactId, "ab")!.id).toBe("A");
    expect(pickAbVariant([], 1, "ab")).toBeNull();
  });

  it("splits evenly and checks the step", () => {
    expect(evenAbWeights(2)).toEqual([50, 50]);
    expect(evenAbWeights(3)).toEqual([34, 33, 33]);
    expect(evenAbWeights(4)).toEqual([25, 25, 25, 25]);

    expect(validateAbTestStep({ variants })).toEqual([]);
    expect(validateAbTestStep({ variants: [variants[0]] })).toEqual(["An A/B test needs 2 to 4 variants."]);
    expect(validateAbTestStep({ variants: [{ ...variants[0], weight: 60 }, variants[1]] })).toContain(
      "An A/B test's weights must add up to 100%.",
    );
    expect(validateAbTestStep({ variants: [variants[0], { id: "C", weight: 50, triggerId: "6" }] })).toContain(
      "An A/B test's variants are A, B, in that order.",
    );
    expect(validateAbTestStep({ variants: [variants[0], { id: "B", weight: 50 }] })).toContain(
      "Choose the email for every variant of an A/B test.",
    );
  });

  it("is a step of the graph: one way out, checked before going live", () => {
    const nodes = [
      { id: "t", type: "trigger", data: { event: "signed_up" } },
      { id: "ab", type: "ab_test", data: { variants: [variants[0], { id: "B", weight: 50 }] } },
    ];
    const edges = [{ id: "e", source: "t", target: "ab" }];
    const check = validateWorkflowGraph(nodes, edges);
    expect(check.valid).toBe(false);
    expect(!check.valid && check.reasons).toContain("Choose the email for every variant of an A/B test.");
    expect(validateWorkflowGraph([nodes[0], { ...nodes[1], data: { variants } }], edges)).toEqual({ valid: true });
  });

  it("exports each variant's email by its trigger's name and imports it back", () => {
    const graph = {
      nodes: [
        { id: "t", type: "trigger", data: { event: "signed_up" } },
        { id: "ab", type: "ab_test", data: { variants } },
      ],
      edges: [{ id: "e", sourceNodeId: "t", targetNodeId: "ab", sourceHandle: null }],
    };
    const names: Record<number, string> = { 5: "Welcome", 6: "Welcome short" };
    const exp = buildWorkflowExport({ name: "W" }, graph as never, (id) => names[id] ?? null);
    const exported = exp.nodes.find((n) => n.id === "ab")!.data.variants as Array<Record<string, unknown>>;
    expect(exported).toEqual([
      { id: "A", weight: 50, emailRef: "Welcome" },
      { id: "B", weight: 50, subject: "Your first project", emailRef: "Welcome short" },
    ]);
    expect(exportEmailRefs(exp)).toEqual(["Welcome", "Welcome short"]);

    const imported = instantiateWorkflowExport(exp, new Map([["Welcome", 15], ["Welcome short", null]]), (id) => `new-${id}`);
    expect(imported.nodes.find((n) => n.type === "ab_test")!.data.variants).toEqual([
      { id: "A", weight: 50, triggerId: "15" },
      { id: "B", weight: 50, subject: "Your first project" },
    ]);
  });
});

const contact = { id: 3, projectId: 1, email: "ann@x.io", name: "Ann", meta: {} } as unknown as Contact;

function setup(data: Record<string, unknown> = { variants }) {
  const nodes: Omit<WorkflowNode, "workflowId">[] = [
    { id: "t", type: "trigger", data: { event: "signed_up" } },
    { id: "ab", type: "ab_test", data },
  ];
  const edges: Omit<WorkflowEdge, "workflowId">[] = [{ id: "e0", sourceNodeId: "t", targetNodeId: "ab", sourceHandle: null }];
  const { repo: executions, abTests, seed } = fakeExecutions();
  const workflow = { id: 10, projectId: 1, status: "ACTIVE", activeVersionId: 7 };
  const workflows = {
    findById: async () => workflow,
    getVersion: async (id: number) =>
      id === 7 ? { id: 7, workflowId: 10, version: 1, graph: { nodes, edges }, settings: {}, createdAt: new Date() } : null,
  };
  const trigger = { sendTriggeredEmail: vi.fn(async () => ({ success: true, logId: 41 })) };
  const service = new AutomationService(
    workflows as never,
    executions as never,
    { findById: async () => contact } as never,
    { record: async () => null } as never,
    { add: vi.fn(async () => ({})) } as never,
    trigger as never,
    silent,
  );
  return { service, executions, abTests, seed, trigger };
}

describe("the A/B test step", () => {
  it("sends the contact's variant with its email and subject, and starts the test", async () => {
    const { service, trigger, abTests } = setup();
    const run = await service.triggerWorkflow({ workflowId: 10, contactId: 3, projectId: 1, event: { name: "signed_up", payload: {} } });
    await service.processStep(run!.id, "ab", "https://app.test");

    const expected = pickAbVariant(variants, 3, "ab")!;
    expect(trigger.sendTriggeredEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignId: Number(expected.triggerId),
        workflowNodeId: "ab",
        workflowVariant: expected.id,
        ...(expected.subject ? { subject: expected.subject } : {}),
      }),
    );
    expect(abTests.get("10:ab")).toMatchObject({ workflowId: 10, nodeId: "ab", winner: null });
  });

  it("sends the winner once there is one", async () => {
    const { service, trigger, executions } = setup();
    const loser = pickAbVariant(variants, 3, "ab")!.id === "A" ? "B" : "A";
    await executions.setAbTestWinner(10, "ab", loser);
    const run = await service.triggerWorkflow({ workflowId: 10, contactId: 3, projectId: 1, event: { name: "signed_up", payload: {} } });
    await service.processStep(run!.id, "ab", "https://app.test");
    expect(trigger.sendTriggeredEmail).toHaveBeenCalledWith(expect.objectContaining({ workflowVariant: loser }));
  });

  it("a test run sends a variant but does not start the test", async () => {
    const { service, trigger, abTests, seed } = setup();
    seed({ id: 50, workflowId: 10, contactId: 3, isTest: true, currentNodeId: "ab", versionId: 7 });
    await service.processStep(50, "ab", "https://app.test");
    expect(trigger.sendTriggeredEmail).toHaveBeenCalledWith(expect.objectContaining({ test: true, workflowNodeId: "ab" }));
    expect(abTests.size).toBe(0);
  });
});
