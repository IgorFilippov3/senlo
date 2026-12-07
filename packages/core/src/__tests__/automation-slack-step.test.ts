// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkflowEdge, WorkflowNode, WorkflowVersion } from "../domain";
import type { Logger } from "../logger";
import { RetryableStepError } from "../errors";
import { AutomationService } from "../services/automationService";
import { exportSlackSteps, instantiateWorkflowExport } from "../workflow-export";
import { validateWorkflowGraph } from "../workflow-graph";
import {
  SLACK_TEXT_LIMIT,
  escapeSlackText,
  fillSlackText,
  isSlackWebhookUrl,
  validateSlackStep,
} from "../workflow-slack";
import { fakeExecutions } from "./fakes/executions";

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
type Node = Omit<WorkflowNode, "workflowId">;
const edge = (from: string, to: string): Omit<WorkflowEdge, "workflowId"> => ({
  id: `${from}-${to}`,
  sourceNodeId: from,
  targetNodeId: to,
  sourceHandle: null,
});

const HOOK = "https://hooks.slack.com/services/T000/B000/secret";

/** trigger → slack → exit, in workflow 10 of project 1, contact 3. */
function setup(slack: Record<string, unknown>) {
  const nodes: Node[] = [
    { id: "t", type: "trigger", data: { event: "plan_upgraded" } },
    { id: "slack", type: "send_slack", data: slack },
    { id: "end", type: "exit", data: {} },
  ];
  const version: WorkflowVersion = {
    id: 1,
    workflowId: 10,
    version: 1,
    graph: { nodes, edges: [edge("t", "slack"), edge("slack", "end")] },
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
      event: { name: "plan_upgraded", payload: { plan: "team", note: "<!channel> & co" } },
    });
  return { service, runs, steps, openSecret, sendTriggeredEmail, start };
}

afterEach(() => vi.unstubAllGlobals());

describe("Slack message step", () => {
  it("posts the filled text to the opened webhook URL; Slack's answer is the step's output", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, sendTriggeredEmail, start } = setup({
      webhookSealed: `sealed:${HOOK}`,
      text: "*{{contact.email}}* moved to {{event.plan}}",
    });
    await start();
    await service.processStep(1, "slack", "https://app.test");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(HOOK);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({ text: "*ann@x.io* moved to team" });

    expect(runs.get(1)!.context.steps.slack).toEqual({ status: 200, body: "ok" });
    expect(runs.get(1)).toMatchObject({ currentNodeId: "end" });
    expect(steps.get("1:slack")).toMatchObject({ status: "COMPLETED", result: { status: 200 } });
    // A message to the team, not to the contact: nothing goes through the email path.
    expect(sendTriggeredEmail).not.toHaveBeenCalled();
  });

  it("escapes filled values, so an event cannot mention a channel or forge a link", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    const { service, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "<!here> note: {{event.note}}" });
    await start();
    await service.processStep(1, "slack", "https://app.test");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      text: "<!here> note: &lt;!channel&gt; &amp; co",
    });
  });

  it("a 4xx fails the step and says what Slack answered", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no_service", { status: 404 })));
    const { service, runs, steps, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    await start();
    await service.processStep(1, "slack", "https://app.test");
    expect(runs.get(1)).toMatchObject({ status: "FAILED", exitReason: "error" });
    expect(steps.get("1:slack")!.result!.error).toContain("Slack answered 404: no_service");
  });

  it("with onError continue a refused message is skipped and the run goes on", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("channel_is_archived", { status: 410 })));
    const { service, runs, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi", onError: "continue" });
    await start();
    await service.processStep(1, "slack", "https://app.test");
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "end" });
  });

  it("a 429 or a 5xx is retried while attempts remain", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("slow down", { status: 429 })));
    const { service, runs, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    await start();
    await expect(
      service.processStep(1, "slack", "https://app.test", { attemptsMade: 0, attempts: 3 }),
    ).rejects.toBeInstanceOf(RetryableStepError);
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "slack" });
  });

  it("a redelivered job does not post the message again", async () => {
    const fetchMock = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    await start();
    await service.processStep(1, "slack", "https://app.test");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    runs.set(1, { ...runs.get(1)!, status: "RUNNING", currentNodeId: "slack", completedAt: null });
    steps.set("1:slack", { ...steps.get("1:slack")!, status: "PENDING", result: { response: { status: 200, body: "ok" } } });
    await service.processStep(1, "slack", "https://app.test");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a webhook URL that cannot be decrypted fails the step without calling anything", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, start } = setup({ webhookSealed: "from-another-key", text: "hi" });
    await start();
    await service.processStep(1, "slack", "https://app.test");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(runs.get(1)).toMatchObject({ status: "FAILED", exitReason: "error" });
    expect(steps.get("1:slack")!.result!.error).toContain("webhook URL cannot be decrypted");
  });

  it("a text that fills to nothing fails the step instead of posting an empty message", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { service, steps, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "{{event.missing}}" });
    await start();
    await service.processStep(1, "slack", "https://app.test");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(steps.get("1:slack")!.result!.error).toContain("empty after merge tags");
  });
});

describe("isSlackWebhookUrl", () => {
  it("accepts Slack's webhook hosts over https only", () => {
    expect(isSlackWebhookUrl(HOOK)).toBe(true);
    expect(isSlackWebhookUrl(`  ${HOOK}  `)).toBe(true);
    expect(isSlackWebhookUrl("https://hooks.slack-gov.com/services/T/B/x")).toBe(true);
    expect(isSlackWebhookUrl("http://hooks.slack.com/services/T/B/x")).toBe(false);
    expect(isSlackWebhookUrl("https://hooks.slack.com/")).toBe(false);
    expect(isSlackWebhookUrl("https://hooks.slack.com.evil.io/services/T/B/x")).toBe(false);
    expect(isSlackWebhookUrl("https://example.com/hooks.slack.com/services")).toBe(false);
    expect(isSlackWebhookUrl("not a url")).toBe(false);
  });
});

describe("validateSlackStep", () => {
  it("needs a webhook URL, typed or saved, and a text", () => {
    expect(validateSlackStep({ webhookSealed: "tok", text: "hi" })).toEqual([]);
    expect(validateSlackStep({ webhookUrl: HOOK, text: "hi" })).toEqual([]);
    expect(validateSlackStep({ text: "hi" })).toEqual(["A Slack message has no webhook URL; enter it."]);
    expect(validateSlackStep({ webhookSealed: "tok", text: "  " })).toEqual(["A Slack message has no text."]);
    expect(validateSlackStep(undefined)).toHaveLength(2);
  });

  it("refuses a typed URL that is not Slack's, and a text over the limit", () => {
    expect(validateSlackStep({ webhookUrl: "https://example.com/x", text: "hi" })).toEqual([
      "A Slack message's webhook URL must start with https://hooks.slack.com/.",
    ]);
    expect(validateSlackStep({ webhookSealed: "tok", text: "x".repeat(SLACK_TEXT_LIMIT + 1) })).toEqual([
      `A Slack message's text must be at most ${SLACK_TEXT_LIMIT} characters.`,
    ]);
  });

  it("is part of the go-live check of the graph", () => {
    const graph = (data: Record<string, unknown>) =>
      validateWorkflowGraph(
        [
          { id: "t", type: "trigger", data: { event: "x" } },
          { id: "s", type: "send_slack", data },
        ],
        [{ source: "t", target: "s" }],
      );
    expect(graph({ webhookSealed: "tok", text: "hi" })).toEqual({ valid: true });
    expect(graph({ text: "hi" })).toEqual({ valid: false, reasons: ["A Slack message has no webhook URL; enter it."] });
  });
});

describe("fillSlackText", () => {
  it("fills merge tags; a missing value is empty and an object is JSON", () => {
    const data = { contact: { email: "a@b.io" }, event: { total: 42, items: [1, 2] } };
    expect(fillSlackText("{{ contact.email }} paid {{event.total}} for {{event.items}}{{event.none}}", data)).toBe(
      "a@b.io paid 42 for [1,2]",
    );
  });

  it("leaves the author's own Slack syntax alone and escapes only values", () => {
    expect(fillSlackText("<https://x.io|open> {{event.name}}", { event: { name: "<b>&" } })).toBe(
      "<https://x.io|open> &lt;b&gt;&amp;",
    );
    expect(escapeSlackText("a & b < c > d")).toBe("a &amp; b &lt; c &gt; d");
  });
});

describe("Slack steps in an export", () => {
  const exp = {
    format: "senlo.workflow",
    version: 1,
    name: "W",
    settings: {},
    nodes: [
      { id: "s", type: "send_slack", data: { webhookUrl: HOOK, webhookSealed: "tok", text: "hi" } },
      { id: "a", type: "action", data: { emailRef: "Welcome" } },
    ],
    edges: [],
  };

  it("lists the steps that come without a webhook URL: theirs has to be entered after the import", () => {
    expect(exportSlackSteps(exp)).toEqual([]);
    expect(exportSlackSteps({ nodes: [{ id: "s", type: "send_slack", data: { text: "hi" } }] })).toEqual(["s"]);
    expect(exportSlackSteps({ nodes: [{ id: "s", type: "send_slack", data: { webhookUrl: " ", text: "hi" } }] })).toEqual(["s"]);
  });

  it("an import takes a clear URL in (the service seals it on save), never a sealed token", () => {
    let n = 0;
    const graph = instantiateWorkflowExport(exp as never, new Map(), () => `n${++n}`);
    expect(graph.nodes[0].data).toEqual({ webhookUrl: HOOK, text: "hi" });
  });
});
