import { describe, expect, it, vi } from "vitest";
import type { Campaign, Project, Workflow, WorkflowNode, WorkflowRunStats } from "../domain";
import type { CreateEmailTemplateInput, EmailTemplate } from "../emailTemplate";
import { FormValidationError, NotFoundError } from "../errors";
import { ServiceHooks, type AuditEntry } from "../hooks";
import { LIFECYCLE_PLAN_ITEM_IDS, type LifecyclePlanItemId } from "../lifecycle-plan";
import { LifecyclePlanService, type LifecyclePlanRepositories } from "../services/lifecyclePlanService";

const VALUES = { items: [...LIFECYCLE_PLAN_ITEM_IDS], productName: "Notes", appUrl: "app.notes.com", billingUrl: "" };
const RUNS: WorkflowRunStats = { started: 4, running: 1, completed: 1, goal: 2, failed: 0, cancelled: 0 };

/** In-memory repositories; deleting a template takes its triggers along, as the database does. */
function setup(projectName = "Workspace") {
  const templates = new Map<number, EmailTemplate>();
  const triggers = new Map<number, Campaign>();
  const workflows = new Map<number, Workflow>();
  const nodes = new Map<number, Array<Omit<WorkflowNode, "workflowId">>>();
  const audit: AuditEntry[] = [];
  let id = 0;
  const now = { createdAt: new Date(), updatedAt: new Date() };

  const createPlanItem = vi.fn<LifecyclePlanRepositories["workflows"]["createPlanItem"]>(async (data, graph) => {
    if ([...workflows.values()].some((w) => w.projectId === data.projectId && w.planItem === data.planItem)) return null;
    const workflow: Workflow = { ...data, ...now, id: ++id, status: "DRAFT" };
    workflows.set(workflow.id, workflow);
    nodes.set(workflow.id, graph);
    return workflow;
  });
  const repos: LifecyclePlanRepositories = {
    projects: {
      findById: async (projectId) => (projectId === 1 ? ({ id: 1, userId: "alice", name: projectName } as Project) : projectId === 2 ? ({ id: 2, userId: "bob" } as Project) : null),
    },
    workflows: {
      createPlanItem,
      findByProject: async (projectId) => [...workflows.values()].filter((w) => w.projectId === projectId),
      findStepsByProject: async (projectId) =>
        [...workflows.values()]
          .filter((w) => w.projectId === projectId)
          .map((w) => ({ id: w.id, name: w.name, status: w.status, draft: { nodes: nodes.get(w.id) ?? [], settings: {} }, live: null })),
    },
    campaigns: {
      create: async (data) => {
        const trigger = { ...data, ...now, id: ++id } as Campaign;
        triggers.set(trigger.id, trigger);
        return trigger;
      },
      findByProject: async (projectId) => [...triggers.values()].filter((t) => t.projectId === projectId),
    },
    templates: {
      create: async (data: CreateEmailTemplateInput) => {
        const template = { ...data, ...now, id: ++id, status: "draft" } as EmailTemplate;
        templates.set(template.id, template);
        return template;
      },
      delete: async (templateId) => {
        templates.delete(templateId);
        for (const t of triggers.values()) if (t.templateId === templateId) triggers.delete(t.id);
      },
    },
    executions: { getRunStats: async () => RUNS },
    contactEvents: {
      eventStats: async (_projectId, { names }) =>
        names?.includes("payment_failed") ? [{ name: "payment_failed", count: 1, lastSeenAt: new Date("2026-12-20T00:00:00Z") }] : [],
    },
    eventDefinitions: {
      findByProject: async () => [
        { id: 1, projectId: 1, name: "trial_started", source: "integration", description: null, fields: [], lastSeenAt: new Date("2026-12-01T00:00:00Z"), createdAt: new Date() },
      ],
    },
  };
  const emailDefaults = vi.fn(async () => ({ fromName: "", fromEmail: "hello@notes.com", domains: ["notes.com"], defaultSender: "hello@notes.com" }));
  const service = new LifecyclePlanService(repos, { emailDefaults }, undefined, new ServiceHooks({ audit: { record: async (e) => void audit.push(e) } }));

  const own = (data: Partial<Workflow>, event: string) => {
    const workflow = { projectId: 1, name: "My own", status: "ACTIVE", ...now, ...data, id: ++id } as Workflow;
    workflows.set(workflow.id, workflow);
    nodes.set(workflow.id, [{ id: `n${id}`, type: "trigger", data: { event } }]);
    return workflow;
  };
  const planItems = () => [...workflows.values()].map((w) => w.planItem);
  return { service, templates, triggers, workflows, nodes, audit, createPlanItem, emailDefaults, own, planItems };
}

const fieldsOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(FormValidationError);
  return Object.keys((error as FormValidationError).fieldErrors);
};

describe("LifecyclePlanService.install", () => {
  it("adds every item as a draft whose email steps send its own written emails", async () => {
    const { service, templates, triggers, workflows, nodes, planItems } = setup();
    expect(await service.install("alice", 1, VALUES)).toEqual({ added: [...LIFECYCLE_PLAN_ITEM_IDS] });

    expect(planItems()).toEqual([...LIFECYCLE_PLAN_ITEM_IDS]);
    expect([...workflows.values()].every((w) => w.status === "DRAFT")).toBe(true);
    const sent = [...nodes.values()].flat().filter((n) => n.type === "action").map((n) => Number(n.data.triggerId));
    expect(sent.sort()).toEqual([...triggers.keys()].sort());
    expect(templates.size).toBe(triggers.size);
    for (const template of templates.values()) {
      expect(template.html).toContain("Notes");
      expect(template.designJson?.rows.length).toBeGreaterThan(0);
    }
    expect([...templates.values()].some((t) => t.html.includes("https://app.notes.com"))).toBe(true);
    expect([...triggers.values()][0]).toMatchObject({ name: "Trial onboarding: Trial welcome", type: "TRIGGERED", fromName: "Notes", fromEmail: "hello@notes.com" });
  });

  it("leaves the sender out while the workspace has none", async () => {
    const { service, triggers, emailDefaults } = setup();
    emailDefaults.mockResolvedValue({ fromName: "", fromEmail: "", domains: [], defaultSender: null } as never);
    await service.install("alice", 1, { ...VALUES, items: ["new-customer"] });
    expect([...triggers.values()].map((t) => t.fromEmail)).toEqual([null]);
  });

  it("adds only the chosen ones, and the rest on a later call without touching what is there", async () => {
    const { service, planItems, templates } = setup();
    expect(await service.install("alice", 1, { ...VALUES, items: ["win-back", "dunning", "dunning"] })).toEqual({ added: ["dunning", "win-back"] });
    const before = [...templates.values()];
    expect(await service.install("alice", 1, { ...VALUES, productName: "Other" })).toEqual({ added: ["trial-onboarding", "trial-ending", "new-customer"] });
    expect(new Set(planItems()).size).toBe(5);
    expect([...templates.values()].slice(0, before.length)).toEqual(before);
    expect(await service.install("alice", 1, VALUES)).toEqual({ added: [] });
  });

  it("adds a deleted one again", async () => {
    const { service, workflows, planItems } = setup();
    await service.install("alice", 1, { ...VALUES, items: ["dunning"] });
    workflows.clear();
    expect(await service.install("alice", 1, { ...VALUES, items: ["dunning"] })).toEqual({ added: ["dunning"] });
    expect(planItems()).toEqual(["dunning"]);
  });

  it("adds each once when two calls run at the same moment, with no emails left over", async () => {
    const { service, planItems, templates, triggers } = setup();
    const results = await Promise.all([service.install("alice", 1, VALUES), service.install("alice", 1, VALUES)]);
    expect(results.flatMap((r) => r.added).sort()).toEqual([...LIFECYCLE_PLAN_ITEM_IDS].sort());
    expect(planItems()).toHaveLength(5);
    expect(templates.size).toBe(9);
    expect(triggers.size).toBe(9);
  });

  it("keeps the finished ones when one fails, cleans up after it, and a retry adds the rest", async () => {
    const { service, planItems, createPlanItem, templates } = setup();
    const store = createPlanItem.getMockImplementation()!;
    createPlanItem.mockImplementationOnce(store).mockImplementationOnce(store).mockRejectedValueOnce(new Error("database down"));
    await expect(service.install("alice", 1, VALUES)).rejects.toThrow("database down");
    expect(planItems()).toEqual(["trial-onboarding", "trial-ending"]);
    expect([...templates.values()].some((t) => t.name.startsWith("New customer"))).toBe(false);

    expect(await service.install("alice", 1, VALUES)).toEqual({ added: ["new-customer", "dunning", "win-back"] });
    expect(templates.size).toBe(9);
  });

  it("checks the form", async () => {
    const { service, templates } = setup();
    const refused = (over: Record<string, unknown>) => fieldsOf(service.install("alice", 1, { ...VALUES, ...over }));
    expect(await refused({ items: [] })).toEqual(["items"]);
    expect(await refused({ items: ["welcome"] })).toEqual(["items"]);
    expect(await refused({ productName: " {{}} " })).toEqual(["productName"]);
    for (const appUrl of ["", "notes", "javascript:alert(1)", "ftp://notes.com", "https://notes.com/{{x}}", "my app.com"]) {
      expect(await refused({ appUrl }), appUrl).toEqual(["appUrl"]);
    }
    expect(await refused({ billingUrl: "billing" })).toEqual(["billingUrl"]);
    expect(templates.size).toBe(0);
  });

  it("takes addresses as people type them", async () => {
    for (const [typed, link] of [["http://localhost:3000", "http://localhost:3000"], ["localhost:3000/app", "https://localhost:3000/app"], ["https://notes.com/a?b=1", "https://notes.com/a?b=1"]] as const) {
      const { service, templates } = setup();
      await service.install("alice", 1, { ...VALUES, items: ["win-back"], appUrl: typed });
      expect([...templates.values()][0]!.html).toContain(link);
    }
  });

  it("is refused in someone else's workspace", async () => {
    const { service, templates } = setup();
    await expect(service.install("alice", 2, VALUES)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.get("alice", 2)).rejects.toBeInstanceOf(NotFoundError);
    expect(templates.size).toBe(0);
  });

  it("is in the audit log, marked as the plan", async () => {
    const { service, audit } = setup();
    await service.install("alice", 1, { ...VALUES, items: ["new-customer"] });
    expect(audit.map((e) => e.action)).toEqual(["template.created", "trigger.created", "workflow.created"]);
    for (const entry of audit) expect(entry.details).toEqual({ plan: "new-customer" });
  });
});

describe("LifecyclePlanService.get", () => {
  const itemOf = async (service: LifecyclePlanService, id: LifecyclePlanItemId) =>
    (await service.get("alice", 1)).items.find((i) => i.id === id)!;

  it("lists all items, those not added too, with when their event last came", async () => {
    const { service } = setup();
    const { items, productName } = await service.get("alice", 1);
    expect(items.map((i) => i.id)).toEqual([...LIFECYCLE_PLAN_ITEM_IDS]);
    expect(items.every((i) => i.workflow === null && i.runs === null && i.emails.length === 0)).toBe(true);
    expect(productName).toBe("Workspace");
    const event = Object.fromEntries(items.map((i) => [i.id, i.event]));
    // From the log; from the description after the log dropped it; never.
    expect(event["dunning"]).toEqual({ name: "payment_failed", lastSeenAt: new Date("2026-12-20T00:00:00Z") });
    expect(event["trial-ending"]).toEqual({ name: "trial_started", lastSeenAt: new Date("2026-12-01T00:00:00Z") });
    expect(event["win-back"]).toEqual({ name: "subscription_canceled", lastSeenAt: null });
  });

  it("shows an added item with its emails in the order they go out, and its runs", async () => {
    const { service } = setup();
    await service.install("alice", 1, { ...VALUES, items: ["dunning"] });
    const item = await itemOf(service, "dunning");
    expect(item.workflow).toMatchObject({ name: "Failed payment", status: "DRAFT" });
    expect(item.emails.map((e) => e.name)).toEqual([
      "Failed payment: Your payment failed",
      "Failed payment: Reminder: update your card",
      "Failed payment: Final notice before your plan is paused",
    ]);
    expect(item.runs).toEqual(RUNS);
  });

  it("names the user's own automations on the same event, not the plan's", async () => {
    const { service, own } = setup();
    const mine = own({ name: "My dunning" }, "payment_failed");
    await service.install("alice", 1, VALUES);
    expect((await itemOf(service, "dunning")).similar).toEqual([{ id: mine.id, name: "My dunning", status: "ACTIVE" }]);
    // Two items of the plan start on trial_started: that is by design.
    expect((await itemOf(service, "trial-ending")).similar).toEqual([]);
  });

  it("does not suggest the example workspace's name", async () => {
    expect((await setup("Acme").service.get("alice", 1)).productName).toBe("");
  });
});
