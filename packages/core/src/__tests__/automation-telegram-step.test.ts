// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkflowEdge, WorkflowNode, WorkflowVersion } from "../domain";
import type { Logger } from "../logger";
import { RetryableStepError } from "../errors";
import { AutomationService } from "../services/automationService";
import { exportSecretSteps, instantiateWorkflowExport } from "../workflow-export";
import { validateWorkflowGraph } from "../workflow-graph";
import {
  TELEGRAM_TEXT_LIMIT,
  escapeTelegramHtml,
  fillTelegramText,
  isTelegramBotToken,
  isTelegramChatId,
  telegramChatIdParam,
  validateTelegramStep,
} from "../workflow-telegram";
import { fakeExecutions } from "./fakes/executions";

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
type Node = Omit<WorkflowNode, "workflowId">;
const edge = (from: string, to: string): Omit<WorkflowEdge, "workflowId"> => ({
  id: `${from}-${to}`,
  sourceNodeId: from,
  targetNodeId: to,
  sourceHandle: null,
});

// Built from pieces: a whole bot token in a file is what secret scanners look for.
const TOKEN = ["1000001", ["fake", "x".repeat(32)].join("_")].join(":");
const SEND = `https://api.telegram.org/bot${TOKEN}/sendMessage`;

/** trigger → telegram → exit, in workflow 10 of project 1, contact 3. */
function setup(telegram: Record<string, unknown>) {
  const nodes: Node[] = [
    { id: "t", type: "trigger", data: { event: "plan_upgraded" } },
    { id: "tg", type: "send_telegram", data: telegram },
    { id: "end", type: "exit", data: {} },
  ];
  const version: WorkflowVersion = {
    id: 1,
    workflowId: 10,
    version: 1,
    graph: { nodes, edges: [edge("t", "tg"), edge("tg", "end")] },
    settings: {},
    createdAt: new Date(),
  };
  const { repo: executions, runs, steps } = fakeExecutions();
  const openSecret = vi.fn(async (token: string) => (token.startsWith("sealed:") ? token.slice(7) : null));
  const sendTriggeredEmail = vi.fn();
  const service = new AutomationService(
    {
      findById: async () => ({ id: 10, projectId: 1, status: "ACTIVE", activeVersionId: 1 }),
      getVersion: async () => version,
      openSecret,
    } as never,
    executions,
    { findById: async () => ({ id: 3, email: "ann@x.io", name: "Ann", locale: null, meta: { plan: "pro" } }) } as never,
    { record: vi.fn(), existsSince: vi.fn(), listSince: vi.fn() } as never,
    { add: vi.fn(async () => ({})) } as never,
    { sendTriggeredEmail } as never,
    quiet(),
  );
  const start = () =>
    service.triggerWorkflow({
      workflowId: 10,
      contactId: 3,
      projectId: 1,
      event: { name: "plan_upgraded", payload: { plan: "team", note: '<a href="https://evil.example">x</a> & co' } },
    });
  return { service, runs, steps, sendTriggeredEmail, start };
}

const sent = () =>
  new Response(JSON.stringify({ ok: true, result: { message_id: 77, chat: { id: -100555 }, text: "the whole text" } }), {
    status: 200,
  });
const step = (extra: Record<string, unknown> = {}) => ({
  botTokenSealed: `sealed:${TOKEN}`,
  chatId: "-100555",
  text: "hi",
  ...extra,
});

afterEach(() => vi.unstubAllGlobals());

describe("Telegram message step", () => {
  it("sends the filled text as HTML through the opened bot token; only the ids are kept", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => sent());
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, sendTriggeredEmail, start } = setup(
      step({ text: "<b>{{contact.email}}</b> moved to {{event.plan}}" }),
    );
    await start();
    await service.processStep(1, "tg", "https://app.test");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(SEND);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      chat_id: -100555,
      text: "<b>ann@x.io</b> moved to team",
      parse_mode: "HTML",
    });

    expect(runs.get(1)!.context.steps.tg).toEqual({ status: 200, body: { message_id: 77, chat_id: -100555 } });
    expect(runs.get(1)).toMatchObject({ currentNodeId: "end" });
    expect(steps.get("1:tg")).toMatchObject({ status: "COMPLETED", result: { status: 200 } });
    expect(sendTriggeredEmail).not.toHaveBeenCalled();
  });

  it("a public chat's @username goes as text", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => sent());
    vi.stubGlobal("fetch", fetchMock);
    const { service, start } = setup(step({ chatId: " @team_alerts " }));
    await start();
    await service.processStep(1, "tg", "https://app.test");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).chat_id).toBe("@team_alerts");
  });

  it("escapes filled values, so an event cannot add a tag or a link", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => sent());
    vi.stubGlobal("fetch", fetchMock);
    const { service, start } = setup(step({ text: '<a href="https://x.io">open</a> {{event.note}}' }));
    await start();
    await service.processStep(1, "tg", "https://app.test");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).text).toBe(
      '<a href="https://x.io">open</a> &lt;a href=&quot;https://evil.example&quot;&gt;x&lt;/a&gt; &amp; co',
    );
  });

  it("a 4xx fails the step with Telegram's description", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: false, error_code: 403, description: "Forbidden: bot was kicked from the group chat" }), {
            status: 403,
          }),
      ),
    );
    const { service, runs, steps, start } = setup(step());
    await start();
    await service.processStep(1, "tg", "https://app.test");
    expect(runs.get(1)).toMatchObject({ status: "FAILED", exitReason: "error" });
    expect(steps.get("1:tg")!.result!.error).toContain("Telegram answered 403: Forbidden: bot was kicked from the group chat");
  });

  it("says the new chat id when the group became a supergroup", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ok: false,
              error_code: 400,
              description: "Bad Request: group chat was upgraded to a supergroup chat",
              parameters: { migrate_to_chat_id: -100999 },
            }),
            { status: 400 },
          ),
      ),
    );
    const { service, steps, start } = setup(step());
    await start();
    await service.processStep(1, "tg", "https://app.test");
    expect(steps.get("1:tg")!.result!.error).toContain("use chat id -100999");
  });

  it("with onError continue a refused message is skipped and the run goes on", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: false, description: "Bad Request: chat not found" }), { status: 400 })));
    const { service, runs, start } = setup(step({ onError: "continue" }));
    await start();
    await service.processStep(1, "tg", "https://app.test");
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "end" });
  });

  it("a 429 or a 5xx is retried while attempts remain", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 5 } }), { status: 429 })),
    );
    const { service, runs, start } = setup(step());
    await start();
    await expect(
      service.processStep(1, "tg", "https://app.test", { attemptsMade: 0, attempts: 3 }),
    ).rejects.toBeInstanceOf(RetryableStepError);
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "tg" });
  });

  it("never lets the token into an error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        throw new TypeError(`fetch failed for ${url}`);
      }),
    );
    const { service, start } = setup(step());
    await start();
    const error = await service
      .processStep(1, "tg", "https://app.test", { attemptsMade: 0, attempts: 3 })
      .catch((e: Error) => e);
    expect(error).toBeInstanceOf(RetryableStepError);
    expect((error as Error).message).not.toContain(TOKEN);
    expect((error as Error).message).toContain("<bot token>");
  });

  it("a redelivered job does not send the message again", async () => {
    const fetchMock = vi.fn(async () => sent());
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, start } = setup(step());
    await start();
    await service.processStep(1, "tg", "https://app.test");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    runs.set(1, { ...runs.get(1)!, status: "RUNNING", currentNodeId: "tg", completedAt: null });
    steps.set("1:tg", { ...steps.get("1:tg")!, status: "PENDING", result: { response: { status: 200, body: { message_id: 77 } } } });
    await service.processStep(1, "tg", "https://app.test");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a bot token that cannot be decrypted fails the step without calling anything", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, start } = setup(step({ botTokenSealed: "from-another-key" }));
    await start();
    await service.processStep(1, "tg", "https://app.test");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(runs.get(1)).toMatchObject({ status: "FAILED", exitReason: "error" });
    expect(steps.get("1:tg")!.result!.error).toContain("bot token cannot be decrypted");
  });
});

describe("Telegram checks", () => {
  it("knows a bot token and a chat id", () => {
    expect(isTelegramBotToken(TOKEN)).toBe(true);
    expect(isTelegramBotToken(` ${TOKEN} `)).toBe(true);
    expect(isTelegramBotToken("1000001")).toBe(false);
    expect(isTelegramBotToken("abc:" + "x".repeat(35))).toBe(false);
    expect(isTelegramBotToken("1000001:short")).toBe(false);
    expect(isTelegramChatId("-1001234567890")).toBe(true);
    expect(isTelegramChatId("123456")).toBe(true);
    expect(isTelegramChatId("@team_alerts")).toBe(true);
    expect(isTelegramChatId("@ab")).toBe(false);
    expect(isTelegramChatId("team")).toBe(false);
    expect(isTelegramChatId("https://t.me/team")).toBe(false);
    expect(telegramChatIdParam(" -100555 ")).toBe(-100555);
    expect(telegramChatIdParam("@team_alerts")).toBe("@team_alerts");
  });

  it("a step needs a token, a chat id and a text", () => {
    expect(validateTelegramStep(step())).toEqual([]);
    expect(validateTelegramStep({ botToken: TOKEN, chatId: "@team_alerts", text: "hi" })).toEqual([]);
    expect(validateTelegramStep({ chatId: "-1", text: "hi" })).toEqual(["A Telegram message has no bot token; enter it."]);
    expect(validateTelegramStep(step({ chatId: "" }))).toEqual(["A Telegram message has no chat id."]);
    expect(validateTelegramStep(step({ chatId: "team" }))).toEqual([
      "A Telegram message's chat id must be a number (like -1001234567890) or a public chat's @username.",
    ]);
    expect(validateTelegramStep(step({ botTokenSealed: undefined, botToken: "nope" }))).toEqual([
      "A Telegram message's bot token must look like 123456789:AA… (the token @BotFather gives).",
    ]);
    expect(validateTelegramStep(step({ text: "x".repeat(TELEGRAM_TEXT_LIMIT + 1) }))).toEqual([
      `A Telegram message's text must be at most ${TELEGRAM_TEXT_LIMIT} characters.`,
    ]);
    expect(validateTelegramStep(undefined)).toHaveLength(3);
  });

  it("is part of the go-live check of the graph", () => {
    const graph = (data: Record<string, unknown>) =>
      validateWorkflowGraph(
        [
          { id: "t", type: "trigger", data: { event: "x" } },
          { id: "g", type: "send_telegram", data },
        ],
        [{ source: "t", target: "g" }],
      );
    expect(graph(step())).toEqual({ valid: true });
    expect(graph({ chatId: "-1", text: "hi" })).toEqual({
      valid: false,
      reasons: ["A Telegram message has no bot token; enter it."],
    });
  });
});

describe("fillTelegramText", () => {
  it("fills merge tags, escapes only values, leaves the author's HTML alone", () => {
    const data = { contact: { email: "a@b.io" }, event: { total: 42, items: [1, 2], name: '<i>"x"</i> & y' } };
    expect(fillTelegramText("<b>{{ contact.email }}</b> paid {{event.total}} for {{event.items}}{{event.none}}", data)).toBe(
      "<b>a@b.io</b> paid 42 for [1,2]",
    );
    expect(fillTelegramText("{{event.name}}", data)).toBe("&lt;i&gt;&quot;x&quot;&lt;/i&gt; &amp; y");
    expect(escapeTelegramHtml("https://x.io/a_b?c=d&e=f")).toBe("https://x.io/a_b?c=d&amp;e=f");
  });
});

describe("Telegram steps in an export", () => {
  const exp = {
    format: "senlo.workflow",
    version: 1,
    name: "W",
    settings: {},
    nodes: [{ id: "g", type: "send_telegram", data: { botToken: TOKEN, botTokenSealed: "tok", chatId: "-1", text: "hi" } }],
    edges: [],
  };

  it("lists a Telegram step without a token, naming the token", () => {
    expect(exportSecretSteps(exp)).toEqual([]);
    expect(exportSecretSteps({ nodes: [{ id: "g", type: "send_telegram", data: { chatId: "-1", text: "hi" } }] })).toEqual([
      { nodeId: "g", label: "Telegram message", secretName: "bot token" },
    ]);
  });

  it("an import takes a clear token in (the service seals it on save), never a sealed one; the chat id stays", () => {
    let n = 0;
    const graph = instantiateWorkflowExport(exp as never, new Map(), () => `n${++n}`);
    expect(graph.nodes[0].data).toEqual({ botToken: TOKEN, chatId: "-1", text: "hi" });
  });
});
