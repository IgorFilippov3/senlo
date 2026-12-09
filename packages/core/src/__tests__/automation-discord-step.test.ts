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
  DISCORD_TEXT_LIMIT,
  discordAllowedMentions,
  discordExecuteUrl,
  escapeDiscordText,
  fillDiscordText,
  isDiscordWebhookUrl,
  validateDiscordStep,
} from "../workflow-discord";
import { fakeExecutions } from "./fakes/executions";

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
type Node = Omit<WorkflowNode, "workflowId">;
const edge = (from: string, to: string): Omit<WorkflowEdge, "workflowId"> => ({
  id: `${from}-${to}`,
  sourceNodeId: from,
  targetNodeId: to,
  sourceHandle: null,
});

// Built from pieces: a whole webhook URL in a file is what secret scanners look for.
const BASE = ["https:", "", "discord.com", "api", "webhooks"].join("/");
const HOOK = [BASE, "1000", ["fake", "token"].join("-")].join("/");

/** trigger → discord → exit, in workflow 10 of project 1, contact 3. */
function setup(discord: Record<string, unknown>) {
  const nodes: Node[] = [
    { id: "t", type: "trigger", data: { event: "plan_upgraded" } },
    { id: "dc", type: "send_discord", data: discord },
    { id: "end", type: "exit", data: {} },
  ];
  const version: WorkflowVersion = {
    id: 1,
    workflowId: 10,
    version: 1,
    graph: { nodes, edges: [edge("t", "dc"), edge("dc", "end")] },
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
      event: { name: "plan_upgraded", payload: { plan: "team", note: "@everyone [win](https://evil.example) <@42>" } },
    });
  return { service, runs, steps, openSecret, sendTriggeredEmail, start };
}

const saved = (body: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ id: "900", channel_id: "800", content: "the whole text", ...body }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

afterEach(() => vi.unstubAllGlobals());

describe("Discord message step", () => {
  it("posts the filled text to the opened webhook URL with wait=true; only the message's ids are kept", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => saved());
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, sendTriggeredEmail, start } = setup({
      webhookSealed: `sealed:${HOOK}`,
      text: "**{{contact.email}}** moved to {{event.plan}}",
    });
    await start();
    await service.processStep(1, "dc", "https://app.test");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${HOOK}?wait=true`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({
      content: "**ann@x.io** moved to team",
      allowed_mentions: { parse: [], users: [], roles: [] },
    });

    expect(runs.get(1)!.context.steps.dc).toEqual({ status: 200, body: { id: "900", channel_id: "800" } });
    expect(runs.get(1)).toMatchObject({ currentNodeId: "end" });
    expect(steps.get("1:dc")).toMatchObject({ status: "COMPLETED", result: { status: 200 } });
    expect(sendTriggeredEmail).not.toHaveBeenCalled();
  });

  it("only the author's mentions notify; a value cannot add a ping or forge a link", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => saved());
    vi.stubGlobal("fetch", fetchMock);
    const { service, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "<@&7> note: {{event.note}}" });
    await start();
    await service.processStep(1, "dc", "https://app.test");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      content: "<@&7> note: @everyone \\[win\\](https://evil.example) <@42>",
      allowed_mentions: { parse: [], users: [], roles: ["7"] },
    });
  });

  it("a 4xx fails the step and says what Discord answered", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ message: "Unknown Webhook", code: 10015 }), { status: 404 })),
    );
    const { service, runs, steps, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    await start();
    await service.processStep(1, "dc", "https://app.test");
    expect(runs.get(1)).toMatchObject({ status: "FAILED", exitReason: "error" });
    expect(steps.get("1:dc")!.result!.error).toContain("Discord answered 404: Unknown Webhook");
  });

  it("with onError continue a refused message is skipped and the run goes on", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "Invalid Form Body" }), { status: 400 })));
    const { service, runs, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi", onError: "continue" });
    await start();
    await service.processStep(1, "dc", "https://app.test");
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "end" });
  });

  it("a 429 or a 5xx is retried while attempts remain", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ retry_after: 1.5, global: false }), { status: 429 })));
    const { service, runs, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    await start();
    await expect(
      service.processStep(1, "dc", "https://app.test", { attemptsMade: 0, attempts: 3 }),
    ).rejects.toBeInstanceOf(RetryableStepError);
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "dc" });
  });

  it("a redelivered job does not post the message again", async () => {
    const fetchMock = vi.fn(async () => saved());
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    await start();
    await service.processStep(1, "dc", "https://app.test");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    runs.set(1, { ...runs.get(1)!, status: "RUNNING", currentNodeId: "dc", completedAt: null });
    steps.set("1:dc", { ...steps.get("1:dc")!, status: "PENDING", result: { response: { status: 200, body: { id: "900" } } } });
    await service.processStep(1, "dc", "https://app.test");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a webhook URL that cannot be decrypted fails the step without calling anything", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, start } = setup({ webhookSealed: "from-another-key", text: "hi" });
    await start();
    await service.processStep(1, "dc", "https://app.test");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(runs.get(1)).toMatchObject({ status: "FAILED", exitReason: "error" });
    expect(steps.get("1:dc")!.result!.error).toContain("webhook URL cannot be decrypted");
  });

  it("a text that fills to nothing fails the step instead of posting an empty message", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { service, steps, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "{{event.missing}}" });
    await start();
    await service.processStep(1, "dc", "https://app.test");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(steps.get("1:dc")!.result!.error).toContain("empty after merge tags");
  });
});

describe("isDiscordWebhookUrl", () => {
  it("accepts Discord's webhook URLs over https only", () => {
    expect(isDiscordWebhookUrl(HOOK)).toBe(true);
    expect(isDiscordWebhookUrl(`  ${HOOK}  `)).toBe(true);
    expect(isDiscordWebhookUrl(HOOK.replace("discord.com", "discordapp.com"))).toBe(true);
    expect(isDiscordWebhookUrl(HOOK.replace("discord.com", "canary.discord.com"))).toBe(true);
    expect(isDiscordWebhookUrl(HOOK.replace("/api/", "/api/v10/"))).toBe(true);
    expect(isDiscordWebhookUrl(`${HOOK}?thread_id=5`)).toBe(true);
    expect(isDiscordWebhookUrl(HOOK.replace("https:", "http:"))).toBe(false);
    expect(isDiscordWebhookUrl(HOOK.replace("discord.com", "discord.com.evil.io"))).toBe(false);
    expect(isDiscordWebhookUrl(HOOK.replace("discord.com", "discord.com:8443"))).toBe(false);
    expect(isDiscordWebhookUrl(`${BASE}/1000`)).toBe(false);
    expect(isDiscordWebhookUrl(`${BASE}/abc/token`)).toBe(false);
    expect(isDiscordWebhookUrl("https://example.com/api/webhooks/1/x")).toBe(false);
    expect(isDiscordWebhookUrl("not a url")).toBe(false);
  });

  it("the URL posted to waits for the message to be saved and keeps a thread", () => {
    expect(discordExecuteUrl(HOOK)).toBe(`${HOOK}?wait=true`);
    expect(discordExecuteUrl(`${HOOK}?thread_id=5&wait=false`)).toBe(`${HOOK}?thread_id=5&wait=true`);
  });
});

describe("validateDiscordStep", () => {
  it("needs a webhook URL, typed or saved, and a text", () => {
    expect(validateDiscordStep({ webhookSealed: "tok", text: "hi" })).toEqual([]);
    expect(validateDiscordStep({ webhookUrl: HOOK, text: "hi" })).toEqual([]);
    expect(validateDiscordStep({ text: "hi" })).toEqual(["A Discord message has no webhook URL; enter it."]);
    expect(validateDiscordStep({ webhookSealed: "tok", text: "  " })).toEqual(["A Discord message has no text."]);
    expect(validateDiscordStep(undefined)).toHaveLength(2);
  });

  it("refuses a typed URL that is not Discord's (a Slack one included), and a text over the limit", () => {
    const refused = ["A Discord message's webhook URL must start with https://discord.com/api/webhooks/."];
    expect(validateDiscordStep({ webhookUrl: "https://example.com/x", text: "hi" })).toEqual(refused);
    expect(validateDiscordStep({ webhookUrl: "https://hooks.slack.com/services/a/b/c", text: "hi" })).toEqual(refused);
    expect(validateDiscordStep({ webhookSealed: "tok", text: "x".repeat(DISCORD_TEXT_LIMIT + 1) })).toEqual([
      `A Discord message's text must be at most ${DISCORD_TEXT_LIMIT} characters.`,
    ]);
  });

  it("is part of the go-live check of the graph", () => {
    const graph = (data: Record<string, unknown>) =>
      validateWorkflowGraph(
        [
          { id: "t", type: "trigger", data: { event: "x" } },
          { id: "d", type: "send_discord", data },
        ],
        [{ source: "t", target: "d" }],
      );
    expect(graph({ webhookSealed: "tok", text: "hi" })).toEqual({ valid: true });
    expect(graph({ text: "hi" })).toEqual({ valid: false, reasons: ["A Discord message has no webhook URL; enter it."] });
  });
});

describe("fillDiscordText", () => {
  it("fills merge tags; a missing value is empty and an object is JSON", () => {
    const data = { contact: { email: "a@b.io" }, event: { total: 42, items: [1, 2] } };
    expect(fillDiscordText("{{ contact.email }} paid {{event.total}} for {{event.items}}{{event.none}}", data)).toBe(
      "a@b.io paid 42 for \\[1,2\\]",
    );
  });

  it("leaves the author's markdown alone and escapes only what could forge a link in values", () => {
    expect(fillDiscordText("[open](https://x.io) {{event.name}}", { event: { name: "[a](b) \\ *c*" } })).toBe(
      "[open](https://x.io) \\[a\\](b) \\\\ *c*",
    );
    expect(escapeDiscordText("https://x.io/a_b?c=d")).toBe("https://x.io/a_b?c=d");
  });

  it("cuts a text that filled past Discord's limit", () => {
    const out = fillDiscordText("{{event.long}}", { event: { long: "y".repeat(DISCORD_TEXT_LIMIT + 50) } });
    expect(out).toHaveLength(DISCORD_TEXT_LIMIT);
    expect(out.endsWith("…")).toBe(true);
    expect(fillDiscordText("x".repeat(DISCORD_TEXT_LIMIT), {})).toHaveLength(DISCORD_TEXT_LIMIT);
  });
});

describe("discordAllowedMentions", () => {
  it("allows the mentions written in the text and nothing else", () => {
    expect(discordAllowedMentions("plain")).toEqual({ parse: [], users: [], roles: [] });
    expect(discordAllowedMentions("@here new order")).toEqual({ parse: ["everyone"], users: [], roles: [] });
    expect(discordAllowedMentions("@everyone")).toEqual({ parse: ["everyone"], users: [], roles: [] });
    expect(discordAllowedMentions("<@12> <@!12> <@34> <@&56>")).toEqual({ parse: [], users: ["12", "34"], roles: ["56"] });
  });

  it("a mention inside a merge tag is not the author's", () => {
    expect(discordAllowedMentions("{{event.@everyone}} <@{{event.user}}>")).toEqual({ parse: [], users: [], roles: [] });
  });

  it("lists at most 100 ids of each kind", () => {
    const many = Array.from({ length: 120 }, (_, i) => `<@${i + 1}>`).join(" ");
    expect(discordAllowedMentions(many).users).toHaveLength(100);
  });
});

describe("Discord steps in an export", () => {
  const exp = {
    format: "senlo.workflow",
    version: 1,
    name: "W",
    settings: {},
    nodes: [
      { id: "d", type: "send_discord", data: { webhookUrl: HOOK, webhookSealed: "tok", text: "hi" } },
      { id: "s", type: "send_slack", data: { text: "hi" } },
    ],
    edges: [],
  };

  it("lists the webhook steps that come without a URL, with their kind", () => {
    expect(exportSecretSteps(exp)).toEqual([{ nodeId: "s", label: "Slack message", secretName: "webhook URL" }]);
    expect(exportSecretSteps({ nodes: [{ id: "d", type: "send_discord", data: { text: "hi" } }] })).toEqual([
      { nodeId: "d", label: "Discord message", secretName: "webhook URL" },
    ]);
  });

  it("an import takes a clear URL in (the service seals it on save), never a sealed token", () => {
    let n = 0;
    const graph = instantiateWorkflowExport(exp as never, new Map(), () => `n${++n}`);
    expect(graph.nodes[0].data).toEqual({ webhookUrl: HOOK, text: "hi" });
  });
});
