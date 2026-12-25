import { describe, it, expect, vi } from "vitest";
import { WorkflowService } from "../services/workflowService";
import { FormValidationError, LimitReachedError, NotFoundError, NotPublishableError, ValidationError } from "../errors";
import { principalFromApiKey } from "../api-principal";
import type { Campaign, EventDefinition, Project, Workflow, WorkflowGraphSnapshot, WorkflowVersion } from "../domain";
import type { EmailTemplate } from "../emailTemplate";
import type { WorkflowSteps } from "../ports";

const projects = {
  findById: async (id: number) =>
    ({ 1: { id: 1, userId: "alice" }, 2: { id: 2, userId: "bob" } } as Record<number, Partial<Project>>)[id] as Project ?? null,
};
const campaignRows = {
  100: { id: 100, projectId: 1, name: "Welcome email", type: "TRIGGERED" },
  101: { id: 101, projectId: 1, name: "Reminder", type: "TRIGGERED" },
  102: { id: 102, projectId: 1, name: "welcome", type: "TRIGGERED" },
  200: { id: 200, projectId: 2, name: "Welcome email", type: "TRIGGERED" },
  107: { id: 107, projectId: 1, name: "Win-back 2: Offer by reason", type: "TRIGGERED", templateId: 199, localeTemplates: { de: 299 } },
} as Record<number, Partial<Campaign>>;
const campaigns = {
  findById: async (id: number) => (campaignRows[id] as Campaign) ?? null,
  findByProject: async (projectId: number) =>
    Object.values(campaignRows).filter((c) => c.projectId === projectId) as Campaign[],
};

function fakes(graph: { nodes?: any[]; edges?: any[] } = {}, domains?: string[]) {
  const rows = new Map<number, Workflow>([
    [10, { id: 10, projectId: 1, name: "w", status: "DRAFT", createdAt: new Date(), updatedAt: new Date() }],
    [20, { id: 20, projectId: 2, name: "w", status: "DRAFT", createdAt: new Date(), updatedAt: new Date() }],
  ]);
  const workflows = {
    findById: async (id: number) => rows.get(id) ?? null,
    findByProject: async (pid: number) => [...rows.values()].filter((w) => w.projectId === pid),
    findPageByProject: async (pid: number, limit: number, beforeId: number | null) =>
      [...rows.values()]
        .filter((w) => w.projectId === pid && (beforeId === null || w.id < beforeId))
        .sort((a, b) => b.id - a.id)
        .slice(0, limit),
    countByProject: vi.fn(async (pid: number) => [...rows.values()].filter((w) => w.projectId === pid).length),
    create: vi.fn(async (d: any) => {
      const w = { ...d, id: 30, createdAt: new Date(), updatedAt: new Date() } as Workflow;
      rows.set(30, w);
      return w;
    }),
    createPlanItem: async () => null,
    update: vi.fn(async (id: number, d: Partial<Workflow>) => {
      if (!rows.has(id)) return null;
      const w = { ...rows.get(id)!, ...d };
      rows.set(id, w);
      return w;
    }),
    delete: vi.fn(async (id: number) => { rows.delete(id); }),
    getNodes: async () => graph.nodes ?? [],
    getEdges: async () => graph.edges ?? [],
    saveGraph: vi.fn(async () => {}),
    publishVersion: vi.fn(async (workflowId: number, g: WorkflowGraphSnapshot) => {
      const v: WorkflowVersion = { id: versions.length + 1, workflowId, version: versions.length + 1, graph: g, settings: {}, createdAt: new Date() };
      versions.push(v);
      const w = rows.get(workflowId);
      if (w) rows.set(workflowId, { ...w, activeVersionId: v.id });
      return v;
    }),
    getVersion: async (id: number) => versions.find((v) => v.id === id) ?? null,
    createTestVersion: vi.fn(async (workflowId: number, g: WorkflowGraphSnapshot) => {
      const v: WorkflowVersion = { id: versions.length + 1, workflowId, version: -1, graph: g, settings: {}, isTest: true, createdAt: new Date() };
      versions.push(v);
      return v;
    }),
    // A stand-in cipher: reversible, and visibly not the clear value.
    sealSecret: vi.fn(async (value: string) => `sealed:${value}`),
    openSecret: vi.fn(async (token: string) => (token.startsWith("sealed:") ? token.slice(7) : null)),
    findActiveByTrigger: async () => [],
    findIdleByTrigger: async () => [],
    findStepsByProject: vi.fn(async (_projectId: number): Promise<WorkflowSteps[]> => []),
    findLiveStopped: async () => [],
    markStoppedChecked: vi.fn(async (_id: number, _at: Date) => {}),
  };
  /** Project 1 has one segment. */
  const segments = { findByProject: vi.fn(async (projectId: number) => (projectId === 1 ? [{ id: 5, name: "Paying" } as never] : [])) };
  const versions: WorkflowVersion[] = [];
  const contactEvents = {
    payloadKeys: vi.fn(async (_projectId: number, name: string, _sample: number) => (name === "trial_started" ? ["plan", "trial_ends_at"] : [])),
    eventStats: vi.fn(async (_projectId: number, o: { names?: string[]; limit: number }) =>
      [
        { name: "trial_started", count: 3, lastSeenAt: new Date("2026-12-01T00:00:00Z") },
        { name: "invoice.paid", count: 1, lastSeenAt: new Date("2026-11-30T00:00:00Z") },
        { name: "contact_added", count: 9, lastSeenAt: new Date("2026-11-29T00:00:00Z") },
      ]
        .filter((e) => !o.names || o.names.includes(e.name))
        .slice(0, o.limit),
    ),
  };
  const definitions: EventDefinition[] = [];
  const eventDefinitions = {
    findByProject: async (projectId: number) => definitions.filter((d) => d.projectId === projectId),
    findByName: async (projectId: number, name: string) => definitions.find((d) => d.projectId === projectId && d.name === name) ?? null,
  };
  const contacts = {
    attributeKeys: vi.fn(async (_projectId: number, _sample: number) => ["company", "plan"]),
    anyWithPhone: vi.fn(async (_projectId: number) => true),
  };
  const templates = { findById: vi.fn(async (_id: number) => null as EmailTemplate | null) };
  return {
    service: new WorkflowService(
      { workflows, projects, campaigns, contactEvents, eventDefinitions, contacts, templates, segments },
      undefined,
      undefined,
      domains ? { verifiedDomains: async () => domains } : null,
    ),
    templates,
    workflows,
    contactEvents,
    definitions,
    contacts,
    rows,
    versions,
  };
}

const trigger = { id: "t1", type: "trigger", data: { event: "contact_added" }, position: { x: 1.4, y: 2.6 } };

describe("WorkflowService", () => {
  it("scopes list, get, status and delete to the user's project", async () => {
    const { service } = fakes();
    expect((await service.listForProject("alice", 1)).map((w) => w.id)).toEqual([10]);
    await expect(service.listForProject("alice", 2)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.getGraph("alice", 20)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.setStatus("alice", 20, "ACTIVE")).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.delete("alice", 20)).rejects.toBeInstanceOf(NotFoundError);
    expect((await service.getGraph("alice", 10)).workflow.id).toBe(10);
  });

  it("refuses to activate a saved graph the builder would not let go live", async () => {
    const { service, workflows } = fakes({ nodes: [] });
    const e = await service.setStatus("alice", 10, "ACTIVE").catch((x) => x);
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.details.reasons).toContain("Add a trigger before going live.");
    expect(workflows.update).not.toHaveBeenCalled();
    // Pausing or drafting never needs a valid graph.
    await service.setStatus("alice", 10, "PAUSED");
    expect(workflows.update).toHaveBeenCalledWith(10, { status: "PAUSED" });
  });

  it("activates a valid saved graph", async () => {
    const { service, workflows } = fakes({
      nodes: [
        { id: "t", type: "trigger", data: { event: "trial_started" } },
        { id: "x", type: "exit", data: {} },
      ],
      edges: [{ id: "e", sourceNodeId: "t", targetNodeId: "x", sourceHandle: null }],
    });
    expect((await service.setStatus("alice", 10, "ACTIVE")).status).toBe("ACTIVE");
    expect(workflows.update).toHaveBeenCalledWith(10, { status: "ACTIVE" });
  });

  it("refuses to activate a trigger without an event or with a malformed one", async () => {
    for (const [data, reason] of [
      [{}, "Choose the event that starts the automation."],
      [{ event: "" }, "Choose the event that starts the automation."],
      [{ event: "Trial Started" }, '"Trial Started" is not a valid event name.'],
      [{ event: "trial_ending", provider: "paddle" }, 'Paddle does not send "trial_ending".'],
    ] as const) {
      const { service, workflows } = fakes({ nodes: [{ id: "t", type: "trigger", data }] });
      const e = await service.setStatus("alice", 10, "ACTIVE").catch((x) => x);
      expect(e.details.reasons).toContain(reason);
      expect(workflows.update).not.toHaveBeenCalled();
    }
  });

  it("saves a draft trigger without an event, refuses a malformed name or tag", async () => {
    const { service, workflows } = fakes();
    await service.saveGraph("alice", 10, { nodes: [{ id: "t1", type: "trigger", data: { event: "" } }], edges: [] });
    await service.saveGraph("alice", 10, { nodes: [{ id: "t1", type: "trigger", data: { event: "invoice.paid" } }], edges: [] });
    await service.saveGraph("alice", 10, { nodes: [{ id: "t1", type: "trigger", data: { event: "trial_ending", provider: "stripe" } }], edges: [] });
    expect(workflows.saveGraph).toHaveBeenCalledTimes(3);

    for (const data of [
      { event: "Bad Name" },
      { event: 5 },
      { event: "tag_added", tag: 5 },
      { event: "trial_ending", provider: "paddle" },
      { event: "payment_failed", provider: "gumroad" },
    ]) {
      const e = await service.saveGraph("alice", 10, { nodes: [{ id: "t1", type: "trigger", data }], edges: [] }).catch((x) => x);
      expect(e, JSON.stringify(data)).toBeInstanceOf(FormValidationError);
      expect(e.fieldErrors.t1).toBeDefined();
    }
    expect(workflows.saveGraph).toHaveBeenCalledTimes(3);
  });

  it("suggests contact attributes and the payload keys of the trigger's event", async () => {
    const { service, contactEvents } = fakes();
    expect(await service.fieldSuggestions("alice", 1, "trial_started")).toEqual({
      contact: ["company", "plan"],
      event: ["plan", "trial_ends_at"],
    });
    expect(contactEvents.payloadKeys).toHaveBeenCalledWith(1, "trial_started", 500);
    expect(await service.fieldSuggestions("alice", 1, null)).toEqual({ contact: ["company", "plan"], event: [] });
    expect(await service.fieldSuggestions("alice", 1, "Bad Name")).toMatchObject({ event: [] });
    await expect(service.fieldSuggestions("alice", 2, "x")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("knows a described event's fields before the first one comes, in the rule builder and on the Connect tab", async () => {
    const { service, definitions } = fakes({
      nodes: [
        { id: "t", type: "trigger", data: { event: "trial_started" } },
        { id: "w", type: "wait_event", data: { event: "paid", filters: { op: "and", rules: [{ source: "event", path: "coupon", operator: "exists" }] } } },
      ],
    });
    const describe = (name: string, fields: string[], lastSeenAt: Date | null = null) =>
      definitions.push({
        id: definitions.length + 1,
        projectId: 1,
        name,
        source: "server",
        description: null,
        fields: fields.map((f) => ({ name: f, type: "string" as const })),
        lastSeenAt,
        createdAt: new Date(),
      });
    describe("trial_started", ["seats", "plan"]);
    describe("paid", ["amount"], new Date("2026-10-01T00:00:00Z"));

    // Described first, then what came besides.
    expect((await service.fieldSuggestions("alice", 1, "trial_started")).event).toEqual(["seats", "plan", "trial_ends_at"]);
    expect((await service.fieldSuggestions("alice", 1, "paid")).event).toEqual(["amount"]);

    expect(await service.connectInfo("alice", 10)).toMatchObject([
      { name: "trial_started", fields: ["seats", "plan"], lastSeenAt: new Date("2026-12-01T00:00:00Z") },
      // Not in the log any more: the description has the date. The automation also reads `coupon`.
      { name: "paid", fields: ["amount", "coupon"], lastSeenAt: new Date("2026-10-01T00:00:00Z") },
    ]);
  });

  it("tells the Connect tab which events the automation needs, their fields and when they last came", async () => {
    const { service, contactEvents } = fakes({
      nodes: [
        { id: "t", type: "trigger", data: { event: "trial_started" } },
        { id: "w", type: "wait_event", data: { event: "project_created" } },
      ],
    });
    expect(await service.connectInfo("alice", 10)).toEqual([
      { name: "trial_started", system: false, roles: ["trigger"], fields: ["plan", "trial_ends_at"], lastSeenAt: new Date("2026-12-01T00:00:00Z") },
      { name: "project_created", system: false, roles: ["wait"], fields: [], lastSeenAt: null },
    ]);
    expect(contactEvents.eventStats).toHaveBeenCalledWith(1, { names: ["trial_started", "project_created"], limit: 2 });
    await expect(service.connectInfo("alice", 20)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("collects the fields automations read from an event, in the live version and the draft", async () => {
    const { service, workflows, templates } = fakes();
    const start = (event: string, rulePath: string) => ({
      nodes: [
        {
          id: "t",
          type: "trigger",
          data: { event, filters: { match: "all", rules: [{ source: "event", path: rulePath, op: "equals", value: "x" }] } },
        },
      ],
      settings: {},
    });
    const email = { id: "m", type: "action", data: { triggerId: 107 } };
    templates.findById.mockResolvedValue({ id: 199, projectId: 1, designJson: null, html: "Ends {{event.ends_at}}" } as unknown as EmailTemplate);
    const live = start("trial_started", "plan");
    workflows.findStepsByProject.mockResolvedValue([
      { id: 10, name: "a", status: "ACTIVE", live: { ...live, nodes: [...live.nodes, email] }, draft: start("trial_started", "seats") },
      { id: 11, name: "b", status: "DRAFT", live: null, draft: start("paid", "amount") },
    ]);

    expect(await service.eventFieldsRead("alice", 1, "trial_started")).toEqual(["ends_at", "plan", "seats"]);
    expect(await service.eventFieldsRead("alice", 1, "nope")).toEqual([]);
    await expect(service.eventFieldsRead("alice", 2, "paid")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("asks the event log nothing for an automation with no event yet", async () => {
    const { service, contactEvents } = fakes({ nodes: [{ id: "t", type: "trigger", data: { event: "" } }] });
    expect(await service.connectInfo("alice", 10)).toEqual([]);
    expect(contactEvents.eventStats).not.toHaveBeenCalled();
  });

  it("creates a draft whose trigger is still to be chosen", async () => {
    const { service, workflows } = fakes();
    await expect(service.create("alice", 1, { name: " " })).rejects.toBeInstanceOf(FormValidationError);
    const w = await service.create("alice", 1, { name: " Welcome " });
    expect(w).toMatchObject({ id: 30, projectId: 1, name: "Welcome", status: "DRAFT" });
    expect(workflows.saveGraph).toHaveBeenCalledWith(30, [expect.objectContaining({ type: "trigger", data: { event: "" } })], []);
  });

  it("creates a draft that starts on a segment of the project, and on no other", async () => {
    const { service, workflows } = fakes();
    await service.create("alice", 1, { name: "Entered Paying", segmentId: 5 });
    expect(workflows.saveGraph).toHaveBeenCalledWith(30, [expect.objectContaining({ type: "trigger", data: { event: "segment_entered", segmentId: 5 } })], []);
    workflows.create.mockClear();
    await expect(service.create("alice", 1, { name: "x", segmentId: 6 })).rejects.toBeInstanceOf(NotFoundError);
    expect(workflows.create).not.toHaveBeenCalled();
  });

  it("rejects a malformed graph, dangling edges and duplicate ids", async () => {
    const { service, workflows } = fakes();
    await expect(service.saveGraph("alice", 10, { nodes: [{ id: "x" }], edges: [] })).rejects.toBeInstanceOf(FormValidationError);
    await expect(service.saveGraph("alice", 10, { nodes: [trigger], edges: [{ id: "e", source: "t1", target: "ghost" }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.saveGraph("alice", 10, { nodes: [trigger, trigger], edges: [] })).rejects.toBeInstanceOf(ValidationError);
    expect(workflows.saveGraph).not.toHaveBeenCalled();
  });

  it("refuses an action node pointing at another project's trigger", async () => {
    const { service, workflows } = fakes();
    const action = { id: "a1", type: "action", data: { triggerId: "200" }, position: { x: 0, y: 0 } };
    const e = await service.saveGraph("alice", 10, { nodes: [trigger, action], edges: [] }).catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors).toEqual({ a1: ["Trigger not found in this workspace"] });
    expect(workflows.saveGraph).not.toHaveBeenCalled();
  });

  it("refuses a segment of another workspace, in the trigger and in a condition", async () => {
    const { service, workflows } = fakes();
    const save = (data: Record<string, unknown>, segmentId: number) =>
      service.saveGraph("alice", 10, {
        nodes: [
          { id: "t", type: "trigger", data },
          { id: "c", type: "condition", data: { mode: "rules", conditions: { op: "and", rules: [{ source: "segment", segmentId, in: true }] } } },
        ],
        edges: [],
      });
    await expect(save({ event: "segment_entered", segmentId: 6 }, 5)).rejects.toMatchObject({ fieldErrors: { t: [expect.stringContaining("Segment")] } });
    await expect(save({ event: "segment_entered", segmentId: 5 }, 6)).rejects.toMatchObject({ fieldErrors: { c: [expect.stringContaining("Segment")] } });
    expect(workflows.saveGraph).not.toHaveBeenCalled();
    await save({ event: "segment_entered", segmentId: 5 }, 5);
    expect(workflows.saveGraph).toHaveBeenCalled();
  });

  it("counts silence from going live, and again from every resume", async () => {
    const { service, workflows } = fakes({
      nodes: [{ id: "t", type: "trigger", data: { event: "event_stopped", stoppedEvent: "logged_in", days: 14 } }, { id: "e", type: "exit", data: {} }],
      edges: [{ id: "t-e", sourceNodeId: "t", targetNodeId: "e" }],
    });
    await service.setStatus("alice", 10, "ACTIVE");
    expect(workflows.markStoppedChecked).toHaveBeenCalledWith(10, expect.any(Date));
    await service.setStatus("alice", 10, "PAUSED");
    workflows.markStoppedChecked.mockClear();
    await service.setStatus("alice", 10, "ACTIVE");
    expect(workflows.markStoppedChecked).toHaveBeenCalledTimes(1);
  });

  it("refuses an A/B test whose variant points at another project's trigger", async () => {
    const { service, workflows } = fakes();
    const ab = {
      id: "ab1",
      type: "ab_test",
      data: { variants: [{ id: "A", weight: 50, triggerId: "100" }, { id: "B", weight: 50, triggerId: "200" }] },
      position: { x: 0, y: 0 },
    };
    const e = await service.saveGraph("alice", 10, { nodes: [trigger, ab], edges: [] }).catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors).toEqual({ ab1: ["Trigger not found in this workspace"] });
    expect(workflows.saveGraph).not.toHaveBeenCalled();
  });

  it("maps the builder's shape to the stored one, dropping positions", async () => {
    const { service, workflows } = fakes();
    const action = { id: "a1", type: "action", data: { triggerId: 100 }, position: { x: 10, y: 20 } };
    const unset = { id: "a2", type: "action", data: {}, position: { x: 0, y: 0 } };
    await service.saveGraph("alice", 10, {
      nodes: [trigger, action, unset],
      edges: [{ id: "e1", source: "t1", target: "a1", sourceHandle: "yes" }, { id: "e2", source: "a1", target: "a2" }],
    });
    expect(workflows.saveGraph).toHaveBeenCalledWith(
      10,
      [
        { id: "t1", type: "trigger", data: { event: "contact_added" } },
        { id: "a1", type: "action", data: { triggerId: 100 } },
        { id: "a2", type: "action", data: {} },
      ],
      [
        { id: "e1", sourceNodeId: "t1", targetNodeId: "a1", sourceHandle: "yes" },
        { id: "e2", sourceNodeId: "a1", targetNodeId: "a2", sourceHandle: null },
      ],
    );
  });

  describe("versions", () => {
    const liveNodes = [
      { id: "t", type: "trigger", data: { event: "trial_started" } },
      { id: "x", type: "exit", data: {} },
    ];
    const liveEdges = [{ id: "e", sourceNodeId: "t", targetNodeId: "x", sourceHandle: null }];
    const builderGraph = {
      nodes: liveNodes,
      edges: [{ id: "e", source: "t", target: "x", sourceHandle: null }],
    };

    it("going live publishes the saved graph as a version", async () => {
      const { service, workflows } = fakes({ nodes: liveNodes, edges: liveEdges });
      await service.setStatus("alice", 10, "ACTIVE");
      // No settings stored: the version gets empty ones.
      expect(workflows.publishVersion).toHaveBeenCalledWith(10, { nodes: liveNodes, edges: liveEdges }, {});
      expect(workflows.update).toHaveBeenCalledWith(10, { status: "ACTIVE" });
    });

    it("pause and resume without changes publishes nothing new", async () => {
      const { service, workflows } = fakes({ nodes: liveNodes, edges: liveEdges });
      await service.setStatus("alice", 10, "ACTIVE");
      await service.setStatus("alice", 10, "PAUSED");
      await service.setStatus("alice", 10, "ACTIVE");
      expect(workflows.publishVersion).toHaveBeenCalledTimes(1);
    });

    it("saving a live workflow publishes a new version; saving a draft does not", async () => {
      const { service, workflows, rows } = fakes();
      await service.saveGraph("alice", 10, builderGraph);
      expect(workflows.publishVersion).not.toHaveBeenCalled();

      rows.set(10, { ...rows.get(10)!, status: "ACTIVE" });
      await service.saveGraph("alice", 10, builderGraph);
      expect(workflows.publishVersion).toHaveBeenCalledTimes(1);
      // Same graph again, keys in another order: no new version.
      await service.saveGraph("alice", 10, {
        nodes: [liveNodes[1], { data: { event: "trial_started" }, type: "trigger", id: "t" }],
        edges: builderGraph.edges,
      });
      expect(workflows.publishVersion).toHaveBeenCalledTimes(1);

      await service.saveGraph("alice", 10, {
        nodes: [{ id: "t", type: "trigger", data: { event: "invoice_failed" } }, liveNodes[1]],
        edges: builderGraph.edges,
      });
      expect(workflows.publishVersion).toHaveBeenCalledTimes(2);
    });

    it("refuses an incomplete graph on a live workflow and saves nothing", async () => {
      const { service, workflows, rows } = fakes();
      rows.set(10, { ...rows.get(10)!, status: "ACTIVE" });
      const e = await service
        .saveGraph("alice", 10, { nodes: [{ id: "t", type: "trigger", data: { event: "x" } }, { id: "c", type: "condition", data: {} }], edges: [{ id: "e", source: "t", target: "c" }] })
        .catch((x) => x);
      expect(e).toBeInstanceOf(ValidationError);
      expect(e.message).toBe("Pause the automation to save an incomplete draft.");
      expect(e.details.reasons).toContain("A Condition is missing a Yes branch.");
      expect(workflows.saveGraph).not.toHaveBeenCalled();
      expect(workflows.publishVersion).not.toHaveBeenCalled();
    });

    it("refuses step types the engine does not know", async () => {
      const { service, workflows } = fakes();
      for (const type of ["action_email", "condition_api", "teleport"]) {
        const e = await service.saveGraph("alice", 10, { nodes: [{ id: "n", type, data: {} }], edges: [] }).catch((x) => x);
        expect(e, type).toBeInstanceOf(FormValidationError);
        expect(e.fieldErrors.n[0]).toContain(type);
      }
      expect(workflows.saveGraph).not.toHaveBeenCalled();
    });
  });

  describe("settings", () => {
    const liveNodes = [
      { id: "t", type: "trigger", data: { event: "payment_failed" } },
      { id: "x", type: "exit", data: {} },
    ];
    const liveEdges = [{ id: "e", sourceNodeId: "t", targetNodeId: "x", sourceHandle: null }];

    it("stores a draft's settings without publishing", async () => {
      const { service, workflows } = fakes({ nodes: liveNodes, edges: liveEdges });
      const settings = { kind: "lifecycle", goal: { event: "payment_succeeded" }, entry: { mode: "once" } };
      expect(await service.updateSettings("alice", 10, settings)).toEqual(settings);
      expect(workflows.update).toHaveBeenCalledWith(10, { settings });
      expect(workflows.publishVersion).not.toHaveBeenCalled();
    });

    it("on a live workflow publishes a version with the saved graph and the new settings", async () => {
      const { service, workflows, rows } = fakes({ nodes: liveNodes, edges: liveEdges });
      await service.setStatus("alice", 10, "ACTIVE");
      rows.set(10, { ...rows.get(10)!, status: "ACTIVE" });

      await service.updateSettings("alice", 10, { goal: { event: "payment_succeeded" } });

      expect(workflows.publishVersion).toHaveBeenLastCalledWith(10, { nodes: liveNodes, edges: liveEdges }, { goal: { event: "payment_succeeded" } });
      expect(workflows.publishVersion).toHaveBeenCalledTimes(2);
    });

    it("refuses malformed settings with the reasons", async () => {
      const { service, workflows } = fakes();
      await expect(service.updateSettings("alice", 10, { kind: "marketing" })).rejects.toBeInstanceOf(FormValidationError);
      await expect(service.updateSettings("alice", 10, { other: 1 })).rejects.toBeInstanceOf(FormValidationError);
      const e = await service.updateSettings("alice", 10, { goal: { event: "Bad Name" } }).catch((x) => x);
      expect(e).toBeInstanceOf(ValidationError);
      expect(e.details.reasons).toEqual(["The goal needs a valid event name."]);
      const f = await service
        .updateSettings("alice", 10, { goal: { event: "paid", filters: { op: "and", rules: [{ source: "history", event: "x", did: true }] } } })
        .catch((x) => x);
      expect(f.details.reasons).toEqual(["Goal filters: A trigger filter can only check the contact or the event."]);
      expect(workflows.update).not.toHaveBeenCalled();
      await expect(service.updateSettings("alice", 20, {})).rejects.toBeInstanceOf(NotFoundError);
    });

    it("go-live checks the stored settings too", async () => {
      const { service, rows } = fakes({ nodes: liveNodes, edges: liveEdges });
      rows.set(10, { ...rows.get(10)!, settings: { goal: { event: "" } } });
      const e = await service.setStatus("alice", 10, "ACTIVE").catch((x) => x);
      expect(e.details.reasons).toContain("The goal needs a valid event name.");
    });
  });
});

describe("HTTP request headers", () => {
  const http = (headers: unknown[]) => ({ id: "h", type: "http_request", data: { url: "https://x.io", headers } });

  it("seals a header value on save and never stores it in clear", async () => {
    const { service, workflows } = fakes();
    await service.saveGraph("alice", 10, {
      nodes: [trigger, http([{ name: "Authorization", value: "Bearer s3cret" }, { name: " ", value: "dropped" }])],
      edges: [{ id: "e", source: "t1", target: "h" }],
    });
    const [, nodes] = workflows.saveGraph.mock.calls[0] as unknown as [number, Array<{ id: string; data: Record<string, unknown> }>];
    expect(nodes.find((n) => n.id === "h")!.data.headers).toEqual([{ name: "Authorization", sealed: "sealed:Bearer s3cret" }]);
    expect(JSON.stringify(nodes)).not.toContain('"value"');
  });

  it("keeps the stored token for an unchanged value or a sealed one sent back", async () => {
    const stored = http([{ name: "A", sealed: "sealed:one" }, { name: "B", sealed: "sealed:two" }]);
    const { service, workflows } = fakes({ nodes: [trigger, stored] });
    await service.saveGraph("alice", 10, {
      nodes: [trigger, http([{ name: "A", value: "one" }, { name: "B", sealed: "sealed:two" }, { name: "C", value: "three" }])],
      edges: [{ id: "e", source: "t1", target: "h" }],
    });
    const [, nodes] = workflows.saveGraph.mock.calls[0] as unknown as [number, Array<{ id: string; data: Record<string, unknown> }>];
    expect(nodes.find((n) => n.id === "h")!.data.headers).toEqual([
      { name: "A", sealed: "sealed:one" },
      { name: "B", sealed: "sealed:two" },
      { name: "C", sealed: "sealed:three" },
    ]);
    expect(workflows.sealSecret).toHaveBeenCalledTimes(1);
  });

  it("keeps a header without a value by name (an imported step); going live asks for it", async () => {
    const { service, workflows } = fakes();
    await service.saveGraph("alice", 10, { nodes: [trigger, http([{ name: "A" }])], edges: [] });
    const [, nodes] = workflows.saveGraph.mock.calls[0] as unknown as [number, Array<{ id: string; data: Record<string, unknown> }>];
    expect(nodes.find((n) => n.id === "h")!.data.headers).toEqual([{ name: "A" }]);
  });

  it("accepts the restart entry mode", async () => {
    const { service, workflows } = fakes();
    await service.updateSettings("alice", 10, { entry: { mode: "restart" } });
    expect(workflows.update).toHaveBeenCalledWith(10, { settings: { entry: { mode: "restart" } } });
  });
});

describe("export and import", () => {
  const nodes = [
    { id: "t", type: "trigger", data: { event: "signed_up" } },
    { id: "m1", type: "action", data: { triggerId: "100", label: "Welcome" } },
    {
      id: "c",
      type: "condition",
      data: { mode: "rules", conditions: { op: "and", rules: [{ source: "email", nodeId: "m1", state: "not_opened" }] } },
    },
    { id: "m2", type: "action", data: { triggerId: "101" } },
    { id: "h", type: "http_request", data: { url: "https://x.io", body: '{"a": "{{steps.m1.x}}"}', headers: [{ name: "X-Key", sealed: "sealed:k" }] } },
  ];
  const edges = [
    { id: "e1", sourceNodeId: "t", targetNodeId: "m1", sourceHandle: null },
    { id: "e2", sourceNodeId: "m1", targetNodeId: "c", sourceHandle: null },
    { id: "e3", sourceNodeId: "c", targetNodeId: "m2", sourceHandle: "yes" },
    { id: "e4", sourceNodeId: "c", targetNodeId: "h", sourceHandle: "no" },
  ];

  it("exports the draft with trigger names instead of ids and header names only", async () => {
    const { service, rows } = fakes({ nodes, edges });
    rows.set(10, { ...rows.get(10)!, name: "Onboarding", settings: { goal: { event: "paid" } } });
    const exp = await service.exportWorkflow("alice", 10);
    expect(exp).toMatchObject({ format: "senlo.workflow", version: 1, name: "Onboarding", settings: { goal: { event: "paid" } } });
    expect(exp.nodes.find((n) => n.id === "m1")!.data).toEqual({ label: "Welcome", emailRef: "Welcome email" });
    expect(exp.nodes.find((n) => n.id === "h")!.data.headers).toEqual([{ name: "X-Key" }]);
    expect(JSON.stringify(exp)).not.toContain("sealed");
    expect(exp.edges[2]).toEqual({ id: "e3", source: "c", target: "m2", sourceHandle: "yes" });
    await expect(service.exportWorkflow("alice", 20)).rejects.toBeInstanceOf(NotFoundError);
    const agent2 = principalFromApiKey({ id: 1, projectId: 2, permissions: ["manage"] }, null);
    await expect(service.exportWorkflow(agent2, 10)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("imports as a new draft: new ids, references followed, emails mapped by name or left empty", async () => {
    const source = fakes({ nodes, edges });
    const exp = await source.service.exportWorkflow("alice", 10);
    exp.nodes.find((n) => n.id === "m2")!.data.emailRef = "Not here";

    const { service, workflows } = fakes();
    const created = await service.importWorkflow("alice", 1, { workflow: exp, name: "Copy" });
    expect(workflows.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 1, name: "Copy", status: "DRAFT" }));

    const [id, saved, savedEdges] = workflows.saveGraph.mock.calls[0] as unknown as [
      number,
      Array<{ id: string; type: string; data: Record<string, any> }>,
      Array<{ id: string; sourceNodeId: string; targetNodeId: string; sourceHandle: string | null }>,
    ];
    expect(id).toBe(created.id);
    const byType = (t: string) => saved.filter((n) => n.type === t);
    const [m1, m2] = byType("action");
    expect(saved.map((n) => n.id)).not.toContain("m1");
    expect(m1.data).toEqual({ label: "Welcome", triggerId: "100" });
    expect(m2.data).toEqual({});
    expect(byType("condition")[0].data.conditions.rules[0].nodeId).toBe(m1.id);
    expect(byType("http_request")[0].data.body).toBe(`{"a": "{{steps.${m1.id}.x}}"}`);
    expect(byType("http_request")[0].data.headers).toEqual([{ name: "X-Key" }]);
    expect(savedEdges.find((e) => e.sourceHandle === "yes")).toMatchObject({ sourceNodeId: byType("condition")[0].id, targetNodeId: m2.id });
  });

  it("through the API every email must resolve; a chosen id must be a trigger of the workspace", async () => {
    const source = fakes({ nodes, edges });
    const exp = await source.service.exportWorkflow("alice", 10);
    exp.nodes.find((n) => n.id === "m2")!.data.emailRef = "Not here";

    const { service, workflows } = fakes();
    const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, null);
    const e = (await service.createFromApi(agent, 1, { workflow: exp }).catch((x: unknown) => x)) as ValidationError;
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.details?.reasons).toEqual(['No trigger named "Not here"']);
    await expect(service.createFromApi(agent, 1, { workflow: exp, emails: { "Not here": 200 } })).rejects.toThrow("Trigger 200 not found");
    expect(workflows.create).not.toHaveBeenCalled();

    expect(await service.createFromApi(agent, 1, { workflow: exp, emails: { "Not here": 101 } }, { dryRun: true })).toMatchObject({
      workflow: null,
    });
    expect(workflows.create).not.toHaveBeenCalled();
    await service.createFromApi(agent, 1, { workflow: exp, emails: { "Not here": 101 } });
    expect(workflows.create).toHaveBeenCalledTimes(1);
  });

  it("refuses a new automation through the API once the project holds the cap; an import from the UI is not limited", async () => {
    const source = fakes({ nodes, edges });
    const exp = await source.service.exportWorkflow("alice", 10);
    exp.nodes.find((n) => n.id === "m2")!.data.emailRef = "Not here";

    const { service, workflows } = fakes();
    workflows.countByProject.mockResolvedValue(100);
    const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, null);
    const error = await service.createFromApi(agent, 1, { workflow: exp, emails: { "Not here": 101 } }).catch((x: unknown) => x);
    expect(error).toBeInstanceOf(LimitReachedError);
    expect(error).toMatchObject({ details: { resource: "automations", limit: 100 } });
    expect(workflows.create).not.toHaveBeenCalled();

    await service.importWorkflow("alice", 1, { workflow: exp });
    expect(workflows.create).toHaveBeenCalledTimes(1);
  });

  it("refuses a file that is not an export", async () => {
    const { service } = fakes();
    await expect(service.importWorkflow("alice", 1, { workflow: { format: "other" } })).rejects.toThrow("Not a Senlo automation export");
    await expect(service.importWorkflow("alice", 2, { workflow: {} })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("publishes through the API with the editor's checks", async () => {
    const live = [
      { id: "t", type: "trigger", data: { event: "signed_up" } },
      { id: "x", type: "exit", data: {} },
    ];
    const { service, workflows } = fakes({ nodes: live, edges: [{ id: "e", sourceNodeId: "t", targetNodeId: "x", sourceHandle: null }] });
    const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, null);
    const other = principalFromApiKey({ id: 2, projectId: 2, permissions: ["manage"] }, null);
    expect(await service.publish(agent, 10)).toMatchObject({ status: "ACTIVE" });
    expect(workflows.update).toHaveBeenCalledWith(10, { status: "ACTIVE" });
    await expect(service.publish(other, 10)).rejects.toBeInstanceOf(NotFoundError);

    expect(await service.pause(agent, 10)).toMatchObject({ status: "PAUSED" });
    await expect(service.pause(agent, 10)).rejects.toBeInstanceOf(ValidationError);

    const empty = fakes({ nodes: [] });
    const e = await empty.service.publish(agent, 10).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NotPublishableError);
  });
});

describe("WorkflowService through API v1", () => {
  const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, "mcp/1.0.0");
  const nodes = [
    { id: "t", type: "trigger", data: { event: "signed_up" } },
    { id: "m1", type: "action", data: { triggerId: "100", label: "Welcome" } },
    { id: "h", type: "http_request", data: { url: "https://x.io", headers: [{ name: "X-Key", sealed: "sealed:k" }] } },
    { id: "x", type: "exit", data: {} },
  ];
  const edges = [
    { id: "e1", sourceNodeId: "t", targetNodeId: "m1", sourceHandle: null },
    { id: "e2", sourceNodeId: "m1", targetNodeId: "h", sourceHandle: null },
    { id: "e3", sourceNodeId: "h", targetNodeId: "x", sourceHandle: null },
  ];
  const saved = (workflows: ReturnType<typeof fakes>["workflows"]) =>
    workflows.saveGraph.mock.calls.at(-1) as unknown as [
      number,
      Array<{ id: string; type: string; data: Record<string, any> }>,
      Array<{ id: string; sourceNodeId: string; targetNodeId: string }>,
    ];

  it("pages the project's workflows", async () => {
    const { service } = fakes();
    expect((await service.listPage(agent, 1, { limit: 10, beforeId: null })).items.map((w) => w.id)).toEqual([10]);
  });

  it("replaces the draft: ids it has are kept, new ones made, header secrets carried over", async () => {
    const { service, workflows, rows } = fakes({ nodes, edges });
    const exp = await service.exportWorkflow(agent, 10);
    exp.name = "Renamed";
    exp.nodes.push({ id: "m2", type: "action", data: { emailRef: "Reminder" } });
    exp.edges.push({ id: "e9", source: "m1", target: "m2", sourceHandle: null });

    const result = await service.replaceFromApi(agent, 10, { workflow: exp });
    const [id, savedNodes, savedEdges] = saved(workflows);
    expect(id).toBe(10);
    expect(savedNodes.map((n) => n.id).slice(0, 4)).toEqual(["t", "m1", "h", "x"]);
    const added = savedNodes[4];
    expect(added.id).not.toBe("m2");
    expect(added.data).toEqual({ triggerId: "101" });
    expect(savedEdges.find((e) => e.targetNodeId === added.id)?.id).not.toBe("e9");
    expect(savedNodes.find((n) => n.id === "h")!.data.headers).toEqual([{ name: "X-Key", sealed: "sealed:k" }]);
    expect(rows.get(10)?.name).toBe("Renamed");
    expect(result.workflow?.name).toBe("Renamed");
  });

  it("names a broken step by its id in the export, not the new one", async () => {
    const { service } = fakes({ nodes, edges });
    const exp = await service.exportWorkflow(agent, 10);
    exp.nodes.push({ id: "mine", type: "delay", data: { mode: "sometimes" } });
    const e = (await service.replaceFromApi(agent, 10, { workflow: exp }).catch((x: unknown) => x)) as FormValidationError;
    expect(e).toBeInstanceOf(FormValidationError);
    expect(Object.keys(e.fieldErrors)).toEqual(["nodes.mine"]);
  });

  it("on a live workflow, publishes a complete draft and refuses an incomplete one", async () => {
    const { service, workflows, rows } = fakes({ nodes, edges });
    rows.set(10, { ...rows.get(10)!, status: "ACTIVE" });
    const exp = await service.exportWorkflow(agent, 10);
    exp.name = "Live change";

    await service.replaceFromApi(agent, 10, { workflow: exp });
    expect(workflows.publishVersion).toHaveBeenCalledTimes(1);

    // Without its trigger (and the trigger's edge): well formed, but it cannot run.
    const broken = {
      ...exp,
      nodes: exp.nodes.filter((n) => n.type !== "trigger"),
      edges: exp.edges.filter((e) => e.source !== "t"),
    };
    const e = await service.replaceFromApi(agent, 10, { workflow: broken }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NotPublishableError);
  });

  it("stores nothing on dryRun", async () => {
    const { service, workflows } = fakes({ nodes, edges });
    const exp = await service.exportWorkflow(agent, 10);
    expect(await service.replaceFromApi(agent, 10, { workflow: exp }, { dryRun: true })).toMatchObject({ workflow: null });
    expect(workflows.saveGraph).not.toHaveBeenCalled();
    expect(workflows.update).not.toHaveBeenCalled();
  });

  it("refuses another project's workflow", async () => {
    const { service } = fakes({ nodes, edges });
    const exp = await service.exportWorkflow(agent, 10);
    const other = principalFromApiKey({ id: 2, projectId: 2, permissions: ["manage"] }, null);
    await expect(service.replaceFromApi(other, 10, { workflow: exp })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("templates", () => {
  it("creates a draft from a gallery template with its settings; unmatched emails stay empty", async () => {
    const { service, workflows } = fakes();
    const created = await service.createFromTemplate("alice", 1, { templateId: "dunning", name: "Dunning" });
    expect(workflows.create).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 1, name: "Dunning", status: "DRAFT", settings: expect.objectContaining({ goal: { event: "payment_succeeded" } }) }),
    );
    const [id, saved] = workflows.saveGraph.mock.calls[0] as unknown as [number, Array<{ type: string; data: Record<string, unknown> }>];
    expect(id).toBe(created.id);
    const emails = saved.filter((n) => n.type === "action");
    expect(emails).toHaveLength(3);
    expect(emails.every((n) => n.data.triggerId === undefined && typeof n.data.label === "string")).toBe(true);
  });

  it("matches an email step to a trigger with the same name", async () => {
    const { service, workflows } = fakes();
    // Project 1 has a trigger named "welcome"; the template's step is "Welcome" (case does not matter).
    await service.createFromTemplate("alice", 1, { templateId: "welcome" });
    const [, saved] = workflows.saveGraph.mock.calls[0] as unknown as [number, Array<{ type: string; data: Record<string, unknown> }>];
    expect(saved.find((n) => n.type === "action")!.data).toEqual({ label: "Welcome", triggerId: "102" });
  });

  it("refuses an unknown template and other users' workspaces", async () => {
    const { service } = fakes();
    await expect(service.createFromTemplate("alice", 1, { templateId: "digest" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.createFromTemplate("alice", 2, { templateId: "welcome" })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("WorkflowService: events and warnings for agents", () => {
  const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, "mcp/0.3.0");

  /** An export like the win-back an agent built: a guessed field and goal event, a wait on the goal, an email of variants. */
  const winBack = {
    format: "senlo.workflow",
    version: 1,
    name: "Win-back",
    settings: { kind: "lifecycle", goal: { event: "subscription_resumed" } },
    nodes: [
      {
        id: "start",
        type: "trigger",
        data: { event: "trial_started", filters: { op: "and", rules: [{ source: "event", path: "reason", operator: "neq", value: "x" }] } },
      },
      { id: "offer", type: "action", data: { emailRef: "Win-back 2: Offer by reason" } },
      { id: "wait", type: "wait_event", data: { event: "subscription_resumed", timeout: { duration: 7, unit: "days" } } },
      { id: "done", type: "exit", data: {} },
    ],
    edges: [
      { id: "e1", source: "start", target: "offer", sourceHandle: null },
      { id: "e2", source: "offer", target: "wait", sourceHandle: null },
      { id: "e3", source: "wait", target: "done", sourceHandle: "yes" },
    ],
  };
  const offerDesign = {
    version: 4,
    settings: {},
    rows: ["too_expensive", "missing_feature"].map((value) => ({
      id: `r-${value}`,
      type: "row",
      settings: {},
      condition: { variable: "event.reason", operator: "equals", value },
      columns: [{ id: `c-${value}`, width: 100, blocks: [{ id: `b-${value}`, type: "button", data: { text: "Come back", href: "https://senlo.io" } }] }],
    })),
  };

  function withTemplates() {
    const f = fakes();
    f.templates.findById.mockImplementation(async (id: number) =>
      id === 199 || id === 299 ? ({ id, projectId: 1, designJson: offerDesign } as unknown as EmailTemplate) : null,
    );
    return f;
  }

  it("answers a create, dry run or not, with warnings that name the caller's steps", async () => {
    const { service, workflows, contactEvents, templates } = withTemplates();

    const dry = await service.createFromApi(agent, 1, { workflow: winBack }, { dryRun: true });
    expect(dry.workflow).toBeNull();
    expect(workflows.create).not.toHaveBeenCalled();

    const created = await service.createFromApi(agent, 1, { workflow: winBack });
    expect(created.workflow).toMatchObject({ id: 30 });
    expect(created.warnings).toEqual(dry.warnings);

    const text = created.warnings.join("\n");
    expect(text).toContain('The event "subscription_resumed" (step "wait" and the goal) has never come to this workspace');
    expect(text).toContain('"reason" is read from the event "trial_started" (the trigger\'s filters, the email of step "offer" (template 199) and the email of step "offer" (template 299))');
    expect(text).toContain('Step "wait" waits for "subscription_resumed", the goal\'s event.');
    expect(text).toContain('The email of step "offer" (trigger "Win-back 2: Offer by reason", template 199): row "r-too_expensive" or row "r-missing_feature" show only');
    expect(text).toContain('The email of step "offer" (trigger "Win-back 2: Offer by reason", template 299)');
    expect(contactEvents.eventStats).toHaveBeenCalledWith(1, { names: ["subscription_resumed", "trial_started"], limit: 2 });
    // Each call reads the default and the locale template once: a dry run and a create, four in all.
    expect(templates.findById.mock.calls.map(([id]) => id)).toEqual([199, 299, 199, 299]);
  });

  it("answers a replace with the same warnings, and none for a clean automation", async () => {
    const { service } = withTemplates();
    const replaced = await service.replaceFromApi(agent, 10, { workflow: winBack });
    expect(replaced.workflow).toMatchObject({ id: 10 });
    expect(replaced.warnings.length).toBeGreaterThan(0);

    const clean = {
      ...winBack,
      settings: {},
      nodes: [{ id: "start", type: "trigger", data: { event: "trial_started" } }, { id: "done", type: "exit", data: {} }],
      edges: [{ id: "e1", source: "start", target: "done", sourceHandle: null }],
    };
    expect((await service.replaceFromApi(agent, 10, { workflow: clean }, { dryRun: true })).warnings).toEqual([]);
  });

  it("gives a saved draft's warnings by its own step ids, for an agent reviewing it", async () => {
    const { service, rows } = fakes({
      nodes: [
        { id: "t", type: "trigger", data: { event: "trial_started" } },
        { id: "w", type: "wait_event", data: { event: "paid", timeout: { duration: 3, unit: "days" } } },
      ],
      edges: [{ id: "e", sourceNodeId: "t", targetNodeId: "w", sourceHandle: null }],
    });
    rows.set(10, { ...rows.get(10)!, settings: { goal: { event: "paid" } } });

    const warnings = await service.savedWarnings(agent, 10);
    expect(warnings).toContainEqual(expect.stringContaining('The event "paid" (step "w" and the goal) has never come'));
    expect(warnings).toContainEqual(expect.stringContaining('Step "w" waits for "paid", the goal\'s event.'));
    const other = principalFromApiKey({ id: 2, projectId: 2, permissions: ["manage"] }, null);
    await expect(service.savedWarnings(other, 10)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("does not read another project's template for the warnings", async () => {
    const { service, templates } = fakes();
    templates.findById.mockResolvedValue({ id: 199, projectId: 2, designJson: offerDesign } as unknown as EmailTemplate);
    const { warnings } = await service.createFromApi(agent, 1, { workflow: winBack }, { dryRun: true });
    expect(warnings.join("\n")).not.toContain("The email of step");
  });
});

describe("going live where the host restricts senders", () => {
  const graphOf = (...steps: any[]) => ({
    nodes: [{ id: "t", type: "trigger", data: { event: "trial_started" } }, ...steps],
    edges: steps.map((s, i) => ({ id: `e${i}`, sourceNodeId: i ? steps[i - 1].id : "t", targetNodeId: s.id, sourceHandle: null })),
  });
  const email = (id: string, triggerId: number) => ({ id, type: "action", data: { triggerId } });
  const reasonsOf = (service: WorkflowService) =>
    service.setStatus("alice", 10, "ACTIVE").then(
      () => [] as string[],
      (e) => e.details.reasons as string[],
    );
  const withProject = async (project: Partial<Project>, run: () => Promise<void>) => {
    const spy = vi.spyOn(projects, "findById").mockResolvedValue({ id: 1, userId: "alice", ...project } as Project);
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
  };
  const withSender = async (fromEmail: string | null, run: () => Promise<void>) => {
    const before = campaignRows[100];
    campaignRows[100] = { ...before, fromEmail };
    try {
      await run();
    } finally {
      campaignRows[100] = before;
    }
  };

  it("is refused before a domain is verified, and while it waits for review", async () => {
    const { service, workflows } = fakes(graphOf(email("a", 100)), []);
    expect(await reasonsOf(service)).toEqual([expect.stringContaining("verify your sending domain")]);
    expect(workflows.update).not.toHaveBeenCalled();
    expect(await reasonsOf(fakes(graphOf(email("a", 100)), ["acme.com"]).service)).toEqual([expect.stringContaining("waits for our review")]);
  });

  it("is allowed for an email without a sender: it goes out from the verified domain", async () => {
    await withProject({ providerId: 3 }, async () => {
      expect(await reasonsOf(fakes(graphOf(email("a", 100)), ["acme.com"]).service)).toEqual([]);
    });
  });

  it("names each email whose sender is off the domain, an A/B variant's too", async () => {
    const test = { id: "ab", type: "ab_test", data: { variants: [{ id: "A", weight: 50, triggerId: 100 }, { id: "B", weight: 50, triggerId: 101 }] } };
    await withProject({ providerId: 3 }, () =>
      withSender("hi@other.com", async () => {
        for (const step of [email("a", 100), test]) {
          const reasons = await reasonsOf(fakes(graphOf(step), ["acme.com"]).service);
          expect(reasons).toEqual([expect.stringMatching(/"Welcome email" is sent from hi@other\.com.*acme\.com/)]);
        }
      }),
    );
  });

  it("does not matter to an automation without emails, or where any sender goes", async () => {
    expect(await reasonsOf(fakes(graphOf({ id: "x", type: "exit", data: {} }), []).service)).toEqual([]);
    await withSender("hi@other.com", async () => {
      expect(await reasonsOf(fakes(graphOf(email("a", 100))).service)).toEqual([]);
    });
  });
});

describe("SMS step: the workspace's SMS provider", () => {
  const graph = {
    nodes: [
      { id: "t", type: "trigger", data: { event: "trial_started" } },
      { id: "s", type: "send_sms", data: { text: "hi" } },
    ],
    edges: [{ id: "e", sourceNodeId: "t", targetNodeId: "s", sourceHandle: null }],
  };
  const NEEDS = "An SMS step needs an SMS provider: add one on the Providers page and choose it in the workspace's settings.";

  it("refuses to go live without one, and names what to do", async () => {
    const { service, workflows } = fakes(graph);
    const e = await service.setStatus("alice", 10, "ACTIVE").catch((x) => x);
    expect(e).toBeInstanceOf(ValidationError);
    expect(e.details.reasons).toEqual([NEEDS]);
    expect(workflows.update).not.toHaveBeenCalled();
  });

  it("goes live once the workspace has one", async () => {
    const spy = vi.spyOn(projects, "findById").mockResolvedValue({ id: 1, userId: "alice", smsProviderId: 4 } as Project);
    try {
      const { service } = fakes(graph);
      expect((await service.setStatus("alice", 10, "ACTIVE")).status).toBe("ACTIVE");
    } finally {
      spy.mockRestore();
    }
  });

  it("does not ask for one when the automation has no SMS step, and lets a draft with one be saved", async () => {
    const { service } = fakes({
      nodes: [
        { id: "t", type: "trigger", data: { event: "trial_started" } },
        { id: "x", type: "exit", data: {} },
      ],
      edges: [{ id: "e", sourceNodeId: "t", targetNodeId: "x", sourceHandle: null }],
    });
    expect((await service.setStatus("alice", 10, "ACTIVE")).status).toBe("ACTIVE");

    const draft = fakes();
    await expect(
      draft.service.saveGraph("alice", 10, {
        nodes: [trigger, { id: "s", type: "send_sms", data: { text: "hi" } }],
        edges: [{ id: "e", source: "t1", target: "s" }],
      }),
    ).resolves.toBeUndefined();
  });

  it("warns a reader of the draft: no provider, and no contact with a phone", async () => {
    const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, null);
    const { service, contacts } = fakes(graph);
    contacts.anyWithPhone.mockResolvedValue(false);
    const warnings = (await service.savedWarnings(agent, 10)).filter((w) => w.includes("SMS step"));
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("the workspace has no SMS provider");
    expect(warnings[1]).toContain("no contact in this workspace has a phone number");
    expect(contacts.anyWithPhone).toHaveBeenCalledWith(1);
  });

  it("is quiet about both once the workspace has a provider and a phone, and does not look for an automation without SMS", async () => {
    const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, null);
    const spy = vi.spyOn(projects, "findById").mockResolvedValue({ id: 1, userId: "alice", smsProviderId: 4 } as Project);
    try {
      const { service } = fakes(graph);
      expect((await service.savedWarnings(agent, 10)).filter((w) => w.includes("SMS"))).toEqual([]);
    } finally {
      spy.mockRestore();
    }

    const plain = fakes({
      nodes: [
        { id: "t", type: "trigger", data: { event: "trial_started" } },
        { id: "x", type: "exit", data: {} },
      ],
      edges: [{ id: "e", sourceNodeId: "t", targetNodeId: "x", sourceHandle: null }],
    });
    await plain.service.savedWarnings(agent, 10);
    expect(plain.contacts.anyWithPhone).not.toHaveBeenCalled();
  });
});

describe("Slack message webhook URL", () => {
  const HOOK = "https://hooks.slack.com/services/T000/B000/secret";
  type Saved = [number, Array<{ id: string; type: string; data: Record<string, any> }>];
  const slack = (data: Record<string, unknown>) => ({ id: "s", type: "send_slack", data });
  const edges = [{ id: "e", source: "t1", target: "s" }];
  const savedSlack = (workflows: ReturnType<typeof fakes>["workflows"]) =>
    (workflows.saveGraph.mock.calls.at(-1) as unknown as Saved)[1].find((n) => n.id === "s")!.data;

  it("seals the URL on save and never stores it in clear", async () => {
    const { service, workflows } = fakes();
    await service.saveGraph("alice", 10, { nodes: [trigger, slack({ webhookUrl: ` ${HOOK} `, text: "hi" })], edges });
    expect(savedSlack(workflows)).toEqual({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    expect(JSON.stringify(workflows.saveGraph.mock.calls)).not.toContain("webhookUrl");
  });

  it("keeps the stored token for the same URL typed again or the token sent back", async () => {
    const { service, workflows } = fakes({ nodes: [trigger, slack({ webhookSealed: `sealed:${HOOK}`, text: "hi" })] });
    await service.saveGraph("alice", 10, { nodes: [trigger, slack({ webhookUrl: HOOK, text: "hi" })], edges });
    expect(savedSlack(workflows).webhookSealed).toBe(`sealed:${HOOK}`);
    await service.saveGraph("alice", 10, { nodes: [trigger, slack({ webhookSealed: `sealed:${HOOK}`, text: "new" })], edges });
    expect(savedSlack(workflows)).toEqual({ webhookSealed: `sealed:${HOOK}`, text: "new" });
    expect(workflows.sealSecret).not.toHaveBeenCalled();
  });

  it("a draft may be saved without a URL; go-live needs it", async () => {
    const { service, workflows } = fakes();
    await service.saveGraph("alice", 10, { nodes: [trigger, slack({ webhookUrl: "", text: "hi" })], edges });
    expect(savedSlack(workflows)).toEqual({ text: "hi" });
  });

  it("refuses a URL that is not Slack's: the step must not post a team's message anywhere else", async () => {
    const { service, workflows } = fakes();
    const e = await service
      .saveGraph("alice", 10, { nodes: [trigger, slack({ webhookUrl: "https://example.com/hook", text: "hi" })], edges })
      .catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors.s).toEqual(["A Slack message's webhook URL must start with https://hooks.slack.com/"]);
    expect(workflows.saveGraph).not.toHaveBeenCalled();
  });

  it("an export never carries the URL; replacing through the API keeps it for a kept step", async () => {
    const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, "mcp/1.0.0");
    const { service, workflows } = fakes({
      nodes: [
        { id: "t", type: "trigger", data: { event: "signed_up" } },
        { id: "s", type: "send_slack", data: { webhookSealed: `sealed:${HOOK}`, text: "hi" } },
      ],
      edges: [{ id: "e1", sourceNodeId: "t", targetNodeId: "s", sourceHandle: null }],
    });
    const exp = await service.exportWorkflow(agent, 10);
    expect(exp.nodes.find((n) => n.id === "s")!.data).toEqual({ text: "hi" });
    expect(JSON.stringify(exp)).not.toContain("sealed");

    exp.nodes.find((n) => n.id === "s")!.data.text = "changed";
    await service.replaceFromApi(agent, 10, { workflow: exp });
    expect(savedSlack(workflows)).toEqual({ text: "changed", webhookSealed: `sealed:${HOOK}` });

    // A new URL from the agent replaces the kept one.
    const other = "https://hooks.slack.com/services/T000/B111/other";
    exp.nodes.find((n) => n.id === "s")!.data.webhookUrl = other;
    await service.replaceFromApi(agent, 10, { workflow: exp });
    expect(savedSlack(workflows)).toEqual({ text: "changed", webhookSealed: `sealed:${other}` });
  });
});

describe("Discord message webhook URL", () => {
  // Built from pieces: a whole webhook URL in a file is what secret scanners look for.
  const HOOK = [["https:", "", "discord.com", "api", "webhooks"].join("/"), "1000", ["fake", "token"].join("-")].join("/");
  type Saved = [number, Array<{ id: string; type: string; data: Record<string, any> }>];
  const discord = (data: Record<string, unknown>) => ({ id: "d", type: "send_discord", data });
  const edges = [{ id: "e", source: "t1", target: "d" }];
  const savedDiscord = (workflows: ReturnType<typeof fakes>["workflows"]) =>
    (workflows.saveGraph.mock.calls.at(-1) as unknown as Saved)[1].find((n) => n.id === "d")!.data;

  it("seals the URL on save and never stores it in clear", async () => {
    const { service, workflows } = fakes();
    await service.saveGraph("alice", 10, { nodes: [trigger, discord({ webhookUrl: ` ${HOOK} `, text: "hi" })], edges });
    expect(savedDiscord(workflows)).toEqual({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    expect(JSON.stringify(workflows.saveGraph.mock.calls)).not.toContain("webhookUrl");
  });

  it("keeps the stored token for the same URL typed again", async () => {
    const { service, workflows } = fakes({ nodes: [trigger, discord({ webhookSealed: `sealed:${HOOK}`, text: "hi" })] });
    await service.saveGraph("alice", 10, { nodes: [trigger, discord({ webhookUrl: HOOK, text: "hi" })], edges });
    expect(savedDiscord(workflows).webhookSealed).toBe(`sealed:${HOOK}`);
    expect(workflows.sealSecret).not.toHaveBeenCalled();
  });

  it("refuses a URL that is not Discord's, a Slack webhook included", async () => {
    const { service, workflows } = fakes();
    const e = await service
      .saveGraph("alice", 10, {
        nodes: [trigger, discord({ webhookUrl: "https://hooks.slack.com/services/a/b/c", text: "hi" })],
        edges,
      })
      .catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors.d).toEqual(["A Discord message's webhook URL must start with https://discord.com/api/webhooks/"]);
    expect(workflows.saveGraph).not.toHaveBeenCalled();
  });

  it("an export never carries the URL; replacing through the API keeps it for a kept step", async () => {
    const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, "mcp/1.0.0");
    const { service, workflows } = fakes({
      nodes: [
        { id: "t", type: "trigger", data: { event: "signed_up" } },
        { id: "d", type: "send_discord", data: { webhookSealed: `sealed:${HOOK}`, text: "hi" } },
      ],
      edges: [{ id: "e1", sourceNodeId: "t", targetNodeId: "d", sourceHandle: null }],
    });
    const exp = await service.exportWorkflow(agent, 10);
    expect(exp.nodes.find((n) => n.id === "d")!.data).toEqual({ text: "hi" });
    expect(JSON.stringify(exp)).not.toContain("sealed");

    exp.nodes.find((n) => n.id === "d")!.data.text = "changed";
    await service.replaceFromApi(agent, 10, { workflow: exp });
    expect(savedDiscord(workflows)).toEqual({ text: "changed", webhookSealed: `sealed:${HOOK}` });
  });
});

describe("Teams message webhook URL", () => {
  // Built from pieces: a whole webhook URL in a file is what secret scanners look for.
  const HOST = ["envfake", "aa", "environment", "api", "powerplatform", "com"].join(".");
  const HOOK = `https://${HOST}/powerautomate/automations/direct/workflows/wf1/triggers/manual/paths/invoke?sig=${["fake", "sig"].join("-")}`;
  type Saved = [number, Array<{ id: string; type: string; data: Record<string, any> }>];
  const teams = (data: Record<string, unknown>) => ({ id: "m", type: "send_teams", data });
  const edges = [{ id: "e", source: "t1", target: "m" }];
  const savedTeams = (workflows: ReturnType<typeof fakes>["workflows"]) =>
    (workflows.saveGraph.mock.calls.at(-1) as unknown as Saved)[1].find((n) => n.id === "m")!.data;

  it("seals the URL on save and never stores it in clear", async () => {
    const { service, workflows } = fakes();
    await service.saveGraph("alice", 10, { nodes: [trigger, teams({ webhookUrl: ` ${HOOK} `, text: "hi" })], edges });
    expect(savedTeams(workflows)).toEqual({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    expect(JSON.stringify(workflows.saveGraph.mock.calls)).not.toContain("webhookUrl");
  });

  it("refuses a URL that is not a Teams workflow's", async () => {
    const { service, workflows } = fakes();
    const e = await service
      .saveGraph("alice", 10, { nodes: [trigger, teams({ webhookUrl: "https://example.com/hook", text: "hi" })], edges })
      .catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors.m).toEqual([
      "A Teams message's webhook URL must be a Teams workflow's URL (https://….environment.api.powerplatform.com/powerautomate/…)",
    ]);
    expect(workflows.saveGraph).not.toHaveBeenCalled();
  });

  it("an export never carries the URL; replacing through the API keeps it for a kept step", async () => {
    const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, "mcp/1.0.0");
    const { service, workflows } = fakes({
      nodes: [
        { id: "t", type: "trigger", data: { event: "signed_up" } },
        { id: "m", type: "send_teams", data: { webhookSealed: `sealed:${HOOK}`, text: "hi" } },
      ],
      edges: [{ id: "e1", sourceNodeId: "t", targetNodeId: "m", sourceHandle: null }],
    });
    const exp = await service.exportWorkflow(agent, 10);
    expect(exp.nodes.find((n) => n.id === "m")!.data).toEqual({ text: "hi" });
    exp.nodes.find((n) => n.id === "m")!.data.text = "changed";
    await service.replaceFromApi(agent, 10, { workflow: exp });
    expect(savedTeams(workflows)).toEqual({ text: "changed", webhookSealed: `sealed:${HOOK}` });
  });
});

describe("Telegram bot token", () => {
  // Built from pieces: a whole bot token in a file is what secret scanners look for.
  const TOKEN = ["1000001", ["fake", "x".repeat(32)].join("_")].join(":");
  type Saved = [number, Array<{ id: string; type: string; data: Record<string, any> }>];
  const telegram = (data: Record<string, unknown>) => ({ id: "g", type: "send_telegram", data });
  const edges = [{ id: "e", source: "t1", target: "g" }];
  const savedTelegram = (workflows: ReturnType<typeof fakes>["workflows"]) =>
    (workflows.saveGraph.mock.calls.at(-1) as unknown as Saved)[1].find((n) => n.id === "g")!.data;

  it("seals the token on save and never stores it in clear; the chat id is kept as is", async () => {
    const { service, workflows } = fakes();
    await service.saveGraph("alice", 10, {
      nodes: [trigger, telegram({ botToken: ` ${TOKEN} `, chatId: "-100555", text: "hi" })],
      edges,
    });
    expect(savedTelegram(workflows)).toEqual({ botTokenSealed: `sealed:${TOKEN}`, chatId: "-100555", text: "hi" });
    expect(JSON.stringify(workflows.saveGraph.mock.calls)).not.toContain("botToken\"");
  });

  it("refuses something that is not a bot token", async () => {
    const { service, workflows } = fakes();
    const e = await service
      .saveGraph("alice", 10, { nodes: [trigger, telegram({ botToken: "not-a-token", chatId: "-1", text: "hi" })], edges })
      .catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors.g).toEqual(["A Telegram message's bot token must look like 123456789:AA… (the token @BotFather gives)"]);
    expect(workflows.saveGraph).not.toHaveBeenCalled();
  });

  it("an export never carries the token; replacing through the API keeps it for a kept step", async () => {
    const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, "mcp/1.0.0");
    const { service, workflows } = fakes({
      nodes: [
        { id: "t", type: "trigger", data: { event: "signed_up" } },
        { id: "g", type: "send_telegram", data: { botTokenSealed: `sealed:${TOKEN}`, chatId: "-1", text: "hi" } },
      ],
      edges: [{ id: "e1", sourceNodeId: "t", targetNodeId: "g", sourceHandle: null }],
    });
    const exp = await service.exportWorkflow(agent, 10);
    expect(exp.nodes.find((n) => n.id === "g")!.data).toEqual({ chatId: "-1", text: "hi" });
    expect(JSON.stringify(exp)).not.toContain("sealed");
    exp.nodes.find((n) => n.id === "g")!.data.text = "changed";
    await service.replaceFromApi(agent, 10, { workflow: exp });
    expect(savedTelegram(workflows)).toEqual({ chatId: "-1", text: "changed", botTokenSealed: `sealed:${TOKEN}` });
  });
});
