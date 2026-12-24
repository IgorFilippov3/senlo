import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  clientLabel,
  hasPermission,
  principalFromApiKey,
  requirePermission,
  type ApiPrincipal,
} from "../api-principal";
import { MAX_API_ISSUES, apiIssues, formatIssuePath, parseApiInput } from "../api-issues";
import { PermissionRequiredError, ValidationError } from "../errors";
import { API_V1_OPERATIONS, apiV1OpenApiDocument } from "../api-v1/openapi";
import {
  ApiAutomationRunSchema,
  ApiErrorSchema,
  ApiEventSchema,
  ApiSegmentSchema,
  toApiSegment,
  ApiMeSchema,
  toApiAutomationRun,
  toApiEvent,
} from "../api-v1/schemas";
import type { WorkflowRunDetail } from "../domain";

describe("ApiPrincipal", () => {
  it("carries the key's own permissions", () => {
    const principal = principalFromApiKey({ id: 3, projectId: 7, permissions: ["manage"] }, null);
    expect(principal).toEqual({
      projectId: 7,
      permissions: ["manage"],
      source: "api_key",
      actor: { apiKeyId: 3 },
      client: null,
    });
  });

  it("refuses a missing permission with a 403 that names it", () => {
    const sendOnly: ApiPrincipal = principalFromApiKey({ id: 1, projectId: 1, permissions: ["send"] }, null);
    expect(hasPermission(sendOnly, "manage")).toBe(false);
    expect(() => requirePermission(sendOnly, "send")).not.toThrow();

    let thrown: unknown;
    try {
      requirePermission(sendOnly, "manage");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(PermissionRequiredError);
    expect(thrown).toMatchObject({ code: "PERMISSION_REQUIRED", statusCode: 403, details: { permission: "manage" } });
    expect((thrown as PermissionRequiredError).hint).toContain("manage");
  });

  it("keeps the Senlo-Client header as a short printable label", () => {
    expect(clientLabel(null)).toBeNull();
    expect(clientLabel("   ")).toBeNull();
    expect(clientLabel(" mcp/1.0.0 ")).toBe("mcp/1.0.0");
    expect(clientLabel("mcp\n/1\u0000")).toBe("mcp/1");
    expect(clientLabel("x".repeat(500))).toHaveLength(100);
  });
});

describe("API issues", () => {
  const design = z
    .object({
      rows: z.array(
        z.object({ blocks: z.array(z.object({ props: z.object({ href: z.string().url() }).strict() })) }),
      ),
    })
    .strict();

  it("formats paths with dots and indexes", () => {
    expect(formatIssuePath([])).toBe("");
    expect(formatIssuePath(["design", "rows", 2, "blocks", 0, "props", "href"])).toBe(
      "design.rows[2].blocks[0].props.href",
    );
    expect(formatIssuePath([0, "name"])).toBe("[0].name");
  });

  it("keeps the full path of a nested error", () => {
    const parsed = design.safeParse({ rows: [{ blocks: [{ props: { href: "nope" } }] }] });
    expect(parsed.success).toBe(false);
    expect(apiIssues((parsed as z.SafeParseError<unknown>).error)).toEqual([
      { path: "rows[0].blocks[0].props.href", code: "invalid_string", message: "Invalid url" },
    ]);
  });

  it("reports every unknown key at its own path", () => {
    const parsed = design.safeParse({ rows: [{ blocks: [{ props: { href: "https://a.b", hreff: 1, x: 2 } }] }] });
    expect(apiIssues((parsed as z.SafeParseError<unknown>).error)).toEqual([
      expect.objectContaining({ path: "rows[0].blocks[0].props.hreff", code: "unrecognized_keys" }),
      expect.objectContaining({ path: "rows[0].blocks[0].props.x", code: "unrecognized_keys" }),
    ]);
  });

  it("follows a union to the branch its type names, down to the field", () => {
    const block = z.union([
      z.object({ type: z.literal("button"), props: z.object({ href: z.string().url() }) }),
      z.object({ type: z.literal("text"), props: z.object({ text: z.string() }) }),
    ]);
    const doc = z.object({ blocks: z.array(block) });

    const wrongField = doc.safeParse({ blocks: [{ type: "text", props: { text: "ok" } }, { type: "button", props: { href: "x" } }] });
    expect(apiIssues((wrongField as z.SafeParseError<unknown>).error)).toEqual([
      { path: "blocks[1].props.href", code: "invalid_string", message: "Invalid url" },
    ]);

    const unknownType = doc.safeParse({ blocks: [{ type: "video", props: {} }] });
    expect(apiIssues((unknownType as z.SafeParseError<unknown>).error)).toEqual([
      expect.objectContaining({ path: "blocks[0]", code: "invalid_union" }),
    ]);
  });

  it("parseApiInput returns the data or throws a ValidationError with issues and a hint", () => {
    expect(parseApiInput(z.object({ a: z.number() }), { a: 1 })).toEqual({ a: 1 });

    let thrown: unknown;
    try {
      parseApiInput(design, { rows: [{ blocks: [{ props: { href: "nope" } }] }] });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ValidationError);
    const error = thrown as ValidationError;
    expect(error.message).toBe("rows[0].blocks[0].props.href: Invalid url");
    expect(error.details).toEqual({
      issues: [{ path: "rows[0].blocks[0].props.href", code: "invalid_string", message: "Invalid url" }],
      issueCount: 1,
    });
    expect(error.hint).toBeTruthy();
  });

  it("caps the issues and counts the rest", () => {
    const many = z.object({ items: z.array(z.number()) });
    let thrown: ValidationError | undefined;
    try {
      parseApiInput(many, { items: Array.from({ length: 30 }, () => "x") });
    } catch (error) {
      thrown = error as ValidationError;
    }
    expect(thrown?.details?.issues).toHaveLength(MAX_API_ISSUES);
    expect(thrown?.details?.issueCount).toBe(30);
    expect(thrown?.message).toBe("The request has 30 invalid fields.");
  });
});

describe("API v1 OpenAPI document", () => {
  const doc = apiV1OpenApiDocument();

  it("lists every operation", () => {
    for (const op of API_V1_OPERATIONS) {
      const [method, path] = op.split(" ");
      expect(doc.paths?.[path]?.[method.toLowerCase() as "get"], op).toBeDefined();
    }
  });

  it("describes /me with the Me schema and the error shape", () => {
    const me = doc.paths?.["/api/v1/me"]?.get;
    expect(me?.security).toEqual([{ bearerAuth: [] }]);
    expect(JSON.stringify(me?.responses?.["200"])).toContain("#/components/schemas/Me");
    expect(JSON.stringify(me?.responses?.["401"])).toContain("#/components/schemas/ApiError");
    expect(doc.components?.schemas?.Me).toBeDefined();
    expect(doc.components?.securitySchemes?.bearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
  });

  it("is generated once", () => {
    expect(apiV1OpenApiDocument()).toBe(doc);
  });

  it("answers reads, creates and changes with warnings, and lists events", () => {
    for (const [path, method, status] of [
      ["/api/v1/templates/{id}", "get", "200"],
      ["/api/v1/automations/{id}", "get", "200"],
      ["/api/v1/templates", "post", "201"],
      ["/api/v1/templates/{id}", "patch", "200"],
      ["/api/v1/automations", "post", "201"],
      ["/api/v1/automations/{id}", "put", "200"],
    ] as const) {
      expect(JSON.stringify(doc.paths?.[path]?.[method]?.responses?.[status]), `${method} ${path}`).toMatch(/WithWarnings"/);
    }
    expect(doc.components?.schemas?.AutomationWithWarnings).toBeDefined();
    expect(JSON.stringify(doc.paths?.["/api/v1/events"]?.get?.responses?.["200"])).toContain("#/components/schemas/Event");

    expect(JSON.stringify(doc.paths?.["/api/v1/events"]?.post?.responses?.["201"])).toContain("#/components/schemas/Event");

    const event = toApiEvent({
      name: "order_paid",
      kind: "described",
      source: "server",
      description: "An order was paid",
      fields: [{ name: "total", type: "number", description: "In cents" }],
      lastSeenAt: new Date("2026-12-02T10:00:00Z"),
      last7Days: 3,
      last30Days: null,
      usedBy: [{ workflowId: 5, name: "Receipt", status: "ACTIVE", roles: ["trigger"] }],
    });
    expect(event).toMatchObject({
      lastSeenAt: "2026-12-02T10:00:00.000Z",
      last30Days: null,
      usedBy: [{ automationId: 5, name: "Receipt", status: "ACTIVE", roles: ["trigger"] }],
    });
    expect(ApiEventSchema.strict().safeParse(event).success).toBe(true);
  });

  it("shows a segment with how many are in it, never who", () => {
    const at = new Date("2026-12-24T10:00:00Z");
    const stored = {
      id: 5,
      projectId: 1,
      name: "On trial",
      rules: { op: "and" as const, rules: [{ source: "contact" as const, path: "billing_status", operator: "eq" as const, value: "trialing" }] },
      status: "ready" as const,
      revision: 1,
      buildProgressAt: at,
      checkedAt: at,
      createdAt: at,
      updatedAt: at,
      memberCount: 12,
    };
    expect(ApiSegmentSchema.strict().parse(toApiSegment(stored))).toMatchObject({ id: 5, contacts: 12 });
    expect(toApiSegment({ ...stored, status: "building", memberCount: 3 }).contacts).toBeNull();
    expect(JSON.stringify(doc.paths?.["/api/v1/segments"]?.post?.responses?.["200"])).toContain("#/components/schemas/SegmentCheck");
  });

  it("schemas accept what the routes send", () => {
    expect(
      ApiMeSchema.safeParse({
        project: { id: 1, name: "a" },
        permissions: ["manage"],
        auth: { source: "api_key", apiKey: { id: 1, name: "k", prefix: "snl_abcdefgh" }, client: null },
        instance: { edition: "self-hosted", apiVersion: "v1" },
      }).success,
    ).toBe(true);
    expect(
      ApiErrorSchema.safeParse({ error: { code: "NOT_FOUND", message: "x", requestId: "req_1" } }).success,
    ).toBe(true);
  });
});

describe("API v1: a run's messages", () => {
  const detail = (messages?: WorkflowRunDetail["messages"]) =>
    ({
      run: {
        id: 5,
        workflowId: 10,
        status: "COMPLETED",
        exitReason: null,
        isTest: true,
        contactEmail: "alice@x.io",
        currentNodeId: null,
        startedAt: new Date("2026-12-09T10:00:00Z"),
        completedAt: new Date("2026-12-09T10:00:05Z"),
      },
      steps: [],
      graph: null,
      messages,
    }) as unknown as WorkflowRunDetail;

  it("gives each SMS with its status as it is now, and nothing internal", () => {
    const run = toApiAutomationRun(
      detail([
        {
          id: 7,
          nodeId: "s1",
          channel: "sms",
          recipient: "+14155552671",
          status: "FAILED",
          error: "30003: unreachable",
          segments: 2,
          sentAt: new Date("2026-12-09T10:00:01Z"),
        },
      ]),
    );
    expect(run.messages).toEqual([
      {
        nodeId: "s1",
        channel: "sms",
        recipient: "+14155552671",
        status: "FAILED",
        error: "30003: unreachable",
        segments: 2,
        sentAt: "2026-12-09T10:00:01.000Z",
      },
    ]);
    expect(ApiAutomationRunSchema.safeParse(run).success).toBe(true);
  });

  it("is an empty list for a run that sent none", () => {
    expect(toApiAutomationRun(detail()).messages).toEqual([]);
  });
});
