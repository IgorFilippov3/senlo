import { afterEach, describe, expect, it, vi } from "vitest";
import { DelayedError, UnrecoverableError } from "bullmq";
import type { WorkflowNode, WorkflowVersion } from "../domain";
import { MAX_SEND_WAIT_MS, StepDeferredError } from "../errors";
import type { Logger } from "../logger";
import type { SendCapacity } from "../ports";
import { AutomationService } from "../services/automationService";
import { AutomationWorkerProcessor, EmailWorkerProcessor } from "../queue/worker";
import { fakeExecutions } from "./fakes/executions";

/** IHO-106: an email step waits while the host's sending limit is full; a deferred send moves to later. */

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
type Node = Omit<WorkflowNode, "workflowId">;

const HOUR = 60 * 60 * 1000;

function setup(capacity?: SendCapacity) {
  const nodes: Node[] = [
    { id: "t", type: "trigger", data: { event: "x" } },
    { id: "e", type: "action", data: { triggerId: 5 } },
    { id: "end", type: "exit", data: {} },
  ];
  const edges = [
    { id: "t-e", sourceNodeId: "t", targetNodeId: "e", sourceHandle: null },
    { id: "e-end", sourceNodeId: "e", targetNodeId: "end", sourceHandle: null },
  ];
  const version: WorkflowVersion = { id: 1, workflowId: 10, version: 1, graph: { nodes, edges }, settings: {}, createdAt: new Date() };
  const { repo: executions, runs, steps } = fakeExecutions();
  const workflows = {
    findById: async (id: number) => (id === 10 ? { id: 10, projectId: 1, status: "ACTIVE", activeVersionId: 1 } : null),
    getVersion: async () => version,
  };
  const contacts = { findById: async () => ({ id: 3, email: "a@b.co", name: null, locale: null, meta: {} }) };
  const queue = { add: vi.fn(async () => ({})), getJob: vi.fn(async () => null) };
  const trigger = { sendTriggeredEmail: vi.fn(async () => ({ success: true, logId: 77 })) };
  const service = new AutomationService(
    workflows as never,
    executions,
    contacts as never,
    { record: async () => null } as never,
    queue as never,
    trigger as never,
    quiet(),
    undefined,
    undefined,
    undefined,
    undefined,
    capacity ? { sendCapacity: capacity } : {},
  );
  return { service, runs, steps, trigger, executions };
}

const full = (retryAt: Date): SendCapacity => ({ check: vi.fn(async () => ({ retryAt })) });
const free = (): SendCapacity => ({ check: vi.fn(async () => null) });

afterEach(() => {
  vi.useRealTimers();
});

describe("email step and the sending limit", () => {
  it("waits at the step while the limit is full: nothing queued, the run stays", async () => {
    const retryAt = new Date(Date.now() + HOUR);
    const capacity = full(retryAt);
    const { service, runs, steps, trigger } = setup(capacity);
    await service.triggerWorkflow({ workflowId: 10, contactId: 3, projectId: 1 });

    const error = await service.processStep(1, "e", "https://app.test").catch((e) => e);
    expect(error).toBeInstanceOf(StepDeferredError);
    expect((error as StepDeferredError).until.getTime()).toBe(retryAt.getTime());
    expect(capacity.check).toHaveBeenCalledWith({ projectId: 1, stream: "lifecycle" });
    expect(trigger.sendTriggeredEmail).not.toHaveBeenCalled();
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "e" });
    expect(steps.get("1:e")).toMatchObject({
      status: "PENDING",
      result: { waitingForSendLimit: { until: retryAt.toISOString() } },
    });
  });

  it("sends and moves on once the limit has room", async () => {
    const capacity: SendCapacity = {
      check: vi.fn().mockResolvedValueOnce({ retryAt: new Date(Date.now() + HOUR) }).mockResolvedValue(null),
    };
    const { service, runs, steps, trigger } = setup(capacity);
    await service.triggerWorkflow({ workflowId: 10, contactId: 3, projectId: 1 });

    await expect(service.processStep(1, "e", "https://app.test")).rejects.toBeInstanceOf(StepDeferredError);
    await service.processStep(1, "e", "https://app.test");

    expect(trigger.sendTriggeredEmail).toHaveBeenCalledTimes(1);
    expect(steps.get("1:e")).toMatchObject({ status: "COMPLETED", result: { sendLogId: 77 } });
    expect(runs.get(1)).toMatchObject({ currentNodeId: "end" });
  });

  it("keeps the first wait and never sleeps past the deadline", async () => {
    vi.useFakeTimers();
    const start = new Date("2027-01-01T10:00:00Z");
    vi.setSystemTime(start);
    const { service, steps } = setup(full(new Date(start.getTime() + 10 * 24 * HOUR)));
    await service.triggerWorkflow({ workflowId: 10, contactId: 3, projectId: 1 });

    const first = (await service.processStep(1, "e", "https://app.test").catch((e) => e)) as StepDeferredError;
    expect(first.until.getTime()).toBe(start.getTime() + MAX_SEND_WAIT_MS);

    vi.setSystemTime(new Date(start.getTime() + 24 * HOUR));
    await expect(service.processStep(1, "e", "https://app.test")).rejects.toBeInstanceOf(StepDeferredError);
    expect(steps.get("1:e")?.result).toMatchObject({ waitingForSendLimit: { since: start.toISOString() } });
  });

  it("fails the step after waiting MAX_SEND_WAIT_MS (default onError ends the run)", async () => {
    vi.useFakeTimers();
    const start = new Date("2027-01-01T10:00:00Z");
    vi.setSystemTime(start);
    const { service, runs, trigger } = setup(full(new Date(start.getTime() + HOUR)));
    await service.triggerWorkflow({ workflowId: 10, contactId: 3, projectId: 1 });
    await expect(service.processStep(1, "e", "https://app.test")).rejects.toBeInstanceOf(StepDeferredError);

    vi.setSystemTime(new Date(start.getTime() + MAX_SEND_WAIT_MS));
    await service.processStep(1, "e", "https://app.test");

    expect(trigger.sendTriggeredEmail).not.toHaveBeenCalled();
    expect(runs.get(1)).toMatchObject({ status: "FAILED" });
  });

  it("without a sending limit (self-hosted) nothing changes", async () => {
    const { service, trigger, runs } = setup();
    await service.triggerWorkflow({ workflowId: 10, contactId: 3, projectId: 1 });
    await service.processStep(1, "e", "https://app.test");
    expect(trigger.sendTriggeredEmail).toHaveBeenCalledTimes(1);
    expect(runs.get(1)).toMatchObject({ currentNodeId: "end" });
  });

  it("a room in the limit is not written on the step", async () => {
    const { service, steps } = setup(free());
    await service.triggerWorkflow({ workflowId: 10, contactId: 3, projectId: 1 });
    await service.processStep(1, "e", "https://app.test");
    expect(steps.get("1:e")?.result).not.toHaveProperty("waitingForSendLimit");
  });
});

describe("automation worker", () => {
  it("moves a waiting step's job to its time, no attempt spent", async () => {
    const until = new Date(Date.now() + HOUR);
    const automation = { processStep: vi.fn(async () => Promise.reject(new StepDeferredError(until))), failExhaustedRun: vi.fn() };
    const worker = new AutomationWorkerProcessor(automation as never, { appUrl: "https://app.test" });
    const job = { data: { executionId: 1, nodeId: "e" }, attemptsMade: 4, opts: { attempts: 5 }, moveToDelayed: vi.fn(async () => {}) };

    await expect(worker.processAutomationJob(job as never, "token")).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalledWith(until.getTime(), "token");
    expect(automation.failExhaustedRun).not.toHaveBeenCalled();
  });
});

describe("email worker and deferUntil", () => {
  function emailWorker(result: Record<string, unknown>) {
    const logRepo = { findById: vi.fn(async () => ({ status: "PENDING" })), update: vi.fn(async () => null) };
    const worker = new EmailWorkerProcessor(
      { appUrl: "https://app.test", linkSigningSecret: "s".repeat(32), defaultFromEmail: "hi@x.co" } as never,
      { logEvent: vi.fn() } as never,
      { findById: async () => ({ id: 9, type: "SENLO", organizationId: "org" }) } as never,
      { findById: async () => null } as never,
      logRepo as never,
      undefined,
      quiet(),
      undefined,
      undefined,
      undefined,
      undefined,
      { mailer: () => ({ send: vi.fn(async () => result) }) } as never,
    );
    return { worker, logRepo };
  }
  const job = (data: Record<string, unknown> = {}) => ({
    id: "j1",
    data: { projectId: 1, campaignId: 5, contactId: null, logId: 11, email: "a@b.co", from: "x@y.co", subject: "Hi", html: "<p>Hi</p>", providerId: 9, ...data },
    attemptsMade: 0,
    opts: { attempts: 3 },
    updateData: vi.fn(async function (this: any, d: unknown) {
      this.data = d;
    }),
    moveToDelayed: vi.fn(async () => {}),
  });

  it("moves the job to the limit's reset and keeps the log PENDING", async () => {
    const until = new Date(Date.now() + HOUR);
    const { worker, logRepo } = emailWorker({ success: false, error: "full", deferUntil: until });
    const j = job();
    await expect(worker.processEmailJob(j as never, "token")).rejects.toBeInstanceOf(DelayedError);
    expect(j.moveToDelayed).toHaveBeenCalledWith(until.getTime(), "token");
    expect(j.data).toHaveProperty("firstDeferredAt");
    expect(logRepo.update).not.toHaveBeenCalled();
  });

  it("fails for good once the first deferral is MAX_SEND_WAIT_MS old", async () => {
    const { worker, logRepo } = emailWorker({ success: false, error: "full", deferUntil: new Date(Date.now() + HOUR) });
    const j = job({ firstDeferredAt: new Date(Date.now() - MAX_SEND_WAIT_MS).toISOString() });
    await expect(worker.processEmailJob(j as never, "token")).rejects.toBeInstanceOf(UnrecoverableError);
    expect(j.moveToDelayed).not.toHaveBeenCalled();
    expect(logRepo.update).toHaveBeenCalledWith(11, expect.objectContaining({ status: "FAILED" }));
  });
});
