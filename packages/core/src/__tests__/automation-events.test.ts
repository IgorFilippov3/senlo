import { describe, it, expect, vi } from "vitest";
import type { Workflow, WorkflowVersion } from "../domain";
import { QuotaExceededError } from "../errors";
import type { Logger } from "../logger";
import { AutomationService, EVENT_SEEN_INTERVAL_MS } from "../services/automationService";
import { fakeExecutions } from "./fakes/executions";

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };

function workflow(id: number, status: Workflow["status"], trigger: Record<string, unknown>) {
  return {
    workflow: {
      id,
      projectId: 1,
      name: `w${id}`,
      status,
      activeVersionId: 100 + id,
      triggerEvent: typeof trigger.event === "string" ? trigger.event : null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as Workflow,
    version: {
      id: 100 + id,
      workflowId: id,
      version: 1,
      graph: { nodes: [{ id: `t${id}`, type: "trigger", data: trigger }], edges: [] },
      settings: {},
      createdAt: new Date(),
    } as WorkflowVersion,
  };
}

function setup(defs: ReturnType<typeof workflow>[], { duplicate = false, markSeen = vi.fn(async () => {}), record = vi.fn(async (_event: unknown, _source?: unknown) => {}) } = {}) {
  const workflows = {
    // What the indexed query returns: ACTIVE, same project, same trigger event.
    findActiveByTrigger: vi.fn(async (projectId: number, name: string) =>
      defs.map((d) => d.workflow).filter((w) => w.projectId === projectId && w.status === "ACTIVE" && w.triggerEvent === name),
    ),
    getVersion: vi.fn(async (id: number) => defs.find((d) => d.version.id === id)?.version ?? null),
    // Drafts and paused ones whose trigger listens for the event (the stored trigger: the version's here).
    findIdleByTrigger: vi.fn(async (projectId: number, name: string) =>
      defs
        .filter((d) => d.workflow.projectId === projectId && d.workflow.status !== "ACTIVE")
        .filter((d) => d.version.graph.nodes.some((n) => n.type === "trigger" && n.data.event === name))
        .map((d) => ({ id: d.workflow.id, name: d.workflow.name, status: d.workflow.status })),
    ),
  };
  const contactEvents = {
    existsSince: vi.fn(async () => false),
    listSince: vi.fn(async () => []),
    forget: vi.fn(async (_id: number) => {}),
    record: vi.fn(async (d: { projectId: number; contactId: number; name: string; payload: Record<string, unknown>; idempotencyKey?: string | null }) =>
      duplicate ? null : { id: 1, createdAt: new Date(), ...d, idempotencyKey: d.idempotencyKey ?? null },
    ),
  };
  // A tag filter reads the contact.
  const contacts = { findById: vi.fn(async (id: number) => ({ id, email: "a@b.co", name: null, locale: null, meta: {} })) };
  // No runs: goals and waits find nothing.
  const service = new AutomationService(
    workflows as never,
    fakeExecutions().repo,
    contacts as never,
    contactEvents,
    {} as never,
    {} as never,
    silent,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { markSeen },
    undefined,
    undefined,
    { record },
  );
  const started = vi.spyOn(service, "triggerWorkflow").mockResolvedValue(null);
  const startedIds = () => started.mock.calls.map(([o]) => o.workflowId);
  return { service, contactEvents, started, startedIds, workflows, markSeen, record };
}

describe("AutomationService.handleEvent", () => {
  it("records the event, then starts only the workflows listening for its name", async () => {
    const { service, contactEvents, startedIds } = setup([
      workflow(1, "ACTIVE", { event: "trial_started" }),
      workflow(2, "ACTIVE", { event: "invoice_failed" }),
      workflow(3, "DRAFT", { event: "trial_started" }),
      workflow(4, "PAUSED", { event: "trial_started" }),
    ]);

    const result = await service.handleEvent({ projectId: 1, contactId: 9, name: "trial_started", payload: { plan: "pro" }, idempotencyKey: "k" });

    expect(result.duplicate).toBe(false);
    expect(contactEvents.record).toHaveBeenCalledWith({ projectId: 1, contactId: 9, name: "trial_started", payload: { plan: "pro" }, idempotencyKey: "k" });
    expect(startedIds()).toEqual([1]);
  });

  it("notes when a custom event came, not a system event or a duplicate", async () => {
    const { service, markSeen } = setup([]);
    await service.handleEvent({ projectId: 1, contactId: 9, name: "trial_started" });
    await service.handleEvent({ projectId: 1, contactId: 9, name: "contact_added" });
    expect(markSeen).toHaveBeenCalledTimes(1);
    expect(markSeen).toHaveBeenCalledWith(1, "trial_started", expect.any(Date), EVENT_SEEN_INTERVAL_MS);

    const repeated = setup([], { duplicate: true });
    await repeated.service.handleEvent({ projectId: 1, contactId: 9, name: "trial_started", idempotencyKey: "k" });
    expect(repeated.markSeen).not.toHaveBeenCalled();
  });

  it("starts the automations even when that note fails", async () => {
    const markSeen = vi.fn(async () => {
      throw new Error("db down");
    });
    const { service, startedIds } = setup([workflow(1, "ACTIVE", { event: "x" })], { markSeen });
    await service.handleEvent({ projectId: 1, contactId: 9, name: "x" });
    expect(startedIds()).toEqual([1]);
  });

  it("stores an empty payload when none is given", async () => {
    const { service, contactEvents } = setup([]);
    await service.handleEvent({ projectId: 1, contactId: 9, name: "contact_added" });
    expect(contactEvents.record).toHaveBeenCalledWith(expect.objectContaining({ payload: {}, idempotencyKey: null }));
  });

  it("a tag_added trigger with a tag starts only when the event carries that tag", async () => {
    const { service, startedIds, started } = setup([
      workflow(1, "ACTIVE", { event: "tag_added", tag: "vip" }),
      workflow(2, "ACTIVE", { event: "tag_added" }),
      workflow(3, "ACTIVE", { event: "tag_added", tag: "  " }),
    ]);

    await service.handleEvent({ projectId: 1, contactId: 9, name: "tag_added", payload: { tags: ["trial"] } });
    expect(startedIds()).toEqual([2, 3]);

    started.mockClear();
    await service.handleEvent({ projectId: 1, contactId: 9, name: "tag_added", payload: { tags: ["trial", "vip"] } });
    expect(startedIds()).toEqual([1, 2, 3]);
  });

  it("dispatches nothing for a duplicate (the idempotency key was already stored)", async () => {
    const { service, started } = setup([workflow(1, "ACTIVE", { event: "x" })], { duplicate: true });
    const result = await service.handleEvent({ projectId: 1, contactId: 9, name: "x", idempotencyKey: "k" });
    expect(result).toEqual({ event: null, duplicate: true });
    expect(started).not.toHaveBeenCalled();
  });

  it("looks workflows up by event name and reads each version once per process", async () => {
    const { service, workflows } = setup([workflow(1, "ACTIVE", { event: "x" })]);
    await service.handleEvent({ projectId: 1, contactId: 9, name: "x" });
    await service.handleEvent({ projectId: 1, contactId: 10, name: "x" });
    expect(workflows.findActiveByTrigger).toHaveBeenCalledWith(1, "x");
    expect(workflows.getVersion).toHaveBeenCalledTimes(1);
  });

  it("names the drafts and paused automations that would have started, only when no live one listens", async () => {
    const draft = workflow(2, "DRAFT", { event: "x" });
    const { service, workflows } = setup([draft, workflow(3, "PAUSED", { event: "x" })]);
    const result = await service.handleEvent({ projectId: 1, contactId: 9, name: "x" });
    expect(result.idleAutomations?.map((a) => [a.id, a.status])).toEqual([
      [2, "DRAFT"],
      [3, "PAUSED"],
    ]);

    const live = setup([workflow(1, "ACTIVE", { event: "x" }), workflow(2, "DRAFT", { event: "x" })]);
    expect((await live.service.handleEvent({ projectId: 1, contactId: 9, name: "x" })).idleAutomations).toBeUndefined();
    expect(live.workflows.findIdleByTrigger).not.toHaveBeenCalled();
    expect((await service.handleEvent({ projectId: 1, contactId: 9, name: "other" })).idleAutomations).toBeUndefined();
    expect(workflows.findIdleByTrigger).toHaveBeenCalledWith(1, "other");
  });

  it("passes the event to the run it starts", async () => {
    const { service, started } = setup([workflow(1, "ACTIVE", { event: "x" })]);
    await service.handleEvent({ projectId: 1, contactId: 9, name: "x", payload: { a: 1 } });
    expect(started).toHaveBeenCalledWith({ workflowId: 1, contactId: 9, projectId: 1, event: { name: "x", payload: { a: 1 } } });
  });

  describe("revenue", () => {
    const payment = { projectId: 1, contactId: 9, name: "payment_succeeded", payload: { amount: 29, currency: "USD" }, idempotencyKey: "k" };
    const live = () => [workflow(1, "ACTIVE", { event: "payment_succeeded" })];
    const failing = () => vi.fn(async (_event: unknown, _source?: unknown) => { throw new Error("db down"); });

    it("is counted before anything starts, also when the plan refuses the run or the queue is down", async () => {
      const source = { provider: "stripe" as const, testMode: false, paymentIds: ["in_1"], at: new Date() };
      for (const error of [new QuotaExceededError("limit"), new Error("queue down")]) {
        const { service, started, record } = setup(live());
        started.mockRejectedValueOnce(error);
        await expect(service.handleEvent({ ...payment, source })).rejects.toBe(error);
        expect(record).toHaveBeenCalledWith(expect.objectContaining({ id: 1, name: "payment_succeeded", idempotencyKey: "k" }), source);
      }
    });

    it("failing does not stop the automations, and has the sender try again", async () => {
      const { service, startedIds, contactEvents } = setup(live(), { record: failing() });
      await expect(service.handleEvent(payment)).rejects.toThrow("db down");
      expect(startedIds()).toEqual([1]);
      // The event stays, so the retry starts nothing twice.
      expect(contactEvents.forget).not.toHaveBeenCalled();
    });

    it("failing is told rather than the plan's limit, after which nobody tries again", async () => {
      const { service, started } = setup(live(), { record: failing() });
      started.mockRejectedValueOnce(new QuotaExceededError("limit"));
      await expect(service.handleEvent(payment)).rejects.toThrow("db down");
    });

    it("failing is only logged for an event without a key: sent again, it would start the automations again", async () => {
      const { service, startedIds } = setup(live(), { record: failing() });
      await expect(service.handleEvent({ ...payment, idempotencyKey: undefined })).resolves.toMatchObject({ duplicate: false });
      expect(startedIds()).toEqual([1]);
    });
  });

  describe("when starting the automations fails", () => {
    const live = () => [workflow(1, "ACTIVE", { event: "x" }), workflow(2, "ACTIVE", { event: "x" })];
    const event = { projectId: 1, contactId: 9, name: "x", idempotencyKey: "k" };

    it("forgets the event if nothing started, so a retry with the same key is not a duplicate", async () => {
      const { service, started, contactEvents } = setup(live());
      started.mockRejectedValueOnce(new Error("queue down"));
      await expect(service.handleEvent(event)).rejects.toThrow("queue down");
      expect(contactEvents.forget).toHaveBeenCalledWith(1);

      // The first failure is the one reported.
      started.mockRejectedValueOnce(new Error("queue down"));
      contactEvents.forget.mockRejectedValueOnce(new Error("db down"));
      await expect(service.handleEvent(event)).rejects.toThrow("queue down");
    });

    it("keeps the event once a run started: the retry would start it twice", async () => {
      const { service, started, contactEvents } = setup(live());
      started.mockResolvedValueOnce({ id: 1 } as never).mockRejectedValueOnce(new Error("queue down"));
      await expect(service.handleEvent(event)).rejects.toThrow("queue down");
      expect(contactEvents.forget).not.toHaveBeenCalled();
    });

    it("keeps the event when the plan refused the run, and when there is no key to retry with", async () => {
      const { service, started, contactEvents } = setup(live());
      started.mockRejectedValueOnce(new QuotaExceededError("limit"));
      await expect(service.handleEvent(event)).rejects.toThrow(QuotaExceededError);
      started.mockRejectedValueOnce(new Error("queue down"));
      await expect(service.handleEvent({ ...event, idempotencyKey: undefined })).rejects.toThrow("queue down");
      expect(contactEvents.forget).not.toHaveBeenCalled();
    });
  });
});
