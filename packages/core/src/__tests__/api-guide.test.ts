import { describe, expect, it } from "vitest";
import { apiV1Guide, AUTOMATION_STEP_TYPES, EXAMPLE_PASSWORD_RESET_DESIGN } from "../api-v1/guide";
import { CONTENT_BLOCK_TYPES } from "../blocks/registry";
import { emailDesignDocumentSchema, emailDesignVersion } from "../emailDesign";
import { DESIGN_DOCUMENT_FORMAT } from "../api-v1/design-format";
import { WORKFLOW_NODE_TYPES } from "../services/workflowService";
import { WorkflowExportSchema } from "../workflow-export";
import { ApiCreateTemplateSchema } from "../api-v1/schemas";

describe("API v1 guide", () => {
  const guide = apiV1Guide();

  it("is built once", () => {
    expect(apiV1Guide()).toBe(guide);
  });

  it("describes the design format in words", () => {
    expect(guide.guide).toContain(DESIGN_DOCUMENT_FORMAT);
    expect(DESIGN_DOCUMENT_FORMAT.startsWith("Row:")).toBe(true);
    expect(guide.designVersion).toBe(emailDesignVersion);
  });

  it("has an example email the create endpoint accepts", () => {
    const parsed = ApiCreateTemplateSchema.safeParse({ ...guide.examples.template });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(emailDesignDocumentSchema.safeParse(EXAMPLE_PASSWORD_RESET_DESIGN).success).toBe(true);
  });

  it("gives every block type a starting value that passes the schema", () => {
    expect(guide.blocks.map((b) => b.type)).toEqual(CONTENT_BLOCK_TYPES);
    const doc = {
      version: emailDesignVersion,
      settings: {},
      rows: [{ id: "r", type: "row", columns: [{ id: "c", width: 100, blocks: guide.blocks.map((b) => b.example) }] }],
    };
    const parsed = emailDesignDocumentSchema.safeParse(doc);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  it("documents every automation step type, and only those", () => {
    expect(AUTOMATION_STEP_TYPES.map((s) => s.type).sort()).toEqual([...WORKFLOW_NODE_TYPES].sort());
  });

  it("has example automations in the export format", () => {
    expect(guide.examples.automations.length).toBeGreaterThan(0);
    for (const a of guide.examples.automations) {
      const parsed = WorkflowExportSchema.safeParse(a.workflow);
      expect(parsed.success, a.id).toBe(true);
    }
  });

  it("includes JSON Schemas generated from the zod schemas", () => {
    const design = guide.schemas.emailDesignDocument as { type?: string; properties?: Record<string, unknown> };
    expect(design.type).toBe("object");
    expect(Object.keys(design.properties ?? {})).toEqual(expect.arrayContaining(["version", "rows", "settings"]));
    const exp = guide.schemas.automationExport as { properties?: Record<string, unknown> };
    expect(Object.keys(exp.properties ?? {})).toEqual(expect.arrayContaining(["format", "nodes", "edges"]));
    // Serializable as a response body.
    expect(() => JSON.stringify(guide)).not.toThrow();
  });

  // Lessons from the first runs through MCP (2026-11-29): each rule below is
  // something an agent got wrong without it.
  it("says templates and triggers are never published, and automations only with the user's go-ahead", () => {
    expect(guide.version).toBe(22);
    expect(guide.guide).toContain("Templates and triggers are never published");
    expect(guide.guide).toContain("only when the user asked for it or agrees");
  });

  // Lessons from the win-back automation (2026-12-02): guessed events, fields
  // and links, a goal duplicated by a wait and a history check.
  it("says to take events from the list, ask before guessing and list the guesses", () => {
    expect(guide.guide).toContain("## Ask before you guess");
    expect(guide.guide).toContain("end your answer with every assumption you made");
    expect(guide.guide).toContain("`GET /api/v1/events` lists the events of this workspace");
    expect(guide.guide).toContain("A name not on the list is unknown to this workspace: do not invent one.");
    expect(guide.guide).toContain("describe it with `POST /api/v1/events`");
  });

  it("says when to use a segment, and that silence needs none", () => {
    expect(guide.guide).toContain("## Segments");
    expect(guide.guide).toContain("tell the user that number before you create it");
    expect(guide.guide).toContain("which needs no segment");
    expect(AUTOMATION_STEP_TYPES.find((s) => s.type === "trigger")?.data).toContain("event_stopped");
  });

  it("explains the goal, fallbacks and warnings", () => {
    expect(guide.guide).toContain("**Goals.**");
    expect(guide.guide).toContain("Do not also wait for the goal's event with `wait_event`");
    expect(guide.guide).toContain("**Branches by a value.**");
    expect(guide.guide).toContain("## Warnings");
    expect(guide.guide).toContain("Read every warning; when the user asks you to review");
  });

  it("gives the test-send rule for the cloud and for self-hosted", () => {
    expect(guide.guide).toContain("## Test sends");
    expect(guide.guide).toContain("**Self-hosted:** the project owner's address only");
  });

  it("explains contact tags and reading a template before reusing it", () => {
    expect(guide.guide).toContain("{{contact.first_name}}` reads `data.first_name`");
    expect(guide.guide).toContain("**Reusing what exists.**");
    expect(guide.guide).toContain("Before you create a trigger, list the triggers");
  });

  // Version 7 (IHO-25): with no provider the agent sends the first test through the sandbox instead of asking for one.
  it("says a workspace with no provider tests through the sandbox, and what to tell the user", () => {
    expect(guide.guide).toContain("Senlo's sandbox");
    expect(guide.guide).toContain("Do not ask the user to set up a domain before the first test");
    expect(guide.guide).toContain("SANDBOX_LIMIT_REACHED");
    // Version 8: automation test runs too.
    expect(guide.guide).toContain("Automation test runs (\`test-runs\`) work the same way");
  });
});
