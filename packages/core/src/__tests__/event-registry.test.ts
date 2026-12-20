import { describe, expect, it, vi } from "vitest";
import type { EventDefinition, Project } from "../domain";
import { principalFromApiKey } from "../api-principal";
import { BILLING_EVENT_INFO } from "../billing-events";
import { FormValidationError, LimitReachedError, NotFoundError, ValidationError } from "../errors";
import { ServiceHooks, fixedLogRetention } from "../hooks";
import type { EventActivity, PayloadFieldType, WorkflowSteps } from "../ports";
import { PROJECT_CAPS } from "../project-caps";
import { API_DISCOVERED_LIMIT, EventRegistryService, REGISTRY_LOG_LIMIT } from "../services/eventRegistryService";

const NOW = new Date("2026-12-20T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

const definition = (name: string, over: Partial<EventDefinition> = {}): EventDefinition => ({
  id: 1,
  projectId: 1,
  name,
  source: "server",
  description: null,
  fields: [],
  lastSeenAt: null,
  createdAt: daysAgo(40),
  ...over,
});
const came = (name: string, days: number, last7Days = 1, last30Days = 1): EventActivity => ({
  name,
  last7Days,
  last30Days,
  lastSeenAt: daysAgo(days),
});
const steps = (event: string, over: Partial<WorkflowSteps["draft"]> = {}): WorkflowSteps["draft"] => ({
  nodes: [{ id: "t", type: "trigger", data: { event } }],
  settings: {},
  ...over,
});

function setup({
  definitions = [] as EventDefinition[],
  activity = [] as EventActivity[],
  workflows = [] as WorkflowSteps[],
  retention = null as number | null,
  payloadTypes = [] as PayloadFieldType[],
  fieldsRead = [] as string[],
} = {}) {
  const rows = new Map(definitions.map((d) => [d.name, d]));
  const eventDefinitions = {
    findByProject: vi.fn(async () => [...rows.values()]),
    findByName: vi.fn(async (_p: number, name: string) => rows.get(name) ?? null),
    create: vi.fn(async (d: Partial<EventDefinition> & { name: string }) => {
      if (rows.has(d.name)) return null;
      rows.set(d.name, definition(d.name, d));
      return rows.get(d.name)!;
    }),
    update: vi.fn(async (_p: number, name: string, d: Partial<EventDefinition>) => {
      rows.set(name, { ...rows.get(name)!, ...d });
      return rows.get(name)!;
    }),
    delete: vi.fn(async (_p: number, name: string) => rows.delete(name)),
    markSeen: vi.fn(async () => {}),
  };
  const contactEvents = {
    eventActivity: vi.fn(async (_p: number, o: { names?: string[]; limit: number; now: Date }) =>
      activity.filter((a) => !o.names || o.names.includes(a.name)).slice(0, o.limit),
    ),
    payloadFieldTypes: vi.fn(async () => payloadTypes),
  };
  const automations = { eventFieldsRead: vi.fn(async () => fieldsRead) };
  const projects = { findById: async (id: number) => (id === 1 ? ({ id: 1, userId: "alice" } as Project) : null) };
  const record = vi.fn(async () => {});
  const service = new EventRegistryService(
    { projects, eventDefinitions, contactEvents, workflows: { findStepsByProject: async () => workflows } },
    automations,
    undefined,
    new ServiceHooks({ retention: fixedLogRetention(retention), audit: { record } }),
  );
  return { service, eventDefinitions, contactEvents, automations, record };
}

describe("EventRegistryService.list", () => {
  it("joins described, discovered and system events, the latest first and Senlo's own last", async () => {
    const { service } = setup({
      definitions: [definition("trial_started", { description: "A trial began" }), definition("never_came")],
      activity: [came("paid", 1, 2, 5), came("trial_started", 3), came("contact_added", 0, 4, 9)],
    });
    const { events, retentionDays } = await service.list("alice", 1, NOW);

    expect(retentionDays).toBeNull();
    expect(events.map((e) => [e.name, e.kind, e.source])).toEqual([
      ["paid", "discovered", "server"],
      ["trial_started", "described", "server"],
      ["never_came", "described", "server"],
      ["contact_added", "system", null],
      ["contact_updated", "system", null],
      ["tag_added", "system", null],
    ]);
    expect(events[0]).toMatchObject({ last7Days: 2, last30Days: 5, lastSeenAt: daysAgo(1) });
    expect(events[1]).toMatchObject({ description: "A trial began" });
    expect(events[2]).toMatchObject({ last7Days: 0, last30Days: 0, lastSeenAt: null });
    expect(events[3]).toMatchObject({ last7Days: 4 });
  });

  it("keeps the last time of a described event the log forgot, and leaves out counts the log cannot give", async () => {
    const { service } = setup({
      definitions: [definition("yearly", { lastSeenAt: daysAgo(20) }), definition("paid", { lastSeenAt: daysAgo(2) })],
      activity: [came("paid", 1)],
      retention: 7,
    });
    const { events } = await service.list("alice", 1, NOW);
    expect(events.find((e) => e.name === "yearly")).toMatchObject({ lastSeenAt: daysAgo(20), last7Days: 0, last30Days: null });
    // The stored time may be up to an hour behind the log: the later one wins.
    expect(events.find((e) => e.name === "paid")).toMatchObject({ lastSeenAt: daysAgo(1), last7Days: 1, last30Days: null });
  });

  it("says which automations use an event, in the draft or in the live version", async () => {
    const { service } = setup({
      definitions: [definition("signed_up"), definition("paid"), definition("activated")],
      workflows: [
        {
          id: 5,
          name: "Onboarding",
          status: "ACTIVE",
          live: steps("signed_up", { settings: { goal: { event: "paid" } } }),
          draft: steps("signed_up", {
            nodes: [
              { id: "t", type: "trigger", data: { event: "signed_up" } },
              { id: "w", type: "wait_event", data: { event: "activated" } },
            ],
          }),
        },
        { id: 6, name: "Upsell", status: "DRAFT", live: null, draft: steps("paid") },
      ],
    });
    const { events } = await service.list("alice", 1, NOW);
    const usedBy = (name: string) => events.find((e) => e.name === name)!.usedBy.map((u) => [u.workflowId, u.roles]);
    expect(usedBy("signed_up")).toEqual([[5, ["trigger"]]]);
    // Only the live version has this goal: its runs still end on it.
    expect(usedBy("paid")).toEqual([[5, ["goal"]], [6, ["trigger"]]]);
    expect(usedBy("activated")).toEqual([[5, ["wait"]]]);
  });

  it("lists an event an automation waits for before it ever came, and not twice once it has", async () => {
    const workflows: WorkflowSteps[] = [
      { id: 5, name: "Onboarding", status: "DRAFT", live: null, draft: steps("signed_up", { settings: { goal: { event: "contact_added" } } }) },
    ];
    const before = await setup({ workflows }).service.list("alice", 1, NOW);
    expect(before.events.filter((e) => e.kind === "expected")).toEqual([
      expect.objectContaining({ name: "signed_up", source: "server", lastSeenAt: null, usedBy: [expect.objectContaining({ workflowId: 5 })] }),
    ]);
    const after = await setup({ workflows, activity: [came("signed_up", 1)] }).service.list("alice", 1, NOW);
    expect(after.events.filter((e) => e.name === "signed_up").map((e) => e.kind)).toEqual(["discovered"]);
  });

  it("asks for a described event by name when the log has more names than were read", async () => {
    const noise = Array.from({ length: REGISTRY_LOG_LIMIT }, (_, i) => came(`made_up_${i}`, 0));
    const { service, contactEvents } = setup({ definitions: [definition("paid")], activity: [...noise, came("paid", 9, 0, 3)] });
    const { events } = await service.list("alice", 1, NOW);
    expect(contactEvents.eventActivity).toHaveBeenCalledTimes(2);
    expect(events.find((e) => e.name === "paid")).toMatchObject({ last30Days: 3, lastSeenAt: daysAgo(9) });
  });

  it("is only for those who may read the project", async () => {
    await expect(setup().service.list("bob", 1)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("EventRegistryService.suggestFields", () => {
  it("takes the fields and their types from recent events; a field of several types is text", async () => {
    const { service, automations } = setup({
      payloadTypes: [
        { key: "amount", type: "number" },
        { key: "amount", type: "string" },
        { key: "coupon", type: "null" },
        { key: "ends", type: "date" },
        { key: "seats", type: "null" },
        { key: "seats", type: "number" },
        { key: " padded", type: "string" },
        { key: "x".repeat(101), type: "string" },
      ],
      fieldsRead: ["other"],
    });
    expect(await service.suggestFields("alice", 1, "paid")).toEqual({
      from: "events",
      fields: [
        { name: "amount", type: "string" },
        { name: "coupon", type: "string" },
        { name: "ends", type: "date" },
        { name: "seats", type: "number" },
      ],
    });
    expect(automations.eventFieldsRead).not.toHaveBeenCalled();
  });

  it("falls back to what the automations read when no event carried a field", async () => {
    const { service } = setup({ fieldsRead: ["amount", "tags", "trial_ends_at"] });
    expect(await service.suggestFields("alice", 1, "trial_started")).toEqual({
      from: "automations",
      fields: [
        { name: "amount", type: "string" },
        { name: "tags", type: "array" },
        { name: "trial_ends_at", type: "date" },
      ],
    });
    expect(await setup().service.suggestFields("alice", 1, "x")).toEqual({ from: null, fields: [] });
    await expect(setup().service.suggestFields("bob", 1, "x")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("EventRegistryService for API v1", () => {
  const agent = principalFromApiKey({ id: 1, projectId: 1, permissions: ["manage"] }, "mcp/0.5.0");

  it("fills in the fields nobody described from recent events, and lists the latest undescribed events only", async () => {
    const noise = Array.from({ length: API_DISCOVERED_LIMIT + 5 }, (_, i) => came(`made_up_${i}`, 2));
    const { service, contactEvents } = setup({
      definitions: [
        definition("paid", { fields: [{ name: "amount", type: "number" }] }),
        definition("signed_up", { lastSeenAt: daysAgo(1) }),
        definition("later"),
      ],
      activity: [came("paid", 0), ...noise],
      payloadTypes: [{ key: "plan", type: "string" }],
    });
    const events = await service.listForApi(agent, 1);
    const fields = (name: string) => events.find((e) => e.name === name)!.fields.map((f) => f.name);
    expect(fields("paid")).toEqual(["amount"]);
    expect(fields("signed_up")).toEqual(["plan"]);
    expect(fields("later")).toEqual([]);
    expect(events.filter((e) => e.kind === "discovered")).toHaveLength(API_DISCOVERED_LIMIT);
    expect(contactEvents.payloadFieldTypes).not.toHaveBeenCalledWith(1, "paid", expect.anything());
    const other = principalFromApiKey({ id: 2, projectId: 2, permissions: ["manage"] }, null);
    await expect(service.listForApi(other, 1)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("describes an event as the server's, or only checks it on a dry run", async () => {
    const { service, eventDefinitions } = setup();
    const body = { name: "trial_extended", description: "A trial got more days", fields: [{ name: "days", type: "number" }] };
    expect(await service.createFromApi(agent, 1, body, { dryRun: true })).toEqual({ valid: true, warnings: [] });
    expect(eventDefinitions.create).not.toHaveBeenCalled();

    expect(await service.createFromApi(agent, 1, body)).toMatchObject({ ...body, kind: "described", source: "server", lastSeenAt: null });
  });

  it("answers a conflict for a described event, and refuses what the API does not take", async () => {
    const { service, eventDefinitions } = setup({ definitions: [definition("paid")] });
    await expect(service.createFromApi(agent, 1, { name: "paid" }, { dryRun: true })).rejects.toMatchObject({
      code: "DUPLICATE_ENTRY",
      statusCode: 409,
    });
    for (const body of [{ name: "x", source: "browser" }, { name: "Bad Name" }, { name: "contact_added" }, {}]) {
      await expect(service.createFromApi(agent, 1, body), JSON.stringify(body)).rejects.toBeInstanceOf(ValidationError);
    }
    expect(eventDefinitions.create).not.toHaveBeenCalled();
  });

  it("stops at the cap for events described through the API", async () => {
    const { service } = setup({ definitions: Array.from({ length: PROJECT_CAPS.events }, (_, i) => definition(`e${i}`)) });
    await expect(service.createFromApi(agent, 1, { name: "one_more" })).rejects.toBeInstanceOf(LimitReachedError);
  });
});

describe("EventRegistryService changes", () => {
  it("describes an event and takes over when it last came", async () => {
    const { service, eventDefinitions, record } = setup({ activity: [came("trial_started", 2)] });
    await service.create("alice", 1, {
      name: " trial_started ",
      description: "  ",
      fields: [{ name: "plan" }, { name: "seats", type: "number", description: "How many" }],
    });
    expect(eventDefinitions.create).toHaveBeenCalledWith({
      projectId: 1,
      name: "trial_started",
      source: "server",
      description: null,
      fields: [{ name: "plan", type: "string" }, { name: "seats", type: "number", description: "How many" }],
      lastSeenAt: daysAgo(2),
    });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ action: "event.created", target: { type: "event", id: 1, projectId: 1 } }));
  });

  it("refuses a bad, taken or system name, an integration source and a repeated field", async () => {
    const { service, eventDefinitions } = setup({ definitions: [definition("paid")] });
    const fieldErrors = async (input: unknown) => {
      const error = await service.create("alice", 1, input).catch((e) => e);
      expect(error).toBeInstanceOf(FormValidationError);
      return Object.keys(error.fieldErrors);
    };
    expect(await fieldErrors({ name: "Trial Started" })).toEqual(["name"]);
    expect(await fieldErrors({ name: "contact_added" })).toEqual(["name"]);
    expect(await fieldErrors({ name: "x", source: "integration" })).toEqual(["source"]);
    expect(await fieldErrors({ name: "x", fields: [{ name: "a" }, { name: "a" }] })).toEqual(["fields"]);
    expect(eventDefinitions.create).not.toHaveBeenCalled();
    expect(await fieldErrors({ name: "paid" })).toEqual(["name"]);
  });

  it("updates what is given and refuses a new name", async () => {
    const { service, eventDefinitions } = setup({ definitions: [definition("paid"), definition("sub", { source: "integration" })] });
    await service.update("alice", 1, "paid", { description: "Money came" });
    expect(eventDefinitions.update).toHaveBeenCalledWith(1, "paid", { description: "Money came" });

    await expect(service.update("alice", 1, "paid", { name: "payment" })).rejects.toBeInstanceOf(FormValidationError);
    await expect(service.update("alice", 1, "nope", { description: "x" })).rejects.toBeInstanceOf(NotFoundError);
    // A connected service's event keeps its source; its description is the user's.
    await expect(service.update("alice", 1, "sub", { source: "server" })).rejects.toBeInstanceOf(FormValidationError);
    expect(await service.update("alice", 1, "sub", { description: "Mine" })).toMatchObject({ source: "integration", description: "Mine" });
  });

  it("deletes a description, and nothing in another's project", async () => {
    const { service, eventDefinitions, record } = setup({ definitions: [definition("paid")] });
    await expect(service.delete("bob", 1, "paid")).rejects.toBeInstanceOf(NotFoundError);
    expect(eventDefinitions.delete).not.toHaveBeenCalled();
    await service.delete("alice", 1, "paid");
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ action: "event.deleted" }));
    await expect(service.delete("alice", 1, "paid")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("events of a connected service", () => {
  it("describe themselves once and take over when they last came", async () => {
    const { service, eventDefinitions, record } = setup({ activity: [came("payment_failed", 2)] });
    await service.describeIntegrationEvents(1, ["payment_failed", "trial_started"], NOW);
    await service.describeIntegrationEvents(1, ["payment_failed"], NOW);

    expect(eventDefinitions.create.mock.calls.map(([d]) => d)).toEqual([
      { projectId: 1, name: "payment_failed", source: "integration", ...BILLING_EVENT_INFO.payment_failed, lastSeenAt: daysAgo(2) },
      { projectId: 1, name: "trial_started", source: "integration", ...BILLING_EVENT_INFO.trial_started, lastSeenAt: null },
    ]);
    expect(eventDefinitions.update).not.toHaveBeenCalled();
    // Nobody did it: the audit log is of people's and keys' changes.
    expect(record).not.toHaveBeenCalled();

    const { events } = await service.list("alice", 1, NOW);
    expect(events.find((e) => e.name === "payment_failed")).toMatchObject({ kind: "described", source: "integration" });
  });

  it("take over one that was described as the server's, with what was written about it", async () => {
    const fields = [{ name: "amount", type: "string" as const }];
    const { service, eventDefinitions } = setup({
      definitions: [definition("payment_failed", { description: "Mine", fields }), definition("trial_started", { source: "browser" })],
    });
    await service.describeIntegrationEvents(1, ["payment_failed", "trial_started"], NOW);
    expect(eventDefinitions.create).not.toHaveBeenCalled();
    expect(eventDefinitions.update).toHaveBeenCalledWith(1, "payment_failed", { source: "integration", description: "Mine", fields });
    expect(eventDefinitions.update).toHaveBeenCalledWith(1, "trial_started", { source: "integration", ...BILLING_EVENT_INFO.trial_started });
  });

  it("stay as the user edited them", async () => {
    const { service, eventDefinitions } = setup({ definitions: [definition("payment_failed", { source: "integration", description: "Mine" })] });
    await service.describeIntegrationEvents(1, ["payment_failed"], NOW);
    expect(eventDefinitions.update).not.toHaveBeenCalled();
  });
});
