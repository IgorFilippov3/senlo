import { describe, expect, it, vi } from "vitest";
import type { Campaign, EmailProvider, Project } from "../domain";
import type { EmailTemplate } from "../emailTemplate";
import { RecipientNotAllowedError, SandboxLimitError, ValidationError } from "../errors";
import { ServiceHooks } from "../hooks";
import type { Logger } from "../logger";
import type { TestSandbox } from "../ports";
import { EmailWorkerProcessor } from "../queue/worker";
import { TriggerService } from "../services/triggerService";

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const noProvider = { id: 1, name: "P", providerId: null, organizationId: "org" } as unknown as Project;

function sandboxFake(over: Partial<TestSandbox> = {}) {
  return {
    recipients: vi.fn(async () => ["ann@x.test"]),
    send: vi.fn(async () => ({ success: true, messageId: "sb-1", remaining: 12 })),
    ...over,
  } as unknown as TestSandbox & { send: ReturnType<typeof vi.fn>; recipients: ReturnType<typeof vi.fn> };
}

function trigger(sandbox?: TestSandbox, customProviders?: boolean) {
  const queue = { add: vi.fn(async (_n: string, _d: unknown, o?: { jobId?: string }) => ({ id: o?.jobId })) };
  const service = new TriggerService(
    { findById: async () => ({ id: 5, projectId: 1, type: "TRIGGERED", templateId: 9 }) as Campaign } as never,
    { findById: async () => ({ id: 9, projectId: 1, subject: "Hi" }) as EmailTemplate } as never,
    { findById: async () => null } as never,
    { findById: async () => noProvider } as never,
    { create: vi.fn(async (d: object) => ({ ...d, id: 1 })) } as never,
    queue as never,
    { linkSigningSecret: "s".repeat(32), defaultFromEmail: "a@x.test", appUrl: "https://app.test" },
    ServiceHooks.none,
    undefined,
    sandbox,
    customProviders,
  );
  return { service, queue };
}

const send = { campaignId: 5, projectId: 1, to: "ann@x.test" };

describe("automation test runs through the sandbox: queueing", () => {
  it("queues a test run's email as a sandbox job, without a provider", async () => {
    const { service, queue } = trigger(sandboxFake());
    await service.sendTriggeredEmail({ ...send, test: true, workflowExecutionId: 7 });
    const job = queue.add.mock.calls[0][1] as Record<string, unknown>;
    expect(job.sandbox).toBe(true);
    expect(job).not.toHaveProperty("providerId");
  });

  it("refuses an address the sandbox does not allow", async () => {
    const { service, queue } = trigger(sandboxFake());
    const e = await service.sendTriggeredEmail({ ...send, to: "eve@x.test", test: true }).catch((x) => x);
    expect(e).toBeInstanceOf(RecipientNotAllowedError);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("still needs a provider for a real send, and without a sandbox", async () => {
    await expect(trigger(sandboxFake()).service.sendTriggeredEmail(send)).rejects.toBeInstanceOf(ValidationError);
    await expect(trigger().service.sendTriggeredEmail({ ...send, test: true })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("a real send from a workspace that cannot send yet", () => {
  it("names the Domains page where the host sends all email, and the provider setting elsewhere", async () => {
    const hosted = await trigger(sandboxFake(), false).service.sendTriggeredEmail(send).catch((x) => x);
    expect(hosted).toBeInstanceOf(ValidationError);
    expect(hosted.message).toContain("Domains page");
    expect(hosted.message).not.toMatch(/provider/i);
    const own = await trigger().service.sendTriggeredEmail(send).catch((x) => x);
    expect(own.message).toContain("Settings → Email Provider");
  });
});

describe("automation test runs through the sandbox: the send worker", () => {
  function worker(sandbox: TestSandbox) {
    const logs = { findById: vi.fn(async () => ({ id: 9, status: "PENDING" })), update: vi.fn(async () => null) };
    const record = vi.fn(async () => {});
    const providers = { findById: vi.fn(async () => ({ id: 7, type: "RESEND" }) as EmailProvider) };
    const processor = new EmailWorkerProcessor(
      { appUrl: "https://app.test", linkSigningSecret: "s".repeat(32) } as never,
      { logEvent: vi.fn(async () => {}) } as never,
      providers as never,
      {} as never,
      logs as never,
      { findSendBlock: async () => null } as never,
      silent,
      new ServiceHooks({ usage: { record } }),
      undefined,
      undefined,
      { sandbox, projects: { findById: async () => noProvider } },
    );
    const job = {
      id: "j1",
      attemptsMade: 0,
      opts: { attempts: 3 },
      data: { projectId: 1, campaignId: 5, contactId: 3, logId: 9, email: "ann@x.test", from: "x@x.test", subject: "Hi", html: "<p>hi</p>", sandbox: true },
    } as never;
    return { processor, job, logs, record, providers };
  }

  it("sends through the sandbox, records a test and marks the log sent", async () => {
    const sandbox = sandboxFake();
    const { processor, job, logs, record, providers } = worker(sandbox);
    await processor.processEmailJob(job);
    const mail = sandbox.send.mock.calls[0][1];
    expect(mail).toMatchObject({ to: "ann@x.test", subject: "Hi" });
    expect(mail).not.toHaveProperty("from");
    expect(providers.findById).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith({ type: "email.sent", projectId: 1, campaignId: 5, provider: "sandbox", test: true });
    expect(logs.update).toHaveBeenCalledWith(9, { providerMessageId: "sb-1", status: "SUCCESS" });
  });

  it("does not retry a used-up allowance, and the log says why", async () => {
    const sandbox = sandboxFake({ send: vi.fn(async () => Promise.reject(new SandboxLimitError(30))) as never });
    const { processor, job, logs } = worker(sandbox);
    await expect(processor.processEmailJob(job)).rejects.toThrow(/30 test emails/);
    expect(logs.update).toHaveBeenCalledWith(9, expect.objectContaining({ status: "FAILED" }));
  });
});
