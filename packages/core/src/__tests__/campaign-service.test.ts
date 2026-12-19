import { describe, it, expect, beforeEach, vi } from "vitest";
import { CampaignService } from "../services/campaignService";
import { FormValidationError, LimitReachedError, NotFoundError, PermissionRequiredError, ValidationError } from "../errors";
import { principalFromApiKey } from "../api-principal";
import type { Campaign, Project } from "../domain";
import type { EmailTemplate } from "../emailTemplate";
import { ServiceHooks, type AuditEntry } from "../hooks";

const p1 = { id: 1, userId: "alice", name: "A", providerId: 5, createdAt: new Date(), updatedAt: new Date() } as Project;
const p2 = { id: 2, userId: "bob", name: "B", providerId: 5, createdAt: new Date(), updatedAt: new Date() } as Project;
const p3 = { id: 3, userId: "alice", name: "C", providerId: null, createdAt: new Date(), updatedAt: new Date() } as Project;

const t1 = { id: 10, projectId: 1, name: "t1" } as EmailTemplate;
const t2 = { id: 20, projectId: 2, name: "t2" } as EmailTemplate;
/** A welcome email that greets by {{contact.first_name}} and links {{dashboardUrl}}. */
const t3 = {
  id: 30,
  projectId: 1,
  name: "welcome",
  subject: "Welcome, {{contact.first_name}}",
  preheader: null,
  designJson: {
    version: 1,
    settings: {},
    rows: [{ id: "r", type: "row", settings: {}, columns: [{ id: "c", width: 100, blocks: [{ id: "b", type: "button", data: { text: "Open", href: "{{dashboardUrl}}" } }] }] }],
  },
} as unknown as EmailTemplate;
/** Its German variant, which also shows {{plan}}. */
const t4 = { id: 31, projectId: 1, name: "welcome-de", subject: "Willkommen ({{plan}})", preheader: null, designJson: null } as unknown as EmailTemplate;

function campaign(over: Partial<Campaign>): Campaign {
  return { id: 100, projectId: 1, name: "c", type: "TRIGGERED", status: "DRAFT", templateId: 10, listId: null, createdAt: new Date(), updatedAt: new Date(), ...over } as Campaign;
}

function fakes(seed: Campaign[], audit: AuditEntry[] = [], domains?: string[]) {
  const rows = new Map(seed.map((c) => [c.id, c]));
  const updates: { id: number; data: Partial<Campaign> }[] = [];
  const newTemplates: EmailTemplate[] = [];
  const repos = {
    projects: {
      findById: async (id: number) => [p1, p2, p3].find((p) => p.id === id) ?? null,
      listForUser: async (u: string) => [p1, p2, p3].filter((p) => p.userId === u),
      listForOrganization: async (o: string) => [p1, p2, p3].filter((p) => p.organizationId === o),
    },
    templates: {
      findById: async (id: number) => [t1, t2, t3, t4, ...newTemplates].find((t) => t.id === id) ?? null,
      create: vi.fn(async (d: Partial<EmailTemplate>) => {
        const t = { ...d, id: 50 } as EmailTemplate;
        newTemplates.push(t);
        return t;
      }),
      delete: vi.fn(async (_id: number) => {}),
    },
    campaigns: {
      findById: async (id: number) => rows.get(id) ?? null,
      findByProject: async (pid: number) => [...rows.values()].filter((c) => c.projectId === pid),
      findTriggeredPage: async (pid: number, limit: number, beforeId: number | null) =>
        [...rows.values()]
          .filter((c) => c.projectId === pid && c.type === "TRIGGERED" && (beforeId === null || c.id < beforeId))
          .sort((a, b) => b.id - a.id)
          .slice(0, limit),
      countTriggered: vi.fn(async (pid: number) => [...rows.values()].filter((c) => c.projectId === pid && c.type === "TRIGGERED").length),
      create: async (d: Omit<Campaign, "id" | "createdAt" | "updatedAt">) => {
        const c = { ...d, id: 999, createdAt: new Date(), updatedAt: new Date() } as Campaign;
        rows.set(999, c);
        return c;
      },
      update: async (id: number, data: Partial<Campaign>) => {
        updates.push({ id, data });
        const c = rows.get(id);
        if (!c) return null;
        const u = { ...c, ...data } as Campaign;
        rows.set(id, u);
        return u;
      },
      delete: async (id: number) => { rows.delete(id); },
      getEventStatsByCampaign: async () => ({ opens: { unique: 1, total: 2 }, clicks: { unique: 3, total: 4 } }),
      getPaginatedEventsByCampaign: async () => ({ events: [], total: 0 }),
      getLinkStatsByCampaign: async () => [],
      getTimeSeriesStatsByCampaign: async () => [],
    },
    sendLogs: { getStatsByCampaign: async () => ({ sent: 10, delivered: 9, errors: 1 }) },
  };
  const hooks = new ServiceHooks({ audit: { record: async (entry) => void audit.push(entry) } });
  const service = new CampaignService(
    repos as never,
    undefined,
    hooks,
    domains ? { verifiedDomains: async () => domains } : null,
  );
  return { service, rows, updates, audit, repos };
}

describe("CampaignService access", () => {
  const seed = [campaign({ id: 100, projectId: 1 }), campaign({ id: 200, projectId: 2, templateId: 20 })];

  it("fails another user's campaign and a missing one the same way", async () => {
    const { service } = fakes(seed);
    const foreign = await service.getDetails("alice", 200).catch((e) => e);
    const missing = await service.getDetails("alice", 1).catch((e) => e);
    expect(foreign).toBeInstanceOf(NotFoundError);
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(foreign.message).toBe(missing.message);
    await expect(service.getEvents("alice", 200, { page: 1, pageSize: 10 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.getLinkStats("alice", 200)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.delete("alice", 200)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.listForProject("alice", 2)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("lists campaigns across the user's projects only", async () => {
    const { service } = fakes(seed);
    expect((await service.listForUser("alice")).map((c) => c.id)).toEqual([100]);
    expect((await service.listForProject("alice", 1)).map((c) => c.id)).toEqual([100]);
  });

  it("merges send and event stats in details", async () => {
    const { service } = fakes(seed);
    const d = await service.getDetails("alice", 100);
    expect(d?.template.id).toBe(10);
    expect(d?.stats).toEqual({ sent: 10, delivered: 9, errors: 1, opens: { unique: 1, total: 2 }, clicks: { unique: 3, total: 4 } });
  });
});

describe("CampaignService.getDetails: the sender a trigger without one has", () => {
  const details = async (domains?: string[], fromEmail: string | null = null) =>
    (await fakes([campaign({ id: 100, fromEmail })], [], domains).service.getDetails("alice", 100))!;

  it("is hello@ the verified domain, with no warning", async () => {
    expect(await details(["acme.com"])).toMatchObject({ defaultFromEmail: "hello@acme.com", senderWarning: null });
  });

  it("is none while no domain is verified, and the warning says so", async () => {
    const d = await details([]);
    expect(d.defaultFromEmail).toBeNull();
    expect(d.senderWarning).toMatch(/No sending domain is verified/);
  });

  it("is left to the server's config where any sender goes", async () => {
    const d = await details();
    expect(d.defaultFromEmail).toBeUndefined();
    expect(d.senderWarning).toBeNull();
  });

  it("still warns about a sender off the domain", async () => {
    expect((await details(["acme.com"], "hi@other.com")).senderWarning).toContain("hi@other.com");
  });
});

describe("CampaignService.createEmail", () => {
  const values = { name: " Trial ends ", subject: "3 days left", fromName: "Ada", fromEmail: "ada@acme.com" };

  it("makes an empty template and the trigger that sends it", async () => {
    const { service, repos, audit } = fakes([], [], ["acme.com"]);
    const email = await service.createEmail("alice", 1, values);
    expect(repos.templates.create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 1, name: "Trial ends", subject: "3 days left" }));
    expect(email).toMatchObject({ name: "Trial ends", projectId: 1, templateId: 50, type: "TRIGGERED", fromName: "Ada", fromEmail: "ada@acme.com" });
    expect(audit.map((e) => e.action).sort()).toEqual(["template.created", "trigger.created"]);
  });

  it("refuses a sender off the verified domains, or none, before it makes anything", async () => {
    const { service, repos } = fakes([], [], ["acme.com"]);
    for (const fromEmail of ["ada@gmail.com", ""]) {
      const e = await service.createEmail("alice", 1, { ...values, fromEmail }).catch((x) => x);
      expect(e).toBeInstanceOf(FormValidationError);
      expect(e.fieldErrors.fromEmail[0]).toContain("acme.com");
    }
    const e = await service.createEmail("alice", 1, { ...values, name: "", subject: " " }).catch((x) => x);
    expect(Object.keys(e.fieldErrors).sort()).toEqual(["name", "subject"]);
    expect(repos.templates.create).not.toHaveBeenCalled();
  });

  it("lets the sender wait while no domain is verified, and where any sender goes", async () => {
    expect((await fakes([], [], []).service.createEmail("alice", 1, { ...values, fromEmail: "" })).fromEmail).toBeNull();
    expect((await fakes([]).service.createEmail("alice", 1, { ...values, fromEmail: "" })).fromEmail).toBeNull();
  });

  it("leaves no template behind when the trigger cannot be made", async () => {
    const { service, repos } = fakes([]);
    repos.campaigns.create = async () => {
      throw new Error("db down");
    };
    await expect(service.createEmail("alice", 1, values)).rejects.toThrow("db down");
    expect(repos.templates.delete).toHaveBeenCalledWith(50);
  });

  it("is for the user's own project", async () => {
    const { service } = fakes([]);
    await expect(service.createEmail("alice", 2, values)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.emailDefaults("alice", 2)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("CampaignService.emailDefaults", () => {
  const sender = (id: number, fromEmail: string | null) => campaign({ id, fromName: `n${id}`, fromEmail });

  it("suggests the latest sender that may still send", async () => {
    const { service } = fakes([sender(100, "a@acme.com"), sender(101, "b@acme.com"), sender(102, "old@gmail.com"), sender(103, null)], [], ["acme.com"]);
    expect(await service.emailDefaults("alice", 1)).toEqual({ fromName: "n101", fromEmail: "b@acme.com", domains: ["acme.com"], defaultSender: "hello@acme.com" });
  });

  it("else hello@ the verified domain, else nothing", async () => {
    expect(await fakes([], [], ["acme.com"]).service.emailDefaults("alice", 1)).toEqual({ fromName: "A", fromEmail: "hello@acme.com", domains: ["acme.com"], defaultSender: "hello@acme.com" });
    expect(await fakes([], [], []).service.emailDefaults("alice", 1)).toEqual({ fromName: "A", fromEmail: "", domains: [], defaultSender: null });
    expect(await fakes([]).service.emailDefaults("alice", 1)).toEqual({ fromName: "A", fromEmail: "", domains: null, defaultSender: null });
  });
});

describe("CampaignService.createTriggered", () => {
  it("creates a draft trigger from form fields", async () => {
    const { service } = fakes([]);
    const c = await service.createTriggered("alice", {
      name: " Welcome ", projectId: "1", templateId: "10", fromEmail: "a@b.co", variablesSchema: '{"x":1}',
    });
    expect(c).toMatchObject({ name: "Welcome", projectId: 1, templateId: 10, type: "TRIGGERED", status: "DRAFT", listId: null, variablesSchema: { x: 1 } });
  });

  it("takes an empty sender address as none", async () => {
    const { service } = fakes([]);
    const c = await service.createTriggered("alice", { name: "x", projectId: 1, templateId: 10, fromEmail: "" });
    expect(c.fromEmail).toBeNull();
  });

  it("reports field errors", async () => {
    const { service } = fakes([]);
    const e = await service.createTriggered("alice", { name: "", projectId: "", templateId: "x", fromEmail: "nope" }).catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(Object.keys(e.fieldErrors).sort()).toEqual(["fromEmail", "name", "projectId", "templateId"]);
  });

  it("rejects invalid sample JSON instead of saving it as empty", async () => {
    const { service } = fakes([]);
    const e = await service
      .createTriggered("alice", { name: "x", projectId: 1, templateId: 10, variablesSchema: '{name: "Spike"}' })
      .catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors.variablesSchema?.[0]).toMatch(/Invalid JSON/);
  });

  it("refuses another user's project and a template from another project", async () => {
    const { service } = fakes([]);
    await expect(service.createTriggered("alice", { name: "x", projectId: 2, templateId: 20 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.createTriggered("alice", { name: "x", projectId: 1, templateId: 20 })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("CampaignService.updateTriggered", () => {
  it("checks every locale template against the project", async () => {
    const { service } = fakes([campaign({ id: 100 })]);
    await expect(
      service.updateTriggered("alice", 100, { name: "n", localeTemplates: JSON.stringify({ en: 10, de: 20 }) }),
    ).rejects.toBeInstanceOf(NotFoundError);
    const ok = await service.updateTriggered("alice", 100, { name: "n", localeTemplates: JSON.stringify({ en: 10 }) });
    expect(ok.localeTemplates).toEqual({ en: 10 });
  });

  it("clears the sender address when the field is emptied", async () => {
    const { service } = fakes([campaign({ id: 100, fromEmail: "a@b.co" })]);
    const c = await service.updateTriggered("alice", 100, { name: "n", fromEmail: " " });
    expect(c.fromEmail).toBeNull();
  });

  it("treats blank JSON fields as unset", async () => {
    const { service } = fakes([campaign({ id: 100 })]);
    const c = await service.updateTriggered("alice", 100, { name: "n", variablesSchema: "  ", localeTemplates: "" });
    expect(c.variablesSchema).toBeNull();
    expect(c.localeTemplates).toBeNull();
  });

  it.each(["{name: \"Spike\"}", "{bad", "[1]", '"x"', "null", "42"])(
    "rejects sample data that is not a JSON object: %s",
    async (variablesSchema) => {
      const { service, updates } = fakes([campaign({ id: 100 })]);
      const e = await service.updateTriggered("alice", 100, { name: "n", variablesSchema }).catch((x) => x);
      expect(e).toBeInstanceOf(FormValidationError);
      expect(Object.keys(e.fieldErrors)).toEqual(["variablesSchema"]);
      expect(updates).toEqual([]);
    },
  );
});

describe("CampaignService.delete", () => {
  it("deletes and returns the project for revalidation", async () => {
    const { service, rows } = fakes([campaign({ id: 100 })]);
    expect((await service.delete("alice", 100)).project.id).toBe(1);
    expect(rows.has(100)).toBe(false);
  });
});

describe("CampaignService.getTimeSeriesStats", () => {
  it("accepts only an hour or day interval and a whole, bounded number of days", async () => {
    const { service } = fakes([campaign({ id: 100, projectId: 1 })]);

    await expect(service.getTimeSeriesStats("alice", 100, { interval: "hour", days: 1 })).resolves.toEqual([]);
    await expect(service.getTimeSeriesStats("alice", 100, { interval: "day" })).resolves.toEqual([]);

    // Server action arguments arrive as the client sent them.
    const bad = [
      { interval: "week", days: 7 },
      { interval: "day'; SELECT 1; --", days: 7 },
      { interval: "day", days: "7 days'); SELECT 1; --" },
      { interval: "day", days: 0 },
      { interval: "day", days: 366 },
    ];
    for (const options of bad) {
      await expect(service.getTimeSeriesStats("alice", 100, options as never)).rejects.toBeInstanceOf(ValidationError);
    }
  });
});

describe("CampaignService through API v1", () => {
  const agent = principalFromApiKey({ id: 3, projectId: 1, permissions: ["manage"] }, null);
  const seed = () => [
    campaign({ id: 100, projectId: 1 }),
    campaign({ id: 101, projectId: 1, type: "STANDARD" as never }),
    campaign({ id: 102, projectId: 1, name: "newest" }),
    campaign({ id: 200, projectId: 2, templateId: 20 }),
  ];

  it("pages the project's triggers only, newest first", async () => {
    const { service } = fakes(seed());
    const first = await service.listPage(agent, 1, { limit: 1, beforeId: null });
    expect(first.items.map((c) => c.id)).toEqual([102]);
    const rest = await service.listPage(agent, 1, { limit: 10, beforeId: 102 });
    expect(rest).toEqual({ items: [expect.objectContaining({ id: 100 })], nextCursor: null });
    await expect(service.listPage(agent, 2, { limit: 10, beforeId: null })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("reads a trigger of its project, not another type of campaign", async () => {
    const { service } = fakes(seed());
    expect((await service.getTrigger(agent, 100)).id).toBe(100);
    await expect(service.getTrigger(agent, 101)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.getTrigger(agent, 200)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("creates a trigger with variables as an object, not a JSON string", async () => {
    const { service, rows } = fakes(seed());
    const created = await service.createFromApi(agent, 1, {
      name: "Password reset",
      templateId: 10,
      variablesSchema: { userName: "Ada", resetLink: "https://x.io/r" },
      fromEmail: "hi@x.io",
    });
    expect(created).toMatchObject({
      name: "Password reset",
      projectId: 1,
      templateId: 10,
      type: "TRIGGERED",
      variablesSchema: { userName: "Ada", resetLink: "https://x.io/r" },
      fromEmail: "hi@x.io",
      fromName: null,
      localeTemplates: null,
    });
    expect(rows.get(999)).toBe(created);
  });

  it("names the field when a template is not in the project, and stores nothing on dryRun", async () => {
    const { service, rows } = fakes(seed());
    const wrong = await service
      .createFromApi(agent, 1, { name: "T", templateId: 20, localeTemplates: { de: 99 } })
      .catch((e) => e);
    expect(wrong).toBeInstanceOf(ValidationError);
    expect(wrong.details.issues.map((i: { path: string }) => i.path)).toEqual(["templateId", "localeTemplates.de"]);

    expect(await service.createFromApi(agent, 1, { name: "T", templateId: 10 }, { dryRun: true })).toEqual({
      valid: true,
      warnings: [],
    });
    expect(rows.has(999)).toBe(false);
    await expect(service.createFromApi(agent, 1, { name: "T", templateId: 10, template: 10 })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it("warns on a dry run when the variables and the templates disagree", async () => {
    const { service } = fakes(seed());
    const check = await service.createFromApi(
      agent,
      1,
      { name: "Welcome", templateId: 30, localeTemplates: { de: 31 }, variablesSchema: { name: "Spike", dashboardUrl: "https://x" } },
      { dryRun: true },
    );
    expect(check).toEqual({
      valid: true,
      warnings: [
        expect.stringContaining("uses {{plan}}, which variablesSchema does not list"),
        expect.stringContaining("variablesSchema lists name, which the template does not use (it reads {{contact.first_name}} instead)"),
      ],
    });

    const fine = await service.createFromApi(
      agent,
      1,
      { name: "Welcome", templateId: 30, variablesSchema: { first_name: "Ada", dashboardUrl: "https://x" } },
      { dryRun: true },
    );
    expect(fine).toEqual({ valid: true, warnings: [] });
  });

  it("checks an update as the trigger would be after it", async () => {
    const { service, updates } = fakes([campaign({ id: 100, projectId: 1, templateId: 30, variablesSchema: { dashboardUrl: "https://x" } })]);
    // Nothing sent about variables: the stored schema still fits the template.
    expect(await service.updateFromApi(agent, 100, { name: "x" }, { dryRun: true })).toEqual({ valid: true, warnings: [] });
    // A new schema without dashboardUrl does not.
    const check = await service.updateFromApi(agent, 100, { variablesSchema: { userName: "Ada" } }, { dryRun: true });
    expect("valid" in check && check.warnings).toEqual([
      expect.stringContaining("{{dashboardUrl}}"),
      expect.stringContaining("lists userName"),
    ]);
    expect(updates).toHaveLength(0);
  });

  it("changes only what is sent, the template included; null clears", async () => {
    const { service, updates } = fakes(seed());
    await service.updateFromApi(agent, 100, { fromName: null, variablesSchema: { orderId: 1 } });
    expect(updates[0]).toEqual({
      id: 100,
      data: {
        name: undefined,
        description: undefined,
        templateId: undefined,
        localeTemplates: undefined,
        fromName: null,
        fromEmail: undefined,
        variablesSchema: { orderId: 1 },
      },
    });

    await expect(service.updateFromApi(agent, 100, { templateId: 20 })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.updateFromApi(agent, 100, {})).rejects.toBeInstanceOf(ValidationError);
    await expect(service.updateFromApi(agent, 200, { name: "x" })).rejects.toBeInstanceOf(NotFoundError);
    // Checked against the trigger as stored: the orderId set above is not in the (empty) template.
    expect(await service.updateFromApi(agent, 100, { name: "dry" }, { dryRun: true })).toEqual({
      valid: true,
      warnings: [expect.stringContaining("variablesSchema lists orderId")],
    });
    expect(updates).toHaveLength(1);
  });

  it("refuses a send-only key", async () => {
    const { service } = fakes(seed());
    const sender = principalFromApiKey({ id: 4, projectId: 1, permissions: ["send"] }, null);
    await expect(service.getTrigger(sender, 100)).rejects.toBeInstanceOf(PermissionRequiredError);
  });
});

describe("CampaignService audit", () => {
  const seed = () => [campaign({ id: 100, projectId: 1, name: "Reset" }), campaign({ id: 101, projectId: 1, type: "STANDARD" as never })];

  it("records who created, changed and deleted a trigger in the UI", async () => {
    const { service, audit } = fakes(seed());
    const created = await service.createTriggered("alice", { name: "Welcome", projectId: "1", templateId: "10" });
    await service.updateTriggered("alice", 100, { name: "Reset 2" });
    await service.delete("alice", 100);
    await service.delete("alice", 101);

    expect(audit).toEqual([
      { actor: { userId: "alice" }, action: "trigger.created", target: { type: "trigger", id: created.id, projectId: 1 }, details: { name: "Welcome" } },
      { actor: { userId: "alice" }, action: "trigger.updated", target: { type: "trigger", id: 100, projectId: 1 } },
      { actor: { userId: "alice" }, action: "trigger.deleted", target: { type: "trigger", id: 100, projectId: 1 }, details: { name: "Reset 2" } },
    ]);
  });

  it("names the key, its client and the fields changed through the API; a dry run records nothing", async () => {
    const { service, audit } = fakes(seed());
    const agent = principalFromApiKey({ id: 3, projectId: 1, permissions: ["manage"] }, "mcp/0.2.1");
    await service.createFromApi(agent, 1, { name: "T", templateId: 10 }, { dryRun: true });
    await service.updateFromApi(agent, 100, { name: "dry" }, { dryRun: true });
    expect(audit).toEqual([]);

    await service.createFromApi(agent, 1, { name: "T", templateId: 10 });
    await service.updateFromApi(agent, 100, { name: "N", fromEmail: "a@x.io" });
    expect(audit.map((e) => [e.action, e.actor, e.details])).toEqual([
      ["trigger.created", { apiKeyId: 3, client: "mcp/0.2.1" }, { name: "T" }],
      ["trigger.updated", { apiKeyId: 3, client: "mcp/0.2.1" }, { fields: ["name", "fromEmail"] }],
    ]);
  });

  it("names the AI app of an OAuth user", async () => {
    const { service, audit } = fakes(seed());
    const user = {
      projectId: 1,
      permissions: ["manage"] as const,
      source: "oauth" as const,
      actor: { userId: "alice" },
      client: "mcp/0.2.1",
      application: { clientId: "client_01", name: "Cursor" },
    };
    await service.createFromApi(user, 1, { name: "T", templateId: 10 });
    expect(audit[0]!.actor).toEqual({ userId: "alice", client: "mcp/0.2.1", application: { clientId: "client_01", name: "Cursor" } });
  });
});

describe("CampaignService project caps", () => {
  const agent = principalFromApiKey({ id: 3, projectId: 1, permissions: ["manage"] }, null);

  it("refuses a new trigger through the API once the project holds the cap, dry run included", async () => {
    const { service, repos, rows } = fakes([campaign({ id: 100, projectId: 1 })]);
    vi.mocked(repos.campaigns.countTriggered).mockResolvedValue(300);

    const dry = await service.createFromApi(agent, 1, { name: "T", templateId: 10 }, { dryRun: true }).catch((e) => e);
    expect(dry).toBeInstanceOf(LimitReachedError);
    const error = await service.createFromApi(agent, 1, { name: "T", templateId: 10 }).catch((e) => e);
    expect(error).toBeInstanceOf(LimitReachedError);
    expect(error).toMatchObject({ code: "LIMIT_REACHED", statusCode: 409, details: { resource: "triggers", limit: 300 } });
    expect(rows.has(999)).toBe(false);
    expect(repos.campaigns.countTriggered).toHaveBeenCalledWith(1);
  });

  it("creates below the cap, and never limits the UI", async () => {
    const { service, repos } = fakes([campaign({ id: 100, projectId: 1 })]);
    expect(await service.createFromApi(agent, 1, { name: "T", templateId: 10 })).toMatchObject({ id: 999 });
    vi.mocked(repos.campaigns.countTriggered).mockResolvedValue(300);
    expect(await service.createTriggered("alice", { name: "UI", projectId: "1", templateId: "10" })).toMatchObject({ name: "UI" });
  });
});

