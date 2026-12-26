import { describe, expect, it, vi } from "vitest";
import type { Project, Workflow, WorkflowVersion } from "../domain";
import { NotFoundError, NotPublishableError, RecipientNotAllowedError, ValidationError } from "../errors";
import { AccessGuard, ownerAccessPolicy } from "../access";
import { principalFromApiKey } from "../api-principal";
import { ServiceHooks } from "../hooks";
import { AutomationRunsService } from "../services/automationRunsService";
import type { RevenueService } from "../services/revenueService";
import { fakeExecutions } from "./fakes/executions";
import type { IMessageLogRepository, TestSandbox } from "../ports";

const projects = {
  findById: async (id: number) =>
    (({ 1: { id: 1, userId: "alice" }, 2: { id: 2, userId: "bob" } }) as Record<number, Partial<Project>>)[id] as Project ?? null,
};

function setup(
  draft = { nodes: [{ id: "t", workflowId: 10, type: "trigger", data: { event: "signed_up" } }], edges: [] as never[] },
  sandbox?: TestSandbox,
  messageLogs?: Pick<IMessageLogRepository, "listByExecution">,
  revenue: Pick<RevenueService, "ofAutomation" | "ofVariants"> | null = null,
) {
  const workflowRows = new Map<number, Partial<Workflow>>([
    [10, { id: 10, projectId: 1, name: "Onboarding", status: "DRAFT", settings: {} }],
    [20, { id: 20, projectId: 2, name: "Other", status: "DRAFT", settings: {} }],
  ]);
  const { repo: executions, runs, seed } = fakeExecutions();
  const testVersion: WorkflowVersion = { id: 99, workflowId: 10, version: -1, graph: { nodes: [], edges: [] }, settings: {}, isTest: true, createdAt: new Date() };
  const workflows = {
    findById: async (id: number) => (workflowRows.get(id) as Workflow) ?? null,
    getNodes: async () => draft.nodes,
    getEdges: async () => draft.edges,
    getVersion: async () => null,
    createTestVersion: vi.fn(async () => testVersion),
  };
  const contacts = {
    findById: async (id: number) => (id === 3 ? { id: 3, projectId: 1, email: "ann@x.io" } : null),
    findByEmail: async (projectId: number, email: string) =>
      projectId === 1 && email === "ann@x.io" ? { id: 3, projectId: 1, email } : null,
    upsert: vi.fn(async (d: { projectId: number; email: string }) => ({ id: 4, ...d })),
  };
  const automation = {
    cancelRun: vi.fn(async (id: number) => executions.cancel(id, "cancelled_user")),
    startTestRun: vi.fn(async () => ({ id: 5 }) as never),
  };
  const hooks = { requireQuota: vi.fn(async () => {}), recordUsage: vi.fn(async () => {}), audit: vi.fn(async () => {}) };
  // Alice owns project 1: her address is the one API test runs may use.
  const guard = new AccessGuard(projects, ownerAccessPolicy, {
    findById: async (id: string) => (id === "alice" ? ({ id, email: "Alice@x.io" } as never) : null),
  });
  const service = new AutomationRunsService(
    { workflows: workflows as never, executions, contacts: contacts as never, projects, messageLogs },
    automation,
    guard,
    hooks as unknown as ServiceHooks,
    sandbox,
    revenue,
  );
  return { service, runs, seed, workflows, automation, contacts, hooks };
}

describe("AutomationRunsService", () => {
  it("lists a workflow's runs, without test runs unless asked, and only in the user's projects", async () => {
    const { service, seed } = setup();
    seed({ id: 1, workflowId: 10 });
    seed({ id: 2, workflowId: 10, isTest: true });
    seed({ id: 3, workflowId: 10, status: "COMPLETED" });
    expect((await service.listRuns("alice", 10, {})).runs.map((r) => r.id)).toEqual([3, 1]);
    expect((await service.listRuns("alice", 10, { includeTests: true })).runs.map((r) => r.id)).toEqual([3, 2, 1]);
    expect((await service.listRuns("alice", 10, { status: "RUNNING" })).runs.map((r) => r.id)).toEqual([1]);
    expect((await service.listRuns("alice", 10, { email: "nobody@x.io" })).runs).toEqual([]);
    const page = await service.listRuns("alice", 10, { limit: 1 });
    expect(page).toMatchObject({ runs: [{ id: 3 }], nextBeforeId: 3 });
    await expect(service.listRuns("alice", 20, {})).rejects.toBeInstanceOf(NotFoundError);
  });

  it("shows one run and cancels it", async () => {
    const { service, seed, runs } = setup();
    seed({ id: 1, workflowId: 10 });
    const detail = await service.getRun("alice", 1);
    expect(detail.run).toMatchObject({ id: 1, workflowName: "Onboarding", contactEmail: "ann@x.io", generation: 0 });
    expect(await service.cancelRun("alice", 1)).toEqual({ cancelled: true });
    expect(runs.get(1)).toMatchObject({ status: "CANCELLED", exitReason: "cancelled_user" });
    seed({ id: 2, workflowId: 20 });
    await expect(service.cancelRun("alice", 2)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("shows what the run sent by SMS, with the status the log has now", async () => {
    const { service, seed } = setup();
    seed({ id: 1, workflowId: 10 });
    // A host without the message log: the timeline has no such list.
    expect((await service.getRun("alice", 1)).messages).toBeUndefined();

    const sentAt = new Date("2026-12-08T10:00:00Z");
    const listByExecution = vi.fn(async () => [
      {
        id: 31, projectId: 1, channel: "sms" as const, recipient: "+14155552671", status: "DELIVERED" as const,
        nodeId: "sms1", workflowExecutionId: 1, segments: 2, error: null, isTest: false, sentAt, updatedAt: sentAt,
        // Never sent to a browser.
        data: { twilio_response: { sid: "SM1" } }, providerMessageId: "SM1", providerId: 4, contactId: 3,
      },
    ]);
    const withLog = setup(undefined, undefined, { listByExecution });
    withLog.seed({ id: 1, workflowId: 10 });
    const detail = await withLog.service.getRun("alice", 1);
    expect(listByExecution).toHaveBeenCalledWith(1);
    expect(detail.messages).toEqual([
      { id: 31, nodeId: "sms1", channel: "sms", recipient: "+14155552671", status: "DELIVERED", error: null, segments: 2, sentAt },
    ]);
  });

  it("finds a contact's history by email", async () => {
    const { service, seed } = setup();
    seed({ id: 1, workflowId: 10, contactId: 3 });
    expect((await service.contactRuns("alice", 1, "ann@x.io")).map((r) => r.id)).toEqual([1]);
    expect(await service.contactRuns("alice", 1, "nobody@x.io")).toEqual([]);
    await expect(service.contactRuns("alice", 2, "ann@x.io")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("starts a test run of the draft as a test version, with the trigger's event", async () => {
    const { service, workflows, automation } = setup();
    expect(await service.startTestRun("alice", 10, { email: "ann@x.io", payload: { plan: "pro" } })).toEqual({ runId: 5 });
    expect(workflows.createTestVersion).toHaveBeenCalledWith(10, expect.objectContaining({ nodes: [expect.objectContaining({ id: "t" })] }), {});
    expect(automation.startTestRun).toHaveBeenCalledWith(
      expect.objectContaining({ workflowId: 10, contactId: 3, event: { name: "signed_up", payload: { plan: "pro" } } }),
    );
  });

  // IHO-27: a test from the editor no longer needs a contact made through the API first.
  it("from the editor, creates the contact for a test recipient's address, counted like any new contact", async () => {
    const { service, contacts, automation, hooks } = setup();
    expect(await service.startTestRun("alice", 10, { email: " Alice@x.io " })).toEqual({ runId: 5 });
    expect(hooks.requireQuota).toHaveBeenCalledWith({ type: "contact.create", projectId: 1 });
    expect(contacts.upsert).toHaveBeenCalledWith({ projectId: 1, email: "Alice@x.io" });
    expect(hooks.recordUsage).toHaveBeenCalledWith({ type: "contact.created", projectId: 1, contactId: 4 });
    expect(automation.startTestRun).toHaveBeenCalledWith(expect.objectContaining({ contactId: 4 }));
  });

  it("from the editor, tests an existing contact whatever its address, and creates nothing", async () => {
    const { service, contacts, automation, hooks } = setup();
    // ann@x.io is no test recipient of project 1, but she is already its contact.
    expect(await service.startTestRun("alice", 10, { email: "ann@x.io" })).toEqual({ runId: 5 });
    expect(automation.startTestRun).toHaveBeenCalledWith(expect.objectContaining({ contactId: 3 }));
    expect(contacts.upsert).not.toHaveBeenCalled();
    expect(hooks.requireQuota).not.toHaveBeenCalled();
  });

  it("from the editor, refuses to create a contact for any other address, and says which may be used", async () => {
    const { service, contacts, automation } = setup();
    const e = await service.startTestRun("alice", 10, { email: "nobody@x.io" }).catch((x) => x);
    expect(e).toBeInstanceOf(RecipientNotAllowedError);
    expect(e.details).toEqual({ allowed: ["alice@x.io"], scope: "owner" });
    expect(contacts.upsert).not.toHaveBeenCalled();
    expect(automation.startTestRun).not.toHaveBeenCalled();
  });

  it("refuses a test run with an SMS step before it starts when the workspace has no SMS provider, as going live does", async () => {
    const sms = {
      nodes: [
        { id: "t", workflowId: 10, type: "trigger", data: { event: "signed_up" } },
        { id: "s", workflowId: 10, type: "send_sms", data: { text: "hi" } },
      ],
      edges: [{ id: "e", workflowId: 10, sourceNodeId: "t", targetNodeId: "s", sourceHandle: null }] as never[],
    };
    const { service, automation } = setup(sms as never);
    // Project 1 has no SMS provider.
    const e = await service.startTestRun("alice", 10, { email: "ann@x.io" }).catch((x) => x);
    expect(e).toBeInstanceOf(NotPublishableError);
    expect(e.details.reasons).toEqual([
      "An SMS step needs an SMS provider: add one on the Providers page and choose it in the workspace's settings.",
    ]);
    expect(automation.startTestRun).not.toHaveBeenCalled();
  });

  it("starts the test dialog with the user's own address when a test may use it", async () => {
    const { service } = setup();
    expect(await service.testRunDefaults("alice", 10)).toEqual({ email: "alice@x.io" });
    // Bob owns project 2 but the user repository does not know him.
    expect(await service.testRunDefaults("bob", 20)).toEqual({ email: null });
    await expect(service.testRunDefaults("alice", 20)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("refuses a draft that cannot run", async () => {
    const { service, automation } = setup({ nodes: [], edges: [] });
    const e = await service.startTestRun("alice", 10, { email: "ann@x.io" }).catch((x) => x);
    expect(e).toBeInstanceOf(ValidationError);
    expect(e).toBeInstanceOf(NotPublishableError);
    expect(e.code).toBe("NOT_PUBLISHABLE");
    expect(e.details.reasons).toContain("Add a trigger before going live.");
    expect(automation.startTestRun).not.toHaveBeenCalled();
  });
});

describe("AutomationRunsService through API v1", () => {
  const agent = principalFromApiKey({ id: 3, projectId: 1, permissions: ["manage"] }, "mcp/1.0.0");

  it("runs a test for a member, creating the contact without firing contact_added", async () => {
    const { service, contacts, automation, hooks } = setup();
    expect(await service.startTestRun(agent, 10, { email: "alice@x.io" })).toEqual({ runId: 5 });

    expect(hooks.requireQuota).toHaveBeenCalledWith({ type: "contact.create", projectId: 1 });
    expect(contacts.upsert).toHaveBeenCalledWith({ projectId: 1, email: "alice@x.io" });
    expect(hooks.recordUsage).toHaveBeenCalledWith({ type: "contact.created", projectId: 1, contactId: 4 });
    expect(automation.startTestRun).toHaveBeenCalledWith(expect.objectContaining({ contactId: 4 }));
    expect(hooks.audit).toHaveBeenCalledWith(expect.objectContaining({ actor: { apiKeyId: 3, client: "mcp/1.0.0" } }));
  });

  it("refuses an address outside the organization, and creates nothing", async () => {
    const { service, contacts, automation } = setup();
    const e = await service.startTestRun(agent, 10, { email: "ann@x.io" }).catch((x) => x);
    expect(e).toBeInstanceOf(RecipientNotAllowedError);
    expect(e.details.allowed).toEqual(["alice@x.io"]);
    expect(e.details.scope).toBe("owner");
    expect(contacts.upsert).not.toHaveBeenCalled();
    expect(automation.startTestRun).not.toHaveBeenCalled();
  });

  it("reads a run of its project only", async () => {
    const { service, seed } = setup();
    seed({ id: 1, workflowId: 10, contactId: 3 });
    seed({ id: 2, workflowId: 20 });
    expect((await service.getRun(agent, 1)).run.id).toBe(1);
    await expect(service.getRun(agent, 2)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("AutomationRunsService reports", () => {
  const DAY = 24 * 60 * 60 * 1000;

  it("counts the runs that started in the period, without test runs, and passes the message step types", async () => {
    const { service, seed } = setup();
    const executions = (service as unknown as { repos: { executions: Record<string, unknown> } }).repos.executions;
    const getReportSeries = vi.fn(async () => [
      { timestamp: "2026-12-10T00:00:00.000Z", entered: 2, sent: 3, converted: 1 },
      { timestamp: "2026-12-11T00:00:00.000Z", entered: 0, sent: 1, converted: 0 },
    ]);
    const getNodeStats = vi.fn(async () => []);
    executions.getReportSeries = getReportSeries;
    executions.getNodeStats = getNodeStats;
    const stats = (sent: number, opened: number) => ({
      sent,
      delivered: sent,
      bounced: 0,
      complained: 0,
      failed: 0,
      opened,
      clicked: 0,
      uniqueOpened: opened,
      uniqueClicked: 0,
      unsubscribed: 0,
    });
    const getMessageStats = vi.fn(async () => [
      { nodeId: "m1", channel: "email" as const, ...stats(3, 2) },
      { nodeId: "s1", channel: "sms" as const, ...stats(1, 0) },
    ]);
    executions.getMessageStats = getMessageStats;
    getNodeStats.mockResolvedValueOnce([
      { nodeId: "m1", total: 3, active: 0, completed: 3, failed: 0, skipped: 0 },
      { nodeId: "d1", total: 2, active: 2, completed: 0, failed: 0, skipped: 0 },
    ] as never);
    seed({ id: 1, workflowId: 10, status: "COMPLETED", exitReason: "goal" });
    seed({ id: 2, workflowId: 10 });
    seed({ id: 3, workflowId: 10, isTest: true });
    seed({ id: 4, workflowId: 10, status: "FAILED", startedAt: new Date(Date.now() - 40 * DAY) });

    const report = await service.report("alice", 10, {});
    expect(report.period).toEqual({ days: 30, interval: "day" });
    expect(report.runs).toEqual({ started: 2, running: 1, completed: 0, goal: 1, failed: 0, cancelled: 0 });
    expect(report.sent).toBe(4);
    expect(report.messages).toMatchObject({ sent: 4, delivered: 4, uniqueOpened: 2 });
    expect(report.nodes).toEqual([
      { nodeId: "m1", total: 3, active: 0, completed: 3, failed: 0, skipped: 0, messages: { channel: "email", ...stats(3, 2) } },
      { nodeId: "d1", total: 2, active: 2, completed: 0, failed: 0, skipped: 0 },
      // Counters without a pass in the period (an open of an older email).
      { nodeId: "s1", total: 0, active: 0, completed: 0, failed: 0, skipped: 0, messages: { channel: "sms", ...stats(1, 0) } },
    ]);
    expect((getMessageStats.mock.calls[0] as unknown as [number, string])[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const [, since] = getNodeStats.mock.calls[0] as unknown as [number, Date];
    expect(Date.now() - since.getTime()).toBeGreaterThanOrEqual(30 * DAY - 1000);
    const [, period, types] = getReportSeries.mock.calls[0] as unknown as [number, unknown, string[]];
    expect(period).toEqual({ days: 30, interval: "day" });
    expect(types).toEqual(expect.arrayContaining(["action", "send_sms", "send_slack"]));
    expect(types).not.toContain("delay");

    expect((await service.report("alice", 10, { days: 90 })).runs.started).toBe(3);

    // One channel: its step types only, opens and clicks only for email, totals of that channel.
    const sms = await service.report("alice", 10, { channel: "sms" });
    expect(sms.period).toEqual({ days: 30, interval: "day", channel: "sms" });
    expect(sms.messages).toMatchObject({ sent: 1, uniqueOpened: 0 });
    expect(sms.nodes.find((n) => n.nodeId === "m1")?.messages?.sent).toBe(3);
    const [, , smsTypes, smsOptions] = getReportSeries.mock.calls.at(-1) as unknown as [number, unknown, string[], { engagement: boolean }];
    expect(smsTypes).toEqual(["send_sms"]);
    expect(smsOptions).toEqual({ engagement: false });
    await expect(service.report("alice", 10, { channel: "fax" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("adds what was paid, in all and by step, except for a channel without clicks", async () => {
    const usd = [{ currency: "USD", amountMinor: 2900, payments: 1 }];
    const total = { amounts: usd, testMode: false, connected: true };
    const ofAutomation = vi.fn(async (_workflow: unknown, _since: Date) => ({ total, byStep: new Map([["gone", usd]]) }));
    const { service } = setup(undefined, undefined, undefined, { ofAutomation, ofVariants: vi.fn() });
    const report = await service.report("alice", 10, { days: 7 });
    expect(report.revenue).toEqual(total);
    // A step without a pass in the period can earn: the click came before.
    expect(report.nodes).toContainEqual({ nodeId: "gone", total: 0, active: 0, completed: 0, failed: 0, skipped: 0, revenue: usd });
    const [workflow, since] = ofAutomation.mock.calls[0]!;
    expect(workflow).toMatchObject({ id: 10, projectId: 1 });
    expect(Math.round((Date.now() - since.getTime()) / 86_400_000)).toBe(7);

    expect((await service.report("alice", 10, { channel: "email" })).revenue).toEqual(total);
    expect((await service.report("alice", 10, { channel: "sms" })).revenue).toBeNull();
    expect((await setup().service.report("alice", 10, {})).revenue).toEqual({ amounts: [], testMode: false, connected: false });
  });

  it("charts by the hour only up to a week, checks the period and the project", async () => {
    const { service } = setup();
    expect((await service.report("alice", 10, { days: 1, interval: "hour" })).period).toEqual({ days: 1, interval: "hour" });
    expect((await service.report("alice", 10, { days: 30, interval: "hour" })).period).toEqual({ days: 30, interval: "day" });
    await expect(service.report("alice", 10, { days: 0 })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.report("alice", 10, { days: 400 })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.report("alice", 20, {})).rejects.toBeInstanceOf(NotFoundError);
  });

  it("pages the send log with a cursor after its last message", async () => {
    const { service } = setup();
    const executions = (service as unknown as { repos: { executions: Record<string, unknown> } }).repos.executions;
    const sentAt = new Date("2026-12-11T10:00:00.000Z");
    const message = (id: number) => ({
      channel: "email" as const,
      id,
      runId: 1,
      nodeId: "m1",
      contactId: 3,
      recipient: "ann@x.io",
      status: "DELIVERED",
      error: null,
      sentAt,
    });
    const listSentMessages = vi.fn(async (_id: number, filter: { limit: number }) =>
      filter.limit === 2 ? [message(9), message(8)] : [message(7)],
    );
    executions.listSentMessages = listSentMessages;

    const first = await service.sentMessages("alice", 10, { limit: 2, channel: "email" });
    expect(first.nextCursor).toBe("2026-12-11T10:00:00.000Z~email~8");
    expect(listSentMessages).toHaveBeenLastCalledWith(10, { channel: "email", limit: 2, after: undefined });

    const second = await service.sentMessages("alice", 10, { cursor: first.nextCursor });
    expect(second).toMatchObject({ items: [{ id: 7 }], nextCursor: null });
    expect(listSentMessages).toHaveBeenLastCalledWith(10, {
      channel: undefined,
      limit: 50,
      after: { sentAt, channel: "email", id: 8 },
    });

    await expect(service.sentMessages("alice", 10, { cursor: "nonsense" })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.sentMessages("alice", 20, {})).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("AutomationRunsService A/B tests", () => {
  const draft = {
    nodes: [
      { id: "t", workflowId: 10, type: "trigger", data: { event: "signed_up" } },
      {
        id: "ab",
        workflowId: 10,
        type: "ab_test",
        data: { variants: [{ id: "A", weight: 50, triggerId: "5" }, { id: "B", weight: 50, triggerId: "6" }] },
      },
    ],
    edges: [] as never[],
  };

  it("lists the draft's A/B tests with their state and every variant's results", async () => {
    const { service } = setup(draft as never);
    const executions = (service as unknown as { repos: { executions: Record<string, unknown> } }).repos.executions;
    executions.getAbVariantResults = vi.fn(async () => [
      { nodeId: "ab", id: "A", entered: 10, converted: 2, sent: 10, delivered: 9, uniqueOpened: 4, uniqueClicked: 1, unsubscribed: 0 },
    ]);
    const [test] = await service.abTests("alice", 10);
    expect(test.nodeId).toBe("ab");
    expect(test.state).toBeNull();
    expect(test.variants).toEqual([
      { id: "A", entered: 10, converted: 2, sent: 10, delivered: 9, uniqueOpened: 4, uniqueClicked: 1, unsubscribed: 0, revenue: [] },
      { id: "B", entered: 0, converted: 0, sent: 0, delivered: 0, uniqueOpened: 0, uniqueClicked: 0, unsubscribed: 0, revenue: [] },
    ]);
    expect(await setup().service.abTests("alice", 10)).toEqual([]);
    await expect(service.abTests("alice", 20)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("adds what each variant earned", async () => {
    const usd = [{ currency: "USD", amountMinor: 2900, payments: 1 }];
    const ofVariants = vi.fn(async () => new Map([["ab", new Map([["B", usd]])]]));
    const { service } = setup(draft as never, undefined, undefined, { ofAutomation: vi.fn(), ofVariants });
    const [test] = await service.abTests("alice", 10);
    expect(test.variants.map((v) => [v.id, v.revenue])).toEqual([["A", []], ["B", usd]]);
    expect(ofVariants).toHaveBeenCalledWith(expect.objectContaining({ id: 10, projectId: 1 }));
  });

  it("picks a winner without publishing, and clears it", async () => {
    const { service, hooks } = setup(draft as never);
    const state = await service.selectAbWinner("alice", 10, { nodeId: "ab", winner: "B" });
    expect(state).toMatchObject({ workflowId: 10, nodeId: "ab", winner: "B" });
    expect((await service.abTests("alice", 10))[0].state?.winner).toBe("B");
    expect(hooks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "workflow.ab_winner_selected" }));
    expect((await service.selectAbWinner("alice", 10, { nodeId: "ab", winner: null })).winner).toBeNull();

    await expect(service.selectAbWinner("alice", 10, { nodeId: "ab", winner: "C" })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.selectAbWinner("alice", 10, { nodeId: "t", winner: "A" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.selectAbWinner("alice", 20, { nodeId: "ab", winner: "A" })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("AutomationRunsService with the host's sandbox (no provider)", () => {
  const draft = { nodes: [{ id: "t", workflowId: 10, type: "trigger", data: { event: "signed_up" } }], edges: [] as never[] };
  const sandbox = { recipients: vi.fn(async () => ["Ann@x.io"]), send: vi.fn() } as unknown as TestSandbox;
  const agent = principalFromApiKey({ id: 3, projectId: 1, permissions: ["manage"] }, "mcp/1.0.0");

  it("runs a test only for the sandbox's recipients, from the UI and through the API", async () => {
    const { service, automation } = setup(draft, sandbox);
    // Project 1 has no provider: Ann is a sandbox recipient, Alice (the owner) is not.
    expect(await service.startTestRun("alice", 10, { email: "ann@x.io" })).toEqual({ runId: 5 });
    const fromUi = await service.startTestRun("alice", 10, { email: "nobody@x.io" }).catch((x) => x);
    expect(fromUi).toBeInstanceOf(RecipientNotAllowedError);
    expect(fromUi.details).toEqual({ allowed: ["ann@x.io"], scope: "sandbox" });
    const fromApi = await service.startTestRun(agent, 10, { email: "alice@x.io" }).catch((x) => x);
    expect(fromApi.details.scope).toBe("sandbox");
    expect(automation.startTestRun).toHaveBeenCalledTimes(1);
  });

  it("does not offer the user's address in the test dialog when the sandbox would refuse it", async () => {
    const { service } = setup(draft, sandbox);
    expect(await service.testRunDefaults("alice", 10)).toEqual({ email: null });
  });
});
