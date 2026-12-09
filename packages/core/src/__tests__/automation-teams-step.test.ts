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
  TEAMS_FILLED_TEXT_LIMIT,
  TEAMS_TEXT_LIMIT,
  escapeTeamsText,
  fillTeamsText,
  isTeamsWebhookUrl,
  teamsMessageBody,
  validateTeamsStep,
} from "../workflow-teams";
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
const HOST = ["envfake", "aa", "environment", "api", "powerplatform", "com"].join(".");
const PATH = ["", "powerautomate", "automations", "direct", "workflows", "wf1", "triggers", "manual", "paths", "invoke"].join("/");
const HOOK = `https://${HOST}:443${PATH}?api-version=1&sv=1.0&sig=${["fake", "sig"].join("-")}`;

/** trigger → teams → exit, in workflow 10 of project 1, contact 3. */
function setup(teams: Record<string, unknown>) {
  const nodes: Node[] = [
    { id: "t", type: "trigger", data: { event: "plan_upgraded" } },
    { id: "ms", type: "send_teams", data: teams },
    { id: "end", type: "exit", data: {} },
  ];
  const version: WorkflowVersion = {
    id: 1,
    workflowId: 10,
    version: 1,
    graph: { nodes, edges: [edge("t", "ms"), edge("ms", "end")] },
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
      event: { name: "plan_upgraded", payload: { plan: "team", note: "[win](https://evil.example)" } },
    });
  return { service, runs, steps, sendTriggeredEmail, start };
}

const cardText = (init: RequestInit) =>
  (JSON.parse(init.body as string) as { attachments: Array<{ content: { body: Array<{ text: string }> } }> }).attachments[0]
    .content.body[0].text;

afterEach(() => vi.unstubAllGlobals());

describe("Teams message step", () => {
  it("posts the filled text as an Adaptive Card to the opened webhook URL", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, sendTriggeredEmail, start } = setup({
      webhookSealed: `sealed:${HOOK}`,
      text: "**{{contact.email}}** moved to {{event.plan}}",
    });
    await start();
    await service.processStep(1, "ms", "https://app.test");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(HOOK);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual(teamsMessageBody("**ann@x.io** moved to team"));

    expect(runs.get(1)!.context.steps.ms).toEqual({ status: 202, body: null });
    expect(runs.get(1)).toMatchObject({ currentNodeId: "end" });
    expect(steps.get("1:ms")).toMatchObject({ status: "COMPLETED", result: { status: 202 } });
    expect(sendTriggeredEmail).not.toHaveBeenCalled();
  });

  it("a value from an event cannot make a link", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const { service, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "[open](https://x.io) {{event.note}}" });
    await start();
    await service.processStep(1, "ms", "https://app.test");
    expect(cardText(fetchMock.mock.calls[0][1])).toBe("[open](https://x.io) \\[win\\](https://evil.example)");
  });

  it("a 4xx fails the step and says what the workflow answered", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { code: "Unauthorized", message: "Invalid token" } }), { status: 401 })),
    );
    const { service, runs, steps, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    await start();
    await service.processStep(1, "ms", "https://app.test");
    expect(runs.get(1)).toMatchObject({ status: "FAILED", exitReason: "error" });
    expect(steps.get("1:ms")!.result!.error).toContain("Teams answered 401: Invalid token");
  });

  it("with onError continue a refused message is skipped and the run goes on", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    const { service, runs, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi", onError: "continue" });
    await start();
    await service.processStep(1, "ms", "https://app.test");
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "end" });
  });

  it("a 429 or a 5xx is retried while attempts remain", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 429 })));
    const { service, runs, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    await start();
    await expect(
      service.processStep(1, "ms", "https://app.test", { attemptsMade: 0, attempts: 3 }),
    ).rejects.toBeInstanceOf(RetryableStepError);
    expect(runs.get(1)).toMatchObject({ status: "RUNNING", currentNodeId: "ms" });
  });

  it("a redelivered job does not post the message again", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "hi" });
    await start();
    await service.processStep(1, "ms", "https://app.test");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    runs.set(1, { ...runs.get(1)!, status: "RUNNING", currentNodeId: "ms", completedAt: null });
    steps.set("1:ms", { ...steps.get("1:ms")!, status: "PENDING", result: { response: { status: 202, body: null } } });
    await service.processStep(1, "ms", "https://app.test");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a webhook URL that cannot be decrypted fails the step without calling anything", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { service, runs, steps, start } = setup({ webhookSealed: "from-another-key", text: "hi" });
    await start();
    await service.processStep(1, "ms", "https://app.test");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(runs.get(1)).toMatchObject({ status: "FAILED", exitReason: "error" });
    expect(steps.get("1:ms")!.result!.error).toContain("webhook URL cannot be decrypted");
  });

  it("a text that fills to nothing fails the step instead of posting an empty card", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { service, steps, start } = setup({ webhookSealed: `sealed:${HOOK}`, text: "{{event.missing}}" });
    await start();
    await service.processStep(1, "ms", "https://app.test");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(steps.get("1:ms")!.result!.error).toContain("empty after merge tags");
  });
});

describe("isTeamsWebhookUrl", () => {
  it("accepts a Teams workflow's trigger URL over https only", () => {
    expect(isTeamsWebhookUrl(HOOK)).toBe(true);
    expect(isTeamsWebhookUrl(`  ${HOOK}  `)).toBe(true);
    expect(isTeamsWebhookUrl(HOOK.replace(":443", ""))).toBe(true);
    expect(isTeamsWebhookUrl(HOOK.replace("https:", "http:"))).toBe(false);
    expect(isTeamsWebhookUrl(HOOK.replace(":443", ":8443"))).toBe(false);
    expect(isTeamsWebhookUrl(HOOK.replace(HOST, `${HOST}.evil.io`))).toBe(false);
    expect(isTeamsWebhookUrl(HOOK.replace(HOST, "environment.api.powerplatform.com"))).toBe(false);
    expect(isTeamsWebhookUrl(HOOK.replace("/powerautomate/", "/other/"))).toBe(false);
    expect(isTeamsWebhookUrl(HOOK.replace(/&sig=.*$/, ""))).toBe(false);
    // The old Logic Apps host stopped working on 2025-11-30.
    expect(isTeamsWebhookUrl(`https://prod-01.westus.logic.azure.com:443/workflows/x/triggers/manual/paths/invoke?sig=y`)).toBe(false);
    expect(isTeamsWebhookUrl("not a url")).toBe(false);
  });
});

describe("validateTeamsStep", () => {
  it("needs a webhook URL, typed or saved, and a text", () => {
    expect(validateTeamsStep({ webhookSealed: "tok", text: "hi" })).toEqual([]);
    expect(validateTeamsStep({ webhookUrl: HOOK, text: "hi" })).toEqual([]);
    expect(validateTeamsStep({ text: "hi" })).toEqual(["A Teams message has no webhook URL; enter it."]);
    expect(validateTeamsStep({ webhookSealed: "tok", text: "  " })).toEqual(["A Teams message has no text."]);
    expect(validateTeamsStep(undefined)).toHaveLength(2);
  });

  it("refuses a typed URL that is not a Teams workflow's, and a text over the limit", () => {
    expect(validateTeamsStep({ webhookUrl: "https://hooks.slack.com/services/a/b/c", text: "hi" })).toEqual([
      "A Teams message's webhook URL must be a Teams workflow's URL (https://….environment.api.powerplatform.com/powerautomate/…).",
    ]);
    expect(validateTeamsStep({ webhookSealed: "tok", text: "x".repeat(TEAMS_TEXT_LIMIT + 1) })).toEqual([
      `A Teams message's text must be at most ${TEAMS_TEXT_LIMIT} characters.`,
    ]);
  });

  it("is part of the go-live check of the graph", () => {
    const graph = (data: Record<string, unknown>) =>
      validateWorkflowGraph(
        [
          { id: "t", type: "trigger", data: { event: "x" } },
          { id: "m", type: "send_teams", data },
        ],
        [{ source: "t", target: "m" }],
      );
    expect(graph({ webhookSealed: "tok", text: "hi" })).toEqual({ valid: true });
    expect(graph({ text: "hi" })).toEqual({ valid: false, reasons: ["A Teams message has no webhook URL; enter it."] });
  });
});

describe("fillTeamsText", () => {
  it("fills merge tags; a missing value is empty and an object is JSON", () => {
    const data = { contact: { email: "a@b.io" }, event: { total: 42, items: [1, 2] } };
    expect(fillTeamsText("{{ contact.email }} paid {{event.total}} for {{event.items}}{{event.none}}", data)).toBe(
      "a@b.io paid 42 for \\[1,2\\]",
    );
  });

  it("leaves the author's markdown alone, escapes only what could make a link, keeps URLs in values whole", () => {
    expect(fillTeamsText("[open](https://x.io) {{event.name}}", { event: { name: "[a](b) \\ _c_" } })).toBe(
      "[open](https://x.io) \\[a\\](b) \\\\ _c_",
    );
    expect(escapeTeamsText("https://x.io/a_b?c=d")).toBe("https://x.io/a_b?c=d");
  });

  it("makes every line break one a card shows", () => {
    expect(fillTeamsText("one\ntwo\r\nthree\n\n\nfour", {})).toBe("one\n\ntwo\n\nthree\n\nfour");
  });

  it("cuts a text that filled past the limit", () => {
    const out = fillTeamsText("{{event.long}}", { event: { long: "y".repeat(TEAMS_FILLED_TEXT_LIMIT + 50) } });
    expect(out).toHaveLength(TEAMS_FILLED_TEXT_LIMIT);
    expect(out.endsWith("…")).toBe(true);
  });
});

describe("teamsMessageBody", () => {
  it("is the shape the Workflows webhook trigger takes: one Adaptive Card, a wrapping TextBlock", () => {
    expect(teamsMessageBody("hi")).toEqual({
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          contentUrl: null,
          content: {
            $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
            type: "AdaptiveCard",
            version: "1.2",
            body: [{ type: "TextBlock", text: "hi", wrap: true }],
          },
        },
      ],
    });
  });
});

describe("Teams steps in an export", () => {
  const exp = {
    format: "senlo.workflow",
    version: 1,
    name: "W",
    settings: {},
    nodes: [{ id: "m", type: "send_teams", data: { webhookUrl: HOOK, webhookSealed: "tok", text: "hi" } }],
    edges: [],
  };

  it("lists a Teams step without a URL with its kind", () => {
    expect(exportSecretSteps(exp)).toEqual([]);
    expect(exportSecretSteps({ nodes: [{ id: "m", type: "send_teams", data: { text: "hi" } }] })).toEqual([
      { nodeId: "m", label: "Teams message", secretName: "webhook URL" },
    ]);
  });

  it("an import takes a clear URL in (the service seals it on save), never a sealed token", () => {
    let n = 0;
    const graph = instantiateWorkflowExport(exp as never, new Map(), () => `n${++n}`);
    expect(graph.nodes[0].data).toEqual({ webhookUrl: HOOK, text: "hi" });
  });
});
