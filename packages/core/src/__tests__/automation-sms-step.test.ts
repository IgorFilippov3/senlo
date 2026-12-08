// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Contact, EmailProvider, MessageLog, NewMessageLog, WorkflowEdge, WorkflowNode, WorkflowVersion } from "../domain";
import { RetryableStepError } from "../errors";
import type { Logger } from "../logger";
import type { ISmsSender, SendSmsResult } from "../ports";
import { AutomationService } from "../services/automationService";
import { SmsSenderFactory, TwilioSender, twilioStatus } from "../services/sms";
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
    update: vi.fn(async (id: number, data: Partial<MessageLog>) => {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) return null;
      rows[i] = { ...rows[i], ...data };
      return rows[i];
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
  }: { contact?: Partial<Contact>; smsProviderId?: number | null; send?: ISmsSender["send"]; withSms?: boolean } = {},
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
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    withSms
      ? {
          projects: { findById: async () => ({ id: 1, smsProviderId }) as never },
          providers: { findById: async (id: number) => (id === provider.id ? provider : null) },
          messageLogs,
          senderFor,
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
  return { service, runs, steps, messageLogs, send, senderFor, sendTriggeredEmail, start };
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
    expect(send).toHaveBeenCalledWith({ to: PHONE, text: "Hi Ann, order A-7 is on its way." });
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
      raw: { code: 21211, more_info: "https://www.twilio.com/docs/errors/21211", status: 400 },
    });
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
