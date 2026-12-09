// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  Contact,
  EmailProvider,
  MessageLog,
  NewMessageLog,
  PhoneSuppression,
  WorkflowEdge,
  WorkflowNode,
  WorkflowVersion,
} from "../domain";
import { RetryableStepError } from "../errors";
import { QuotaExceededError } from "../errors";
import type { ServiceHooks } from "../hooks";
import type { Logger } from "../logger";
import type { IMessageLogRepository, ISmsSender, SendSmsResult } from "../ports";
import { AutomationService } from "../services/automationService";
import {
  SmsSenderFactory,
  SmsStatusService,
  TwilioSender,
  twilioBlock,
  isTwilioSignature,
  twilioSignature,
  twilioStatus,
  twilioStatusCallbackUrl,
} from "../services/sms";
import { validateWorkflowGraph } from "../workflow-graph";
import { SMS_TEXT_LIMIT, fillSmsText, smsSize, validateSmsStep } from "../workflow-sms";
import { fakeExecutions } from "./fakes/executions";

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
type Node = Omit<WorkflowNode, "workflowId">;
const edge = (from: string, to: string): Omit<WorkflowEdge, "workflowId"> => ({
  id: `${from}-${to}`,
  sourceNodeId: from,
  targetNodeId: to,
  sourceHandle: null,
});

const SID = "AC0123456789abcdef0123456789abcdef";
const PHONE = "+38269000000";
const at = new Date();
const provider: EmailProvider = {
  id: 4, userId: "alice", name: "Texts", channel: "sms", type: "TWILIO", isActive: true,
  config: { accountSid: SID, authToken: "tok", from: "+14155552671" }, createdAt: at, updatedAt: at,
};
const OK: SendSmsResult = { success: true, messageId: "SM1", status: "SENT", segments: 1, raw: { sid: "SM1", status: "queued" } };

/** An in-memory message log with the repository's dedupe. */
function fakeMessageLogs() {
  const rows: MessageLog[] = [];
  const keys = new Map<string, number>();
  return {
    rows,
    createOnce: vi.fn(async (data: NewMessageLog, dedupeKey: string) => {
      const known = keys.get(dedupeKey);
      if (known !== undefined) return { log: rows.find((r) => r.id === known)!, created: false };
      const log = { status: "PENDING", isTest: false, sentAt: at, updatedAt: at, ...data, id: rows.length + 1 } as MessageLog;
      rows.push(log);
      keys.set(dedupeKey, log.id);
      return { log, created: true };
    }),
    // The repository's rule: the status only moves forward, `data` is merged.
    record: vi.fn(async (id: number, change: Parameters<IMessageLogRepository["record"]>[1]) => {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) return null;
      const row = rows[i];
      const { status, error, data, providerMessageId, segments } = change;
      const moves =
        status !== undefined && (row.status === "PENDING" || (row.status === "SENT" && status !== "SENT" && status !== "PENDING"));
      rows[i] = {
        ...row,
        ...(moves ? { status: status!, error: error ?? null } : {}),
        providerMessageId: row.providerMessageId ?? providerMessageId ?? null,
        segments: segments ?? row.segments ?? null,
        data: { ...(row.data ?? {}), ...(data ?? {}) },
      };
      return rows[i];
    }),
  };
}

/** An in-memory list of blocked numbers. */
function fakeSuppressions(seed: Array<{ phone: string; reason: PhoneSuppression["reason"] }> = []) {
  const rows = new Map(seed.map((s) => [s.phone, s.reason]));
  return {
    rows,
    find: vi.fn(async (_projectId: number, phone: string) =>
      rows.has(phone) ? ({ id: 1, projectId: 1, phone, reason: rows.get(phone)!, createdAt: at } as PhoneSuppression) : null,
    ),
    add: vi.fn(async (d: { projectId: number; phone: string; reason: PhoneSuppression["reason"]; detail?: string | null }) => {
      rows.set(d.phone, d.reason);
      return { id: 1, createdAt: at, ...d } as PhoneSuppression;
    }),
  };
}

/** trigger → sms → exit, in workflow 10 of project 1, contact 3. */
function setup(
  sms: Record<string, unknown>,
  {
    contact = {},
    smsProviderId = 4 as number | null,
    send = vi.fn(async (): Promise<SendSmsResult> => OK),
    withSms = true,
    suppressions = fakeSuppressions(),
    hooks,
    cap,
    emailsRecently = 0,
    textsRecently = 0,
  }: {
    /** `requireQuota` / `recordUsage`, when a test looks at them. */
    hooks?: { requireQuota: unknown; recordUsage: unknown };
    /** The workspace's frequency cap and what the contact got lately. */
    cap?: { emails: number; days: number };
    emailsRecently?: number;
    textsRecently?: number;
    contact?: Partial<Contact>;
    smsProviderId?: number | null;
    send?: ISmsSender["send"];
    withSms?: boolean;
    suppressions?: ReturnType<typeof fakeSuppressions>;
  } = {},
) {
  const nodes: Node[] = [
    { id: "t", type: "trigger", data: { event: "order_shipped" } },
    { id: "sms", type: "send_sms", data: sms },
    { id: "end", type: "exit", data: {} },
  ];
  const version: WorkflowVersion = {
    id: 1,
    workflowId: 10,
    version: 1,
    graph: { nodes, edges: [edge("t", "sms"), edge("sms", "end")] },
    settings: {},
    createdAt: new Date(),
  };
  const { repo: executions, runs, steps } = fakeExecutions();
  const messageLogs = fakeMessageLogs();
  const sendTriggeredEmail = vi.fn();
  const countEmails = vi.fn(async (_projectId: number, _email: string, _since: Date) => emailsRecently);
  const countTexts = vi.fn(async (_projectId: number, _phone: string, _since: Date) => textsRecently);
  const senderFor = vi.fn((_provider: EmailProvider): ISmsSender => ({ send }));
  const service = new AutomationService(
    {
      findById: async () => ({ id: 10, projectId: 1, status: "ACTIVE", activeVersionId: 1 }),
      getVersion: async () => version,
    } as never,
    executions,
    {
      findById: async () => ({
        id: 3, email: "ann@x.io", name: "Ann", phone: PHONE, locale: null, meta: { first_name: "Ann" }, ...contact,
      }),
    } as never,
    { record: vi.fn(), existsSince: vi.fn(), listSince: vi.fn() } as never,
    { add: vi.fn(async () => ({})) } as never,
    { sendTriggeredEmail } as never,
    quiet(),
    hooks as unknown as ServiceHooks | undefined,
    undefined,
    undefined,
    undefined,
    {
      projects: { findById: async () => ({ id: 1, automationSettings: cap ? { frequencyCap: cap } : {} }) } as never,
      sendCounts: { countAutomationSends: countEmails },
      messageCounts: { countAutomationSends: countTexts },
    },
    withSms
      ? {
          projects: { findById: async () => ({ id: 1, smsProviderId }) as never },
          providers: { findById: async (id: number) => (id === provider.id ? provider : null) },
          messageLogs,
          suppressions,
          senderFor,
          statusCallbackFor: (_provider, url, id) => twilioStatusCallbackUrl(url, id),
        }
      : null,
  );
  const start = (isTest = false) =>
    isTest
      ? service.startTestRun({ workflowId: 10, versionId: 1, contactId: 3, projectId: 1, event: { name: "order_shipped", payload: { order_id: "A-7" } } } as never)
      : service.triggerWorkflow({
          workflowId: 10,
          contactId: 3,
          projectId: 1,
          event: { name: "order_shipped", payload: { order_id: "A-7" } },
        });
  return { service, runs, steps, messageLogs, suppressions, send, senderFor, sendTriggeredEmail, countEmails, countTexts, start };
}

afterEach(() => vi.unstubAllGlobals());

describe("SMS step", () => {
  it("sends the filled text to the contact's phone through the workspace's SMS provider and logs it", async () => {
    const { service, runs, steps, messageLogs, send, senderFor, sendTriggeredEmail, start } = setup({
      text: "Hi {{contact.first_name}}, order {{event.order_id}} is on its way.",
    });
    await start();
    await service.processStep(1, "sms", "https://app.test");

    expect(senderFor).toHaveBeenCalledWith(provider);
    expect(send).toHaveBeenCalledWith({
      to: PHONE,
      text: "Hi Ann, order A-7 is on its way.",
      // The row's id is in the callback URL, so a report names its row.
      statusCallback: "https://app.test/api/webhooks/twilio?m=1",
    });
    expect(messageLogs.rows).toEqual([
      expect.objectContaining({
        projectId: 1, channel: "sms", contactId: 3, recipient: PHONE, providerId: 4,
        workflowExecutionId: 1, nodeId: "sms", isTest: false,
        status: "SENT", providerMessageId: "SM1", segments: 1, data: { twilio_response: { sid: "SM1", status: "queued" } },
      }),
    ]);
    // The text is not in the log.
    expect(JSON.stringify(messageLogs.rows)).not.toContain("on its way");
    expect(steps.get("1:sms")).toMatchObject({ status: "COMPLETED", result: { messageLogId: 1, segments: 1 } });
    expect(runs.get(1)).toMatchObject({ currentNodeId: "end" });
    expect(sendTriggeredEmail).not.toHaveBeenCalled();
  });

  it("sends without a status callback from an app URL Twilio cannot reach", async () => {
    const { service, send, start } = setup({ text: "hi" });
    await start();
    await service.processStep(1, "sms", "http://localhost:3001");
    expect(send).toHaveBeenCalledWith({ to: PHONE, text: "hi" });
  });

  it("the send's own answer does not undo a status callback that came first", async () => {
    const fixture = setup({ text: "hi" });
    // Twilio reports "delivered" while its answer to the send is still on its way back.
    const send = vi.fn(async (): Promise<SendSmsResult> => {
      await fixture.messageLogs.record(1, { status: "DELIVERED", providerMessageId: "SM1", data: { twilio_event: { MessageStatus: "delivered" } } });
      return OK;
    });
    fixture.senderFor.mockReturnValue({ send });
    await fixture.start();
    await fixture.service.processStep(1, "sms", "https://app.test");
    expect(fixture.messageLogs.rows[0]).toMatchObject({
      status: "DELIVERED",
      providerMessageId: "SM1",
      segments: 1,
      data: { twilio_event: { MessageStatus: "delivered" }, twilio_response: { sid: "SM1" } },
    });
  });

  it("skips a contact without a phone and goes on, sending and logging nothing", async () => {
    const { service, runs, steps, messageLogs, send, start } = setup({ text: "hi" }, { contact: { phone: null } });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    expect(send).not.toHaveBeenCalled();
    expect(messageLogs.rows).toEqual([]);
    expect(steps.get("1:sms")).toMatchObject({ status: "SKIPPED", result: { skipped: "no_phone" } });
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "end" });
  });

  it("fails the step when the workspace has no SMS provider", async () => {
    const { service, runs, steps, send, start } = setup({ text: "hi" }, { smsProviderId: null });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    expect(send).not.toHaveBeenCalled();
    expect(runs.get(1)).toMatchObject({ status: "FAILED", exitReason: "error" });
    expect(steps.get("1:sms")!.result!.error).toContain("no SMS provider");
  });

  it("fails the step on a host without the message log", async () => {
    const { service, steps, start } = setup({ text: "hi" }, { withSms: false });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    expect(steps.get("1:sms")!.result!.error).toContain("SMS is not set up");
  });

  it("a refusal a retry cannot change fails the step, and the log says why", async () => {
    const send = vi.fn(async (): Promise<SendSmsResult> => ({
      success: false, error: "The 'To' number is not a valid phone number (21211)", permanent: true, raw: { code: 21211 },
    }));
    const { service, runs, steps, messageLogs, start } = setup({ text: "hi" }, { send });
    await start();
    await service.processStep(1, "sms", "https://app.test", { attemptsMade: 0, attempts: 3 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(messageLogs.rows[0]).toMatchObject({
      status: "FAILED", error: "The 'To' number is not a valid phone number (21211)", data: { twilio_response: { code: 21211 } },
    });
    expect(runs.get(1)).toMatchObject({ status: "FAILED", exitReason: "error" });
    expect(steps.get("1:sms")!.result!.error).toContain("SMS was refused: The 'To' number is not a valid phone number");
  });

  it("with onError continue a refused SMS is skipped and the run goes on", async () => {
    const send = vi.fn(async (): Promise<SendSmsResult> => ({ success: false, error: "blocked (21610)", permanent: true }));
    const { service, runs, messageLogs, start } = setup({ text: "hi", onError: "continue" }, { send });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    expect(messageLogs.rows[0].status).toBe("FAILED");
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "end" });
  });

  it("no answer or a 5xx is retried: the row stays PENDING, and the retry sends through the same row", async () => {
    const send = vi
      .fn<ISmsSender["send"]>()
      .mockResolvedValueOnce({ success: false, error: "Could not reach Twilio: timeout", permanent: false })
      .mockResolvedValueOnce(OK);
    const { service, runs, messageLogs, start } = setup({ text: "hi" }, { send });
    await start();
    await expect(
      service.processStep(1, "sms", "https://app.test", { attemptsMade: 0, attempts: 3 }),
    ).rejects.toBeInstanceOf(RetryableStepError);
    expect(messageLogs.rows).toEqual([expect.objectContaining({ status: "PENDING" })]);
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "sms" });

    await service.processStep(1, "sms", "https://app.test", { attemptsMade: 1, attempts: 3 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(messageLogs.rows).toEqual([expect.objectContaining({ status: "SENT", providerMessageId: "SM1" })]);
    expect(runs.get(1)).toMatchObject({ currentNodeId: "end" });
  });

  it("on the last attempt a failure that could have passed is recorded as failed", async () => {
    const send = vi.fn(async (): Promise<SendSmsResult> => ({ success: false, error: "Twilio API error (status 503)", permanent: false }));
    const { service, messageLogs, start } = setup({ text: "hi" }, { send });
    await start();
    await service.processStep(1, "sms", "https://app.test", { attemptsMade: 2, attempts: 3 }).catch(() => {});
    expect(messageLogs.rows[0]).toMatchObject({ status: "FAILED", error: "Twilio API error (status 503)" });
  });

  it("a redelivered job does not send the SMS again", async () => {
    const { service, runs, steps, messageLogs, send, start } = setup({ text: "hi" });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    expect(send).toHaveBeenCalledTimes(1);

    // The same job again, as if the worker died before the step was marked done.
    runs.set(1, { ...runs.get(1)!, status: "RUNNING", currentNodeId: "sms", completedAt: null });
    steps.set("1:sms", { ...steps.get("1:sms")!, status: "PENDING", result: null });
    await service.processStep(1, "sms", "https://app.test");
    expect(send).toHaveBeenCalledTimes(1);
    expect(messageLogs.rows).toHaveLength(1);
    expect(steps.get("1:sms")).toMatchObject({ status: "COMPLETED", result: { messageLogId: 1, segments: 1 } });
  });

  it("a text that fills to nothing, or past the limit, fails the step instead of sending", async () => {
    const empty = setup({ text: "{{event.missing}}" });
    await empty.start();
    await empty.service.processStep(1, "sms", "https://app.test");
    expect(empty.send).not.toHaveBeenCalled();
    expect(empty.steps.get("1:sms")!.result!.error).toContain("empty after merge tags");

    const long = setup({ text: "{{contact.bio}}" }, { contact: { meta: { bio: "x".repeat(SMS_TEXT_LIMIT + 1) } } });
    await long.start();
    await long.service.processStep(1, "sms", "https://app.test");
    expect(long.send).not.toHaveBeenCalled();
    expect(long.steps.get("1:sms")!.result!.error).toContain(`the limit is ${SMS_TEXT_LIMIT}`);
    expect(long.messageLogs.rows).toEqual([]);
  });
});

describe("SMS step: opt-out and blocked numbers", () => {
  it("skips a contact who opted out of SMS and goes on; an email unsubscribe is not an SMS opt-out", async () => {
    const out = setup({ text: "hi" }, { contact: { smsOptedOut: true } });
    await out.start();
    await out.service.processStep(1, "sms", "https://app.test");
    expect(out.send).not.toHaveBeenCalled();
    expect(out.messageLogs.rows).toEqual([]);
    expect(out.steps.get("1:sms")).toMatchObject({ status: "SKIPPED", result: { skipped: "sms_opted_out" } });
    expect(out.runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "end" });

    const emailOnly = setup({ text: "hi" }, { contact: { unsubscribed: true } });
    await emailOnly.start();
    await emailOnly.service.processStep(1, "sms", "https://app.test");
    expect(emailOnly.send).toHaveBeenCalledTimes(1);
  });

  it("skips a number the provider refuses, with the reason it was blocked for", async () => {
    for (const [reason, skipped] of [["OPT_OUT", "sms_opted_out"], ["INVALID", "sms_invalid_number"]] as const) {
      const { service, steps, send, runs, start } = setup({ text: "hi" }, { suppressions: fakeSuppressions([{ phone: PHONE, reason }]) });
      await start();
      await service.processStep(1, "sms", "https://app.test");
      expect(send, reason).not.toHaveBeenCalled();
      expect(steps.get("1:sms"), reason).toMatchObject({ status: "SKIPPED", result: { skipped } });
      expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "end" });
    }
  });

  it("a lifecycle run is not ended by an SMS block: its emails still go out", async () => {
    const { service, runs, start } = setup({ text: "hi" }, { contact: { smsOptedOut: true } });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    expect(runs.get(1)!.status).toBe("RUNNING");
  });

  it("blocks the number when the provider says the recipient opted out, and skips instead of failing", async () => {
    const send = vi.fn(async (): Promise<SendSmsResult> => ({
      success: false, error: "Attempt to send to unsubscribed recipient (21610)", permanent: true, block: "OPT_OUT", raw: { code: 21610 },
    }));
    const { service, runs, steps, messageLogs, suppressions, start } = setup({ text: "hi" }, { send });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    expect(suppressions.add).toHaveBeenCalledWith({
      projectId: 1, phone: PHONE, reason: "OPT_OUT", detail: "Attempt to send to unsubscribed recipient (21610)",
    });
    expect(messageLogs.rows[0]).toMatchObject({ status: "FAILED", error: "Attempt to send to unsubscribed recipient (21610)" });
    expect(steps.get("1:sms")).toMatchObject({ status: "SKIPPED", result: { skipped: "sms_opted_out", messageLogId: 1 } });
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "end" });
  });

  it("blocks a number the provider calls invalid; a refusal for another reason blocks nothing", async () => {
    const invalid = vi.fn(async (): Promise<SendSmsResult> => ({ success: false, error: "not a mobile number (21614)", permanent: true, block: "INVALID" }));
    const a = setup({ text: "hi" }, { send: invalid });
    await a.start();
    await a.service.processStep(1, "sms", "https://app.test");
    expect(a.suppressions.rows.get(PHONE)).toBe("INVALID");
    expect(a.steps.get("1:sms")).toMatchObject({ status: "SKIPPED", result: { skipped: "sms_invalid_number" } });

    const other = vi.fn(async (): Promise<SendSmsResult> => ({ success: false, error: "Permission to send an SMS has not been enabled (21408)", permanent: true }));
    const b = setup({ text: "hi" }, { send: other });
    await b.start();
    await b.service.processStep(1, "sms", "https://app.test");
    expect(b.suppressions.add).not.toHaveBeenCalled();
    expect(b.runs.get(1)).toMatchObject({ status: "FAILED" });
  });

  it("the next automation does not ask the provider about a blocked number again", async () => {
    const suppressions = fakeSuppressions();
    const send = vi.fn(async (): Promise<SendSmsResult> => ({ success: false, error: "opted out (21610)", permanent: true, block: "OPT_OUT" }));
    const first = setup({ text: "hi" }, { send, suppressions });
    await first.start();
    await first.service.processStep(1, "sms", "https://app.test");
    const second = setup({ text: "again" }, { send, suppressions });
    await second.start();
    await second.service.processStep(1, "sms", "https://app.test");
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("SMS step: quota, usage and the frequency cap", () => {
  type Typed = { type: string };
  const hooksOf = (requireQuota = vi.fn(async (_action: Typed) => {})) => ({
    requireQuota,
    recordUsage: vi.fn(async (_event: Typed) => {}),
  });
  const ofType = (calls: unknown[][], type: string) => calls.filter(([first]) => (first as Typed).type === type);

  it("asks the plan before the send and records the SMS after it", async () => {
    const hooks = hooksOf();
    const { service, start } = setup({ text: "hi" }, { hooks });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    expect(hooks.requireQuota).toHaveBeenCalledWith({ type: "sms.send", projectId: 1 });
    expect(hooks.recordUsage).toHaveBeenCalledWith({ type: "sms.sent", projectId: 1, provider: "TWILIO", segments: 1 });
  });

  it("a plan refusal stops the step before anything is sent; the log row says why, and nothing is counted", async () => {
    const hooks = hooksOf(vi.fn(async (action: Typed) => {
      if (action.type === "sms.send") throw new QuotaExceededError("The Free plan includes 1,000 messages a month.");
    }));
    // `onError: continue` does not turn a plan refusal into a skip.
    const { service, runs, steps, messageLogs, send, start } = setup({ text: "hi", onError: "continue" }, { hooks });
    await start();
    await service.processStep(1, "sms", "https://app.test").catch(() => {});
    expect(send).not.toHaveBeenCalled();
    expect(messageLogs.rows[0]).toMatchObject({ status: "FAILED", error: "The Free plan includes 1,000 messages a month." });
    expect(hooks.recordUsage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "sms.sent" }));
    expect(runs.get(1)!.currentNodeId).toBe("sms");
    expect(steps.get("1:sms")?.status).not.toBe("SKIPPED");
  });

  it("a refused or failed SMS is not counted as sent", async () => {
    const hooks = hooksOf();
    const send = vi.fn(async (): Promise<SendSmsResult> => ({ success: false, error: "bad number (21211)", permanent: true }));
    const { service, start } = setup({ text: "hi" }, { hooks, send });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    expect(hooks.recordUsage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "sms.sent" }));
  });

  it("a redelivered job neither asks the plan nor counts the SMS again", async () => {
    const hooks = hooksOf();
    const { service, runs, steps, start } = setup({ text: "hi" }, { hooks });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    const asked = ofType(hooks.requireQuota.mock.calls, "sms.send").length;
    runs.set(1, { ...runs.get(1)!, status: "RUNNING", currentNodeId: "sms", completedAt: null });
    steps.set("1:sms", { ...steps.get("1:sms")!, status: "PENDING", result: null });
    await service.processStep(1, "sms", "https://app.test");
    expect(ofType(hooks.requireQuota.mock.calls, "sms.send")).toHaveLength(asked);
    expect(ofType(hooks.recordUsage.mock.calls, "sms.sent")).toHaveLength(1);
  });

  it("one frequency cap for both channels: emails and SMS the contact got are counted together", async () => {
    // Two emails and one SMS in the window, a cap of three: the next message is over it.
    const over = setup({ text: "hi" }, { cap: { emails: 3, days: 7 }, emailsRecently: 2, textsRecently: 1 });
    await over.start();
    await over.service.processStep(1, "sms", "https://app.test");
    expect(over.send).not.toHaveBeenCalled();
    expect(over.messageLogs.rows).toEqual([]);
    expect(over.steps.get("1:sms")).toMatchObject({ status: "SKIPPED", result: { skipped: "frequency_cap" } });
    expect(over.runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "end" });
    expect(over.countEmails.mock.calls[0].slice(0, 2)).toEqual([1, "ann@x.io"]);
    expect(over.countTexts.mock.calls[0].slice(0, 2)).toEqual([1, PHONE]);

    const under = setup({ text: "hi" }, { cap: { emails: 3, days: 7 }, emailsRecently: 1, textsRecently: 1 });
    await under.start();
    await under.service.processStep(1, "sms", "https://app.test");
    expect(under.send).toHaveBeenCalledTimes(1);
  });

  it("without a cap nothing is counted", async () => {
    const { service, send, countEmails, countTexts, start } = setup({ text: "hi" }, { emailsRecently: 99, textsRecently: 99 });
    await start();
    await service.processStep(1, "sms", "https://app.test");
    expect(send).toHaveBeenCalledTimes(1);
    expect(countEmails).not.toHaveBeenCalled();
    expect(countTexts).not.toHaveBeenCalled();
  });
});

describe("twilioBlock", () => {
  it("opt-out and invalid-number codes block; codes that can mean a phone switched off do not", () => {
    expect(twilioBlock(21610)).toBe("OPT_OUT");
    expect(twilioBlock("30630")).toBe("OPT_OUT");
    expect(twilioBlock(21211)).toBe("INVALID");
    expect(twilioBlock("21614")).toBe("INVALID");
    for (const code of [30003, 30005, 30006, 30007, 21408, 20003, undefined, null, ""]) expect(twilioBlock(code), String(code)).toBeUndefined();
  });
});

describe("validateSmsStep", () => {
  it("needs a text within the limit", () => {
    expect(validateSmsStep({ text: "hi" })).toEqual([]);
    expect(validateSmsStep({})).toEqual(["An SMS step has no text."]);
    expect(validateSmsStep({ text: "  " })).toEqual(["An SMS step has no text."]);
    expect(validateSmsStep({ text: "x".repeat(SMS_TEXT_LIMIT) })).toEqual([]);
    expect(validateSmsStep({ text: "x".repeat(SMS_TEXT_LIMIT + 1) })).toEqual([
      `An SMS step's text must be at most ${SMS_TEXT_LIMIT} characters.`,
    ]);
  });

  it("is a go-live check of the graph", () => {
    const check = validateWorkflowGraph(
      [
        { id: "t", type: "trigger", data: { event: "x" } },
        { id: "s", type: "send_sms", data: { text: "" } },
      ],
      [{ source: "t", target: "s" }],
    );
    expect(check.valid ? [] : check.reasons).toContain("An SMS step has no text.");
  });
});

describe("fillSmsText", () => {
  it("fills merge tags as plain text: nothing is escaped", () => {
    const data = { first_name: "Ann", contact: { phone: PHONE }, event: { note: "<b>5 & 6</b>", items: [1, 2] } };
    expect(fillSmsText("{{first_name}}: {{event.note}} {{ contact.phone }}", data)).toBe(`Ann: <b>5 & 6</b> ${PHONE}`);
    expect(fillSmsText("[{{event.missing}}] {{event.items}}", data)).toBe("[] [1,2]");
  });
});

describe("smsSize", () => {
  it("GSM-7: 160 in one message, then parts of 153", () => {
    expect(smsSize("")).toMatchObject({ encoding: "GSM-7", units: 0, segments: 0 });
    expect(smsSize("Hello")).toEqual({ encoding: "GSM-7", units: 5, segments: 1, perSegment: 160, nonGsm: [] });
    expect(smsSize("a".repeat(160))).toMatchObject({ segments: 1, perSegment: 160 });
    expect(smsSize("a".repeat(161))).toMatchObject({ segments: 2, perSegment: 153 });
    expect(smsSize("a".repeat(306))).toMatchObject({ segments: 2 });
    expect(smsSize("a".repeat(307))).toMatchObject({ segments: 3 });
  });

  it("an extended GSM character takes two", () => {
    expect(smsSize("€")).toMatchObject({ encoding: "GSM-7", units: 2 });
    expect(smsSize("[ok] {x}")).toMatchObject({ encoding: "GSM-7", units: 12 });
    expect(smsSize("a".repeat(159) + "€")).toMatchObject({ units: 161, segments: 2 });
  });

  it("letters with accents of the GSM alphabet stay GSM-7; a line break is one character", () => {
    expect(smsSize("Grüße, señor! Ça va?\nÅngström")).toMatchObject({ encoding: "GSM-7", nonGsm: [] });
  });

  it("one character outside the alphabet sends the whole message as UCS-2: 70, then parts of 67", () => {
    expect(smsSize("Привет")).toEqual({ encoding: "UCS-2", units: 6, segments: 1, perSegment: 70, nonGsm: ["П", "р", "и", "в", "е"] });
    expect(smsSize("a".repeat(69) + "ё")).toMatchObject({ encoding: "UCS-2", units: 70, segments: 1 });
    expect(smsSize("a".repeat(70) + "ё")).toMatchObject({ units: 71, segments: 2, perSegment: 67 });
    expect(smsSize("a".repeat(134) + "ё")).toMatchObject({ units: 135, segments: 3 });
  });

  it("names what forced UCS-2, each character once; an emoji counts as two units", () => {
    expect(smsSize("It’s here – it’s yours").nonGsm).toEqual(["’", "–"]);
    expect(smsSize("ok 👍")).toMatchObject({ encoding: "UCS-2", units: 5, nonGsm: ["👍"] });
    expect(smsSize("ç")).toMatchObject({ encoding: "UCS-2", nonGsm: ["ç"] });
  });
});

describe("TwilioSender", () => {
  const sender = (from = "+14155552671") => new TwilioSender({ accountSid: SID, authToken: "tok", from });
  const json = (body: unknown, status = 201) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  it("posts a form to the account's Messages with basic auth, and reads the answer", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      json({ sid: "SM9", status: "queued", num_segments: "2", body: "secret text", error_code: null }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await sender().send({ to: PHONE, text: "Hi & bye" });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`);
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(headers.Authorization).toBe(`Basic ${Buffer.from(`${SID}:tok`).toString("base64")}`);
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      To: PHONE,
      From: "+14155552671",
      Body: "Hi & bye",
    });
    expect(result).toEqual({
      success: true, messageId: "SM9", status: "SENT", segments: 2,
      // The message text Twilio echoes is not kept.
      raw: { sid: "SM9", status: "queued", num_segments: "2" },
    });
  });

  it("sends a Messaging Service SID in its own parameter, and the status callback when there is one", async () => {
    const MG = "MG0123456789abcdef0123456789abcdef";
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json({ sid: "SM9", status: "accepted", num_segments: "0" }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await sender(MG).send({ to: PHONE, text: "hi", statusCallback: "https://app.test/api/webhooks/twilio" });
    expect(Object.fromEntries(new URLSearchParams(fetchMock.mock.calls[0][1].body as string))).toEqual({
      To: PHONE,
      MessagingServiceSid: MG,
      Body: "hi",
      StatusCallback: "https://app.test/api/webhooks/twilio",
    });
    // "0" parts: not known yet for a Messaging Service.
    expect(result).toMatchObject({ success: true, status: "SENT", segments: null });
  });

  it("a sender name goes in From", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json({ sid: "SM9", status: "queued" }));
    vi.stubGlobal("fetch", fetchMock);
    await sender("Senlo").send({ to: PHONE, text: "hi" });
    expect(new URLSearchParams(fetchMock.mock.calls[0][1].body as string).get("From")).toBe("Senlo");
  });

  it("a 4xx is a refusal a retry cannot change, with Twilio's reason and code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      json({ code: 21211, message: "The 'To' number is not a valid phone number", more_info: "https://www.twilio.com/docs/errors/21211", status: 400 }, 400),
    ));
    expect(await sender().send({ to: "+1", text: "hi" })).toEqual({
      success: false,
      error: "The 'To' number is not a valid phone number (21211)",
      permanent: true,
      // Not a number that gets SMS: the caller blocks it.
      block: "INVALID",
      raw: { code: 21211, more_info: "https://www.twilio.com/docs/errors/21211", status: 400 },
    });
  });

  it("says when a refusal is an opt-out: the caller blocks the number", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ code: 21610, message: "Attempt to send to unsubscribed recipient", status: 400 }, 400)));
    expect(await sender().send({ to: PHONE, text: "hi" })).toMatchObject({ success: false, permanent: true, block: "OPT_OUT" });
    vi.stubGlobal("fetch", vi.fn(async () => json({ code: 21408, message: "Permission to send an SMS has not been enabled", status: 400 }, 400)));
    expect(await sender().send({ to: PHONE, text: "hi" })).not.toHaveProperty("block");
  });

  it("a 5xx, a 429 and no answer at all may pass on a retry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("oops", { status: 503 })));
    expect(await sender().send({ to: PHONE, text: "hi" })).toMatchObject({ success: false, permanent: false, error: "Twilio API error (status 503)" });
    vi.stubGlobal("fetch", vi.fn(async () => json({ code: 20429, message: "Too Many Requests" }, 429)));
    expect(await sender().send({ to: PHONE, text: "hi" })).toMatchObject({ success: false, permanent: false });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect(await sender().send({ to: PHONE, text: "hi" })).toEqual({
      success: false, error: "Could not reach Twilio: fetch failed", permanent: false,
    });
  });

  it("a 2xx whose message Twilio already marked failed is a refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ sid: "SM9", status: "failed", error_code: 30007, error_message: "Carrier violation" })));
    expect(await sender().send({ to: PHONE, text: "hi" })).toMatchObject({ success: false, permanent: true, error: "Carrier violation" });
  });

  it("verify: fetches the account; a wrong pair or an account that is not active is refused", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json({ sid: SID, status: "active" }, 200));
    vi.stubGlobal("fetch", fetchMock);
    expect(await sender().verify()).toEqual({ status: "valid" });
    expect(fetchMock.mock.calls[0][0]).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}.json`);
    expect((fetchMock.mock.calls[0][1].headers as Record<string, string>).Authorization).toMatch(/^Basic /);

    vi.stubGlobal("fetch", vi.fn(async () => json({ code: 20003, message: "Authenticate", status: 401 }, 401)));
    expect(await sender().verify()).toMatchObject({ status: "invalid", message: expect.stringContaining("rejected the Account SID and Auth Token") });
    vi.stubGlobal("fetch", vi.fn(async () => json({ sid: SID, status: "suspended" }, 200)));
    expect(await sender().verify()).toMatchObject({ status: "invalid", message: expect.stringContaining("suspended") });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    expect(await sender().verify()).toMatchObject({ status: "unknown" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect(await sender().verify()).toMatchObject({ status: "unknown" });
  });
});

describe("twilioStatus", () => {
  it("maps Twilio's statuses onto the log's", () => {
    for (const s of ["queued", "accepted", "scheduled", "sending", "sent"]) expect(twilioStatus(s), s).toBe("SENT");
    expect(twilioStatus("delivered")).toBe("DELIVERED");
    for (const s of ["failed", "undelivered", "canceled"]) expect(twilioStatus(s), s).toBe("FAILED");
    for (const s of ["receiving", "received", "something_new", undefined]) expect(twilioStatus(s), String(s)).toBeNull();
  });
});

describe("SmsSenderFactory", () => {
  it("builds a Twilio sender, and refuses an email provider, an incomplete or an unreadable config", () => {
    expect(SmsSenderFactory.create(provider)).toBeInstanceOf(TwilioSender);
    expect(() => SmsSenderFactory.create({ ...provider, channel: "email", type: "RESEND" })).toThrow("sends email, not SMS");
    expect(() => SmsSenderFactory.create({ ...provider, config: { accountSid: SID } })).toThrow("are required");
    expect(() => SmsSenderFactory.create({ ...provider, config: {}, configUnreadable: true })).toThrow();
  });
});

describe("twilioStatusCallbackUrl", () => {
  it("is the webhook route on the app's URL, with the log row's id", () => {
    expect(twilioStatusCallbackUrl("https://senlo.io", 31)).toBe("https://senlo.io/api/webhooks/twilio?m=31");
    expect(twilioStatusCallbackUrl("https://app.example.com/some/path/", 2)).toBe("https://app.example.com/api/webhooks/twilio?m=2");
    expect(twilioStatusCallbackUrl("http://203.0.113.9:8080", 2)).toBe("http://203.0.113.9:8080/api/webhooks/twilio?m=2");
  });

  it("is nothing for a URL Twilio cannot reach or that is not one", () => {
    for (const url of ["http://localhost:3001", "http://127.0.0.1:3001", "https://senlo.local", "http://[::1]:3001", "", "not a url", "ftp://x.io"]) {
      expect(twilioStatusCallbackUrl(url, 1), url).toBeUndefined();
    }
  });
});

describe("Twilio request signature", () => {
  // Twilio's own examples: the signature each of its SDKs is tested against.
  const url = "https://mycompany.com/myapp.php?foo=1&bar=2";
  const params = (number: string): Array<[string, string]> => [
    ["CallSid", "CA1234567890ABCDE"],
    ["Caller", number],
    ["Digits", "1234"],
    ["From", number],
    ["To", "+18005551212"],
  ];

  it("matches Twilio's published signatures", async () => {
    expect(await twilioSignature("12345", url, params("+14158675309"))).toBe("RSOYDt4T1cUTdK1PDd93/VVr8B8=");
    expect(await twilioSignature("12345", url, params("+12349013030"))).toBe("0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
  });

  it("does not depend on the order the parameters came in", async () => {
    expect(await twilioSignature("12345", url, [...params("+14158675309")].reverse())).toBe("RSOYDt4T1cUTdK1PDd93/VVr8B8=");
  });

  it("fails for another token, another URL, a changed or an added parameter", async () => {
    const good = "RSOYDt4T1cUTdK1PDd93/VVr8B8=";
    const p = params("+14158675309");
    expect(await isTwilioSignature("12345", url, p, good)).toBe(true);
    expect(await isTwilioSignature("12346", url, p, good)).toBe(false);
    expect(await isTwilioSignature("12345", url.replace("https", "http"), p, good)).toBe(false);
    expect(await isTwilioSignature("12345", url, [...p, ["Extra", "1"]], good)).toBe(false);
    expect(await isTwilioSignature("12345", url, p.map(([k, v]) => [k, k === "Digits" ? "9999" : v] as [string, string]), good)).toBe(false);
    expect(await isTwilioSignature("12345", url, p, "")).toBe(false);
  });
});

describe("SmsStatusService: Twilio status callbacks", () => {
  const APP = "https://app.test";
  const URL_31 = `${APP}/api/webhooks/twilio?m=1`;
  const body = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
  const signed = async (fields: Record<string, string>, url = URL_31, token = "tok") => ({
    "X-Twilio-Signature": await twilioSignature(token, url, Object.entries(fields)),
  });

  async function setupStatus(row: Partial<MessageLog> = {}) {
    const suppressions = fakeSuppressions();
    const messageLogs = fakeMessageLogs();
    await messageLogs.createOnce({ projectId: 1, channel: "sms", recipient: PHONE, providerId: 4 }, "wf-1-sms");
    Object.assign(messageLogs.rows[0], { status: "SENT", providerMessageId: "SM1", ...row });
    const findById = vi.fn(async (id: number) => messageLogs.rows.find((r) => r.id === id) ?? null);
    const logger = quiet();
    const service = new SmsStatusService(
      {
        messageLogs: { findById, record: messageLogs.record },
        providers: { findById: async (id) => (id === 4 ? provider : null) },
        suppressions,
      },
      APP,
      logger,
    );
    return { service, messageLogs, suppressions, logger };
  }

  it("a signed delivered report moves the row to DELIVERED", async () => {
    const { service, messageLogs } = await setupStatus();
    const fields = { AccountSid: SID, MessageSid: "SM1", MessageStatus: "delivered", To: PHONE, From: "+14155552671", RawDlrDoneDate: "2612081601" };
    const result = await service.handleTwilio(body(fields), await signed(fields), URL_31);
    expect(result).toMatchObject({ status: "processed", changed: true });
    expect(messageLogs.rows[0]).toMatchObject({
      status: "DELIVERED",
      // Phone numbers are not copied into the log's data.
      data: { twilio_event: { MessageSid: "SM1", MessageStatus: "delivered", RawDlrDoneDate: "2612081601" } },
    });
    expect(JSON.stringify(messageLogs.rows[0].data)).not.toContain(PHONE);
  });

  it("a failed or undelivered report records Twilio's error code", async () => {
    for (const MessageStatus of ["undelivered", "failed"]) {
      const { service, messageLogs } = await setupStatus();
      const fields = { MessageSid: "SM1", MessageStatus, ErrorCode: "30003" };
      await service.handleTwilio(body(fields), await signed(fields), URL_31);
      expect(messageLogs.rows[0], MessageStatus).toMatchObject({ status: "FAILED", error: "Twilio error 30003" });
    }
  });

  it("a report that the recipient opted out, or that the number is not one, blocks the number", async () => {
    for (const [ErrorCode, reason] of [["30630", "OPT_OUT"], ["21610", "OPT_OUT"], ["21614", "INVALID"]] as const) {
      const { service, suppressions } = await setupStatus();
      const fields = { MessageSid: "SM1", MessageStatus: "undelivered", ErrorCode };
      await service.handleTwilio(body(fields), await signed(fields), URL_31);
      expect(suppressions.add, ErrorCode).toHaveBeenCalledWith({ projectId: 1, phone: PHONE, reason, detail: `Twilio error ${ErrorCode}` });
    }
    // An unreachable phone may be reachable tomorrow; a delivered message blocks nothing.
    const harmless: Array<Record<string, string>> = [
      { MessageSid: "SM1", MessageStatus: "undelivered", ErrorCode: "30003" },
      { MessageSid: "SM1", MessageStatus: "delivered" },
    ];
    for (const fields of harmless) {
      const { service, suppressions } = await setupStatus();
      await service.handleTwilio(body(fields), await signed(fields), URL_31);
      expect(suppressions.add).not.toHaveBeenCalled();
    }
  });

  it("verifies behind a proxy: the request arrived at another host than the one Twilio signed", async () => {
    const { service, messageLogs } = await setupStatus();
    const fields = { MessageSid: "SM1", MessageStatus: "delivered" };
    const result = await service.handleTwilio(body(fields), await signed(fields), "http://localhost:3001/api/webhooks/twilio?m=1");
    expect(result.status).toBe("processed");
    expect(messageLogs.rows[0].status).toBe("DELIVERED");
  });

  it("rejects a wrong or missing signature and changes nothing", async () => {
    const { service, messageLogs, logger } = await setupStatus();
    const fields = { MessageSid: "SM1", MessageStatus: "delivered" };
    const attempts: Array<Record<string, string>> = [
      {},
      { "x-twilio-signature": "AAAA" },
      await signed(fields, URL_31, "another-token"),
      await signed({ ...fields, MessageStatus: "sent" }),
    ];
    for (const headers of attempts) {
      expect(await service.handleTwilio(body(fields), headers, URL_31)).toEqual({ status: "rejected", reason: "invalid_signature" });
    }
    expect(messageLogs.rows[0].status).toBe("SENT");
    expect(messageLogs.record).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it("a signature for one row does not open another: the row's id is part of what is signed", async () => {
    const { service, messageLogs } = await setupStatus();
    await messageLogs.createOnce({ projectId: 1, channel: "sms", recipient: PHONE, providerId: 4 }, "wf-2-sms");
    const fields = { MessageSid: "SM1", MessageStatus: "failed" };
    const result = await service.handleTwilio(body(fields), await signed(fields), `${APP}/api/webhooks/twilio?m=2`);
    expect(result).toEqual({ status: "rejected", reason: "invalid_signature" });
  });

  it("reports arriving out of order never move a row backwards", async () => {
    const { service, messageLogs } = await setupStatus({ status: "DELIVERED" });
    const fields = { MessageSid: "SM1", MessageStatus: "sent" };
    const late = await service.handleTwilio(body(fields), await signed(fields), URL_31);
    expect(late).toMatchObject({ status: "processed", changed: false });
    expect(messageLogs.rows[0].status).toBe("DELIVERED");
  });

  it("a report that beats the send's own answer fills in the message id", async () => {
    const { service, messageLogs } = await setupStatus({ status: "PENDING", providerMessageId: null });
    const fields = { MessageSid: "SM77", MessageStatus: "sent" };
    await service.handleTwilio(body(fields), await signed(fields), URL_31);
    expect(messageLogs.rows[0]).toMatchObject({ status: "SENT", providerMessageId: "SM77" });
  });

  it("ignores what it has nothing to do with, and refuses what it cannot read", async () => {
    const { service, messageLogs } = await setupStatus();
    const fields = { MessageSid: "SM1", MessageStatus: "delivered" };
    const headers = await signed(fields);
    expect(await service.handleTwilio(body(fields), headers, `${APP}/api/webhooks/twilio?m=99`)).toEqual({ status: "ignored", reason: "unknown_message" });
    expect(await service.handleTwilio(body(fields), headers, `${APP}/api/webhooks/twilio`)).toEqual({ status: "rejected", reason: "invalid_payload" });
    expect(await service.handleTwilio(body({ MessageStatus: "delivered" }), headers, URL_31)).toEqual({ status: "rejected", reason: "invalid_payload" });

    // Signed, but about another message than the row's.
    const other = { MessageSid: "SM-other", MessageStatus: "delivered" };
    expect(await service.handleTwilio(body(other), await signed(other), URL_31)).toEqual({ status: "ignored", reason: "message_mismatch" });
    // A status that is not an outbound one.
    const inbound = { MessageSid: "SM1", MessageStatus: "received" };
    expect(await service.handleTwilio(body(inbound), await signed(inbound), URL_31)).toEqual({ status: "ignored", reason: "untracked_status" });
    expect(messageLogs.rows[0].status).toBe("SENT");

    // The provider is gone: its token cannot check anything.
    const gone = await setupStatus({ providerId: null });
    expect(await gone.service.handleTwilio(body(fields), headers, URL_31)).toEqual({ status: "ignored", reason: "no_provider" });
    // A host without the message log.
    const none = new SmsStatusService({ messageLogs: null, providers: { findById: async () => null } }, APP, quiet());
    expect(await none.handleTwilio(body(fields), headers, URL_31)).toEqual({ status: "ignored", reason: "not_set_up" });
  });
});
