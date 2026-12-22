import { describe, it, expect, vi } from "vitest";
import { MAX_HTML_TEMPLATE_LENGTH, TemplateService, TEST_SEND_TIMEOUT_MS, isHtmlTemplate, mergeTagsFromVariables } from "../services/emailTemplateService";
import { SavedRowService } from "../services/savedRowService";
import { ProjectService } from "../services/projectService";
import { SettingsService } from "../services/settingsService";
import { EMPTY_EMAIL_DESIGN } from "../constants";
import { ServiceHooks } from "../hooks";
import { FormValidationError, LimitReachedError, NotFoundError, ProviderError, RecipientNotAllowedError, SandboxLimitError, ValidationError } from "../errors";
import { AccessGuard, ownerAccessPolicy } from "../access";
import { principalFromApiKey } from "../api-principal";
import type { ApiKey, Campaign, EmailProvider, Project, SavedRow } from "../domain";
import type { EmailDesignDocument } from "../emailDesign";
import type { EmailTemplate, EmailTemplateVersion, NewEmailTemplateVersion } from "../emailTemplate";
import type { SendMailOptions, SendMailResult, TestSandbox } from "../ports";

const p1 = { id: 1, userId: "alice", name: "Alpha", providerId: 5, createdAt: new Date(), updatedAt: new Date() } as Project;
const p2 = { id: 2, userId: "bob", name: "Beta", providerId: 6, createdAt: new Date(), updatedAt: new Date() } as Project;
const p3 = { id: 3, userId: "alice", name: "NoProvider", providerId: null, createdAt: new Date(), updatedAt: new Date() } as Project;
const projectsRepo = () => {
  const rows = new Map([p1, p2, p3].map((p) => [p.id, p]));
  return {
    rows,
    findById: async (id: number) => rows.get(id) ?? null,
    listForUser: async (u: string) => [...rows.values()].filter((p) => p.userId === u),
    listForOrganization: async (o: string) => [...rows.values()].filter((p) => p.organizationId === o),
    findAll: async () => [...rows.values()],
    create: async (d: { name: string; description?: string | null; userId?: string | null }) => {
      const p = { id: 9, ...d, createdAt: new Date(), updatedAt: new Date() } as Project;
      rows.set(9, p);
      return p;
    },
    update: async (id: number, d: Partial<Project>) => {
      if (!rows.has(id)) return null;
      const u = { ...rows.get(id)!, ...d };
      rows.set(id, u);
      return u;
    },
    delete: async (id: number) => { rows.delete(id); },
  };
};

const tpl = (id: number, projectId: number, over: Partial<EmailTemplate> = {}): EmailTemplate =>
  ({ id, projectId, name: `t${id}`, subject: `s${id}`, preheader: null, html: "", designJson: null, locale: "en", status: "DRAFT", createdAt: new Date(), updatedAt: new Date(), ...over }) as EmailTemplate;

/** An in-memory version history, numbered per template like the real one. */
function versionsFake() {
  const rows: EmailTemplateVersion[] = [];
  const ofTemplate = (tid: number) => rows.filter((r) => r.templateId === tid).sort((a, b) => b.version - a.version);
  return {
    rows,
    latest: async (tid: number) => ofTemplate(tid)[0] ?? null,
    append: vi.fn(async (d: NewEmailTemplateVersion) => {
      const v: EmailTemplateVersion = {
        id: rows.length + 1,
        templateId: d.templateId,
        version: ofTemplate(d.templateId).length + 1,
        design: d.design,
        html: d.html ?? null,
        format: d.html ? "html" : "design",
        subject: d.subject,
        preheader: d.preheader,
        source: d.source,
        author: d.createdByUserId ? { kind: "user", userId: d.createdByUserId, name: null, email: "a@x.io" } : null,
        createdAt: new Date(),
      };
      rows.push(v);
      return v;
    }),
    listByTemplate: async (tid: number, limit: number) =>
      ofTemplate(tid)
        .slice(0, limit)
        .map(({ design: _design, html: _html, ...summary }) => summary),
    findById: async (id: number) => rows.find((r) => r.id === id) ?? null,
  };
}

/** A design that is not the empty one a new template starts with. */
const designA = { ...EMPTY_EMAIL_DESIGN, rows: [{ id: "a" }] } as unknown as EmailDesignDocument;
const designB = { ...EMPTY_EMAIL_DESIGN, rows: [{ id: "b" }] } as unknown as EmailDesignDocument;

function templateFakes() {
  const templates = new Map(
    [
      // A new template starts with the empty design (an HTML template has none).
      tpl(10, 1, { designJson: EMPTY_EMAIL_DESIGN }),
      tpl(20, 2),
      tpl(11, 1, { designJson: { ...EMPTY_EMAIL_DESIGN, rows: [] } }),
      // Saved before versions existed: real content, no history.
      tpl(12, 3, { designJson: designA, subject: "Old subject", preheader: "Old pre" }),
    ].map((t) => [t.id, t]),
  );
  const campaigns: Campaign[] = [
    { id: 100, projectId: 1, templateId: 10, variablesSchema: { first_name: "x", order_id: 1 } } as unknown as Campaign,
    { id: 200, projectId: 2, templateId: 20 } as unknown as Campaign,
  ];
  const providers: EmailProvider[] = [
    { id: 5, userId: "alice", channel: "email", type: "RESEND", name: "r", config: {}, isActive: true, createdAt: new Date(), updatedAt: new Date() },
    { id: 6, userId: "bob", channel: "email", type: "RESEND", name: "r", config: {}, isActive: true, createdAt: new Date(), updatedAt: new Date() },
  ];
  const mailer = { send: vi.fn(async (): Promise<SendMailResult> => ({ success: true, messageId: "m-1" })) };
  const mailerFor = vi.fn((_provider: EmailProvider) => mailer);
  const repos = {
    templates: {
      findById: async (id: number) => templates.get(id) ?? null,
      findByProject: async (pid: number) => [...templates.values()].filter((t) => t.projectId === pid),
      findPageByProject: async (pid: number, limit: number, beforeId: number | null) =>
        [...templates.values()]
          .filter((t) => t.projectId === pid && (beforeId === null || t.id < beforeId))
          .sort((a, b) => b.id - a.id)
          .slice(0, limit),
      countByProject: vi.fn(async (pid: number) => [...templates.values()].filter((t) => t.projectId === pid).length),
      create: vi.fn(async (d: any) => ({ ...tpl(99, d.projectId), ...d })),
      update: vi.fn(async (d: any) => (templates.has(d.id) ? { ...templates.get(d.id)!, ...d } : null)),
      delete: vi.fn(async (id: number) => { templates.delete(id); }),
    },
    projects: projectsRepo(),
    campaigns: {
      findById: async (id: number) => campaigns.find((c) => c.id === id) ?? null,
      findByTemplateId: async (tid: number) => campaigns.find((c) => c.templateId === tid) ?? null,
    },
    providers: { findById: async (id: number) => providers.find((p) => p.id === id) ?? null },
    templateVersions: versionsFake(),
  };
  const service = new TemplateService(repos, mailerFor, { appUrl: "https://app.test", defaultFromEmail: "hello@app.test" });
  return { service, repos, mailer, mailerFor, templates };
}

describe("TemplateService", () => {
  it("lists, creates and deletes inside the user's project only", async () => {
    const { service, repos } = templateFakes();
    expect((await service.listProjectTemplates("alice", 1)).map((t) => t.id)).toEqual([10, 11]);
    await expect(service.listProjectTemplates("alice", 2)).rejects.toBeInstanceOf(NotFoundError);

    const created = await service.create("alice", 1, { name: " New ", subject: "Hi", locale: "" });
    expect(repos.templates.create).toHaveBeenCalledWith({
      projectId: 1, name: "New", subject: "Hi", locale: "en", html: "<p>Empty template</p>", designJson: EMPTY_EMAIL_DESIGN,
    });
    expect(created.name).toBe("New");
    const e = await service.create("alice", 1, { name: "", subject: "" }).catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(Object.keys(e.fieldErrors).sort()).toEqual(["name", "subject"]);

    await expect(service.delete("alice", 1, 20)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.delete("alice", 2, 20)).rejects.toBeInstanceOf(NotFoundError);
    await service.delete("alice", 1, 10);
    expect(repos.templates.delete).toHaveBeenCalledWith(10);
  });

  it("previews a template with its tags left in and every conditional part shown", async () => {
    const { service, templates } = templateFakes();
    const block = (id: string, text: string) => ({ id, type: "paragraph", data: { text } });
    const row = (id: string, text: string, extra: object = {}) => ({
      id, type: "row", settings: {}, columns: [{ id: `c-${id}`, width: 100, blocks: [block(`b-${id}`, text)] }], ...extra,
    });
    templates.set(10, tpl(10, 1, {
      name: "Offer",
      subject: "Hi {{contact.first_name}}",
      designJson: {
        ...EMPTY_EMAIL_DESIGN,
        rows: [
          row("r1", "Hello {{contact.first_name}}"),
          row("r2", "A discount for you", { condition: { variable: "event.reason", operator: "equals", value: "too_expensive" } }),
          row("r3", "Item {{item.name}}", { loop: { variable: "items", alias: "item" } }),
        ],
      } as never,
    }));
    const preview = await service.preview("alice", 10);
    expect(preview).toMatchObject({ name: "Offer", subject: "Hi {{contact.first_name}}", isEmpty: false, hasConditions: true });
    expect(preview.html).toContain("{{contact.first_name}}");
    expect(preview.html).toContain("A discount for you");
    expect(preview.html).toContain("Item {{item.name}}");

    templates.set(11, tpl(11, 1, { designJson: EMPTY_EMAIL_DESIGN }));
    expect(await service.preview("alice", 11)).toMatchObject({ isEmpty: true, hasConditions: false });
    templates.set(11, tpl(11, 1, { designJson: null, html: '<p>Hi *|FNAME|*</p><a href="javascript:alert(1)">x</a>' }));
    const coded = await service.preview("alice", 11);
    expect(coded.html).toContain("*|FNAME|*");
    expect(coded.html).not.toContain("javascript:");
    await expect(service.preview("alice", 20)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("previews a template as one recipient sees it when given sample values", async () => {
    const { service, templates } = templateFakes();
    const block = (id: string, text: string, operator: string) => ({ id, type: "paragraph", data: { text }, condition: { variable: "event.amount", operator } });
    templates.set(10, tpl(10, 1, {
      subject: "{{event.plan}} & you",
      designJson: {
        ...EMPTY_EMAIL_DESIGN,
        rows: [{ id: "r", type: "row", settings: {}, columns: [{ id: "c", width: 100, blocks: [block("a", "We charge {{event.amount}}", "is_set"), block("b", "No amount", "is_not_set")] }] }],
      } as never,
    }));
    const known = await service.preview("alice", 10, { event: { plan: "Pro", amount: "$29" } });
    expect(known).toMatchObject({ subject: "Pro & you", hasConditions: false, isEmpty: false });
    expect(known.html).toContain("We charge $29");
    expect(known.html).not.toContain("No amount");
    const unknown = await service.preview("alice", 10, { event: { plan: "Pro", amount: null } });
    expect(unknown.html).toContain("No amount");

    templates.set(11, tpl(11, 1, { designJson: null, html: '<a href="{{event.url}}">{{event.plan}}</a>' }));
    const coded = await service.preview("alice", 11, { event: { plan: "Pro", url: "javascript:alert(1)" } });
    expect(coded.html).toBe('<a href="#">Pro</a>');
    await expect(service.preview("alice", 20, {})).rejects.toBeInstanceOf(NotFoundError);
  });

  it("sends a saved template to the signed-in user's own address, and only there", async () => {
    const { repos, mailer, templates } = templateFakes();
    const users = { findById: async (id: string) => (id === "alice" ? ({ id, email: "Alice@x.io" } as never) : null) };
    const settings = { appUrl: "https://app.test", defaultFromEmail: "hello@app.test" };
    const service = new TemplateService(repos, () => mailer, settings, new AccessGuard(repos.projects, ownerAccessPolicy, users));
    templates.set(10, tpl(10, 1, { subject: "Your {{event.plan}} plan", designJson: EMPTY_EMAIL_DESIGN }));

    expect(await service.sendToMe("alice", 10, { event: { plan: "Pro" } })).toEqual({ to: "alice@x.io", viaSandbox: false });
    expect((mailer.send.mock.calls[0] as any)[0]).toMatchObject({ to: "alice@x.io", subject: "[TEST] Your Pro plan" });

    await expect(service.sendToMe("alice", 20)).rejects.toBeInstanceOf(NotFoundError);
    const noUsers = new TemplateService(repos, () => mailer, settings);
    await expect(noUsers.sendToMe("alice", 10)).rejects.toThrow(/no email address/);
    expect(mailer.send).toHaveBeenCalledTimes(1);
  });

  it("loads editor data with the trigger's variables as merge tags", async () => {
    const { service } = templateFakes();
    const data = await service.loadEditorData("alice", 10);
    expect(data.campaign?.id).toBe(100);
    expect(data.design).toEqual(EMPTY_EMAIL_DESIGN);
    expect(data.mergeTags).toEqual([
      { label: "First Name", value: "{{first_name}}", category: "custom" },
      { label: "Order Id", value: "{{order_id}}", category: "custom" },
    ]);
    // A campaign id from the URL must be in the same project.
    expect((await service.loadEditorData("alice", 10, 200)).campaign).toBeNull();
    expect((await service.loadEditorData("alice", 11)).campaign).toBeNull();
    await expect(service.loadEditorData("alice", 20)).rejects.toBeInstanceOf(NotFoundError);
    expect(mergeTagsFromVariables(null)).toEqual([]);
  });

  it("saves from the editor only for the owner", async () => {
    const { service, repos } = templateFakes();
    await expect(service.saveFromEditor("bob", 10, { design: EMPTY_EMAIL_DESIGN, html: "<p/>" })).rejects.toBeInstanceOf(NotFoundError);
    await service.saveFromEditor("alice", 10, { design: EMPTY_EMAIL_DESIGN, html: "<p/>", metadata: { name: "N", subject: "S", preheader: "P" } });
    expect(repos.templates.update).toHaveBeenCalledWith({ id: 10, designJson: EMPTY_EMAIL_DESIGN, html: "<p/>", name: "N", subject: "S", locale: undefined, preheader: "P" });
  });

  describe("HTML templates (no design, IHO-7)", () => {
    const html = '<html><body><p>Hi {{first_name}}</p><a href="{{reset_url}}">Reset</a></body></html>';
    const withHtmlTemplate = () => {
      const fakes = templateFakes();
      fakes.templates.set(13, tpl(13, 1, { html, designJson: null, subject: "Reset" }));
      return fakes;
    };

    it("tells an HTML template from a designed one", () => {
      expect(isHtmlTemplate({ designJson: null })).toBe(true);
      expect(isHtmlTemplate({ designJson: EMPTY_EMAIL_DESIGN })).toBe(false);
    });

    it("hands the editor page the code of an HTML template, and null for a designed one", async () => {
      const { service } = withHtmlTemplate();
      expect((await service.loadEditorData("alice", 13)).html).toBe(html);
      expect((await service.loadEditorData("alice", 10)).html).toBeNull();
    });

    it("refuses the visual editor's save on an HTML template, so the code is never replaced by an empty design", async () => {
      const { service, repos } = withHtmlTemplate();
      const e = await service.saveFromEditor("alice", 13, { design: EMPTY_EMAIL_DESIGN, html: "<p>Empty</p>" }).catch((x) => x);
      expect(e).toBeInstanceOf(ValidationError);
      expect(repos.templates.update).not.toHaveBeenCalled();
    });

    it("saves the code and the info of an HTML template", async () => {
      const { service, repos } = withHtmlTemplate();
      await service.saveHtml("alice", 13, { html: "<p>New</p>", name: " Reset ", subject: "Reset it", preheader: "", locale: "" });
      expect(repos.templates.update).toHaveBeenCalledWith({
        id: 13, html: "<p>New</p>", name: "Reset", subject: "Reset it", preheader: "", locale: "en",
      });
    });

    it("saveHtml checks access, the input, and that the template is an HTML one", async () => {
      const { service, repos } = withHtmlTemplate();
      await expect(service.saveHtml("bob", 13, { html: "<p/>", name: "n", subject: "s" })).rejects.toBeInstanceOf(NotFoundError);
      await expect(service.saveHtml("alice", 13, { html: "   ", name: "n", subject: "s" })).rejects.toThrow(/no HTML/);
      await expect(service.saveHtml("alice", 13, { html: "x".repeat(MAX_HTML_TEMPLATE_LENGTH + 1), name: "n", subject: "s" })).rejects.toThrow(/too large/);
      await expect(service.saveHtml("alice", 13, { html: "<p/>", name: "", subject: "s" })).rejects.toThrow(/Name is required/);
      // A designed template's HTML is what its design renders: never written as code.
      await expect(service.saveHtml("alice", 10, { html: "<p/>", name: "n", subject: "s" })).rejects.toBeInstanceOf(ValidationError);
      expect(repos.templates.update).not.toHaveBeenCalled();
    });

    it("keeps the imported code as a baseline on the first save, then a version per save", async () => {
      const { service, repos } = withHtmlTemplate();
      await service.saveHtml("alice", 13, { html: "<p>Edited</p>", name: "t13", subject: "Reset" });
      const rows = repos.templateVersions.rows;
      expect(rows).toEqual([
        expect.objectContaining({ version: 1, source: "baseline", html, format: "html" }),
        expect.objectContaining({ version: 2, source: "editor", html: "<p>Edited</p>", format: "html", author: expect.objectContaining({ kind: "user", userId: "alice" }) }),
      ]);
      expect(rows[1].design).toEqual(EMPTY_EMAIL_DESIGN);
    });

    it("adds no version when the code and info did not change", async () => {
      const { service, repos } = withHtmlTemplate();
      await service.saveHtml("alice", 13, { html: "<p>Edited</p>", name: "t13", subject: "Reset" });
      await service.saveHtml("alice", 13, { html: "<p>Edited</p>", name: "Renamed", subject: "Reset" });
      expect(repos.templateVersions.rows).toHaveLength(2);
      await service.saveHtml("alice", 13, { html: "<p>Edited again</p>", name: "Renamed", subject: "Reset" });
      expect(repos.templateVersions.rows).toHaveLength(3);
    });

    it("lists HTML versions apart from design versions", async () => {
      const { service } = withHtmlTemplate();
      await service.saveHtml("alice", 13, { html: "<p>Edited</p>", name: "t13", subject: "Reset" });
      await service.saveFromEditor("alice", 11, { design: designA, html: "<p/>" });
      expect((await service.listVersions("alice", 13)).map((v) => v.format)).toEqual(["html", "html"]);
      expect((await service.listVersions("alice", 11)).map((v) => v.format)).toEqual(["design"]);
      const restored = await service.getVersion("alice", 13, (await service.listVersions("alice", 13))[0].id);
      expect(restored.html).toBe("<p>Edited</p>");
    });

    it("sends a test of the code with its tags filled in", async () => {
      const { service, mailer } = withHtmlTemplate();
      await service.sendTest("alice", 13, { to: "a@b.co", html, data: { first_name: "Ada", reset_url: "https://app.test/r" } });
      const sent = (mailer.send.mock.calls[0] as any)[0];
      expect(sent.html).toContain("<p>Hi Ada</p>");
      expect(sent.html).toContain('href="https://app.test/r"');
      expect(sent.html).not.toContain("{{");
    });

    it("checks the links a tag fills in, as a real send does", async () => {
      const { service, mailer } = withHtmlTemplate();
      await service.sendTest("alice", 13, { to: "a@b.co", html, data: { first_name: "Ada", reset_url: "javascript:alert(1)" } });
      const sent = (mailer.send.mock.calls[0] as any)[0];
      expect(sent.html).not.toContain("javascript:");
    });

    it("an agent's test send of an HTML template sends its code, not an empty design", async () => {
      const { repos, mailer } = withHtmlTemplate();
      const service = new TemplateService(repos, () => mailer, { appUrl: "https://app.test", defaultFromEmail: "hello@app.test" });
      const spy = vi.spyOn(service, "sendTest");
      await service.sendTestFromApi("alice", 13, { to: "a@b.co" }).catch(() => undefined);
      expect(spy.mock.calls[0]?.[2]).toMatchObject({ html });
      expect(spy.mock.calls[0]?.[2]).not.toHaveProperty("design");
    });
  });

  it("keeps a version per save, and none when nothing changed", async () => {
    const { service, repos } = templateFakes();
    const versions = repos.templateVersions;
    const save = (design: EmailDesignDocument, subject: string) =>
      service.saveFromEditor("alice", 10, { design, html: "<p/>", metadata: { name: "N", subject, preheader: null } });

    await save(designA, "S");
    expect(versions.rows).toHaveLength(1);
    expect(versions.rows[0]).toMatchObject({
      templateId: 10,
      version: 1,
      design: designA,
      subject: "S",
      preheader: null,
      source: "editor",
      author: { kind: "user", userId: "alice" },
    });

    // Same content again, keys in another order: not a change.
    const reorder = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(reorder)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.keys(v).reverse().map((k) => [k, reorder((v as Record<string, unknown>)[k])]))
          : v;
    await save(reorder(designA) as EmailDesignDocument, "S");
    expect(versions.rows).toHaveLength(1);

    await save(designA, "S2");
    await save(designB, "S2");
    expect(versions.rows.map((v) => [v.version, v.subject])).toEqual([
      [1, "S"],
      [2, "S2"],
      [3, "S2"],
    ]);
  });

  it("writes the version before the template, so a failed save leaves no gap", async () => {
    const { service, repos } = templateFakes();
    repos.templates.update.mockRejectedValueOnce(new Error("db down"));
    const input = { design: designA, html: "<p/>", metadata: { name: "N", subject: "S" } };

    await expect(service.saveFromEditor("alice", 10, input)).rejects.toThrow("db down");
    await service.saveFromEditor("alice", 10, input);
    // The retry is the same content: one version, and the template is saved.
    expect(repos.templateVersions.rows).toHaveLength(1);
    expect(repos.templates.update).toHaveBeenCalledTimes(2);
  });

  it("keeps what a template had before versions as a baseline on its first save", async () => {
    const { service, repos } = templateFakes();
    await service.saveFromEditor("alice", 12, { design: designB, html: "<p/>", metadata: { name: "t", subject: "New" } });

    expect(repos.templateVersions.rows.map((v) => [v.version, v.source, v.subject, v.preheader, v.author])).toEqual([
      [1, "baseline", "Old subject", "Old pre", null],
      [2, "editor", "New", null, expect.objectContaining({ userId: "alice" })],
    ]);
    expect(repos.templateVersions.rows[0].design).toEqual(designA);
  });

  it("adds no baseline for a new template's empty design", async () => {
    const { service, repos } = templateFakes();
    await service.saveFromEditor("alice", 11, { design: designA, html: "<p/>" });
    expect(repos.templateVersions.rows.map((v) => v.source)).toEqual(["editor"]);
    // No metadata: the version keeps the template's own subject.
    expect(repos.templateVersions.rows[0].subject).toBe("s11");
  });

  it("lists and reads versions only for the template's owner, and only of that template", async () => {
    const { service } = templateFakes();
    await service.saveFromEditor("alice", 10, { design: designA, html: "<p/>" });
    await service.saveFromEditor("alice", 10, { design: designB, html: "<p/>" });
    await service.saveFromEditor("alice", 11, { design: designA, html: "<p/>" });

    const list = await service.listVersions("alice", 10);
    expect(list.map((v) => v.version)).toEqual([2, 1]);
    expect(list[0]).not.toHaveProperty("design");
    await expect(service.listVersions("bob", 10)).rejects.toBeInstanceOf(NotFoundError);

    expect((await service.getVersion("alice", 10, list[1].id)).design).toEqual(designA);
    const ofOther = (await service.listVersions("alice", 11))[0];
    await expect(service.getVersion("alice", 10, ofOther.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.getVersion("bob", 10, list[0].id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("sendTest checks addresses, provider presence and ownership, then sends the rendered mail now", async () => {
    const { service, mailer, mailerFor } = templateFakes();
    const design = EMPTY_EMAIL_DESIGN;
    await expect(service.sendTest("alice", 10, { to: "a@b, c@d", design })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.sendTest("alice", 10, { to: "a@b.co", from: "Me <x@y.co>", design })).rejects.toBeInstanceOf(ValidationError);
    // Project 3 has no provider.
    const { service: s3, mailer: m3 } = templateFakes();
    s3["repos"].templates.findById = async () => tpl(30, 3);
    await expect(s3.sendTest("alice", 30, { to: "a@b.co", design })).rejects.toThrow(/No email provider/);
    expect(m3.send).not.toHaveBeenCalled();

    const r = await service.sendTest("alice", 10, { to: "a@b.co", from: "", design, subject: "" });
    expect(r).toEqual({ messageId: "m-1" });
    expect(mailerFor.mock.calls[0][0]).toMatchObject({ id: 5 });
    const sent = (mailer.send.mock.calls[0] as any)[0];
    expect(sent).toMatchObject({ to: "a@b.co", from: "hello@app.test", subject: "[TEST] s10" });
    expect(sent.html).toContain("<");
    expect(typeof sent.text).toBe("string");
  });

  it("sendTest through the API goes only to the organization's members", async () => {
    const { repos, mailer } = templateFakes();
    const audit = vi.fn(async () => {});
    const guard = new AccessGuard(repos.projects, ownerAccessPolicy, {
      findById: async (id: string) => (id === "alice" ? ({ id, email: "Alice@x.io" } as never) : null),
    });
    const service = new TemplateService(
      repos,
      () => mailer,
      { appUrl: "https://app.test", defaultFromEmail: "hello@app.test" },
      guard,
      new ServiceHooks({ audit: { record: audit } }),
    );
    const agent = principalFromApiKey({ id: 3, projectId: 1, permissions: ["manage"] }, "mcp/1.0.0");

    const refused = await service.sendTest(agent, 10, { to: "eve@x.io", design: EMPTY_EMAIL_DESIGN }).catch((e) => e);
    expect(refused).toBeInstanceOf(RecipientNotAllowedError);
    // Self-hosted (no policy list): the owner's address, and the message says so.
    expect(refused.details).toEqual({ allowed: ["alice@x.io"], scope: "owner" });
    expect(refused.message).toContain("project owner");
    expect(refused.hint).toContain("alice@x.io");
    expect(mailer.send).not.toHaveBeenCalled();

    await service.sendTest(agent, 10, { to: "ALICE@x.io", design: EMPTY_EMAIL_DESIGN });
    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { apiKeyId: 3, client: "mcp/1.0.0" }, action: "template.test_sent" }),
    );

    // Another project's template is not there for this key.
    await expect(service.sendTest(agent, 20, { to: "alice@x.io", design: EMPTY_EMAIL_DESIGN })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    // The editor still tests on any address.
    await service.sendTest("alice", 10, { to: "eve@x.io", design: EMPTY_EMAIL_DESIGN });
    expect(mailer.send).toHaveBeenCalledTimes(2);
  });

  describe("sendTest through the host's sandbox (no provider)", () => {
    /** Project 3 has no provider; template 12 is in it. */
    function sandboxed(sandboxOver: Partial<TestSandbox> = {}) {
      const { repos, mailer, mailerFor } = templateFakes();
      const record = vi.fn(async () => {});
      const audit = vi.fn(async () => {});
      const sandbox = {
        recipients: vi.fn(async () => ["Alice@x.io"]),
        send: vi.fn(async (_p: Project, _m: Omit<SendMailOptions, "from">) => ({ success: true, messageId: "sb-1", remaining: 29 })),
        ...sandboxOver,
      };
      const service = new TemplateService(
        repos,
        mailerFor,
        { appUrl: "https://app.test", defaultFromEmail: "hello@app.test" },
        undefined,
        new ServiceHooks({ usage: { record }, audit: { record: audit } }),
        undefined,
        sandbox as TestSandbox,
      );
      return { service, sandbox, mailer, mailerFor, record, audit };
    }

    it("sends through the sandbox to a confirmed member, without a sender, and says what is left", async () => {
      const { service, sandbox, mailerFor, record, audit } = sandboxed();
      const r = await service.sendTest("alice", 12, { to: "ALICE@x.io", from: "Me <not checked>", design: EMPTY_EMAIL_DESIGN });
      expect(r).toEqual({ messageId: "sb-1", sandbox: { remaining: 29 } });
      expect(mailerFor).not.toHaveBeenCalled();
      const [project, mail] = (sandbox.send as ReturnType<typeof vi.fn>).mock.calls[0] as [Project, Omit<SendMailOptions, "from">];
      expect(project.id).toBe(3);
      expect(mail).not.toHaveProperty("from");
      expect(mail).toMatchObject({ to: "ALICE@x.io", subject: "[TEST] Old subject" });
      expect(record).toHaveBeenCalledWith({ type: "email.sent", projectId: 3, campaignId: null, provider: "sandbox", test: true });
      expect(audit).toHaveBeenCalledWith(expect.objectContaining({ details: { provider: "sandbox", success: true } }));
    });

    it("refuses other addresses, from the editor too", async () => {
      const { service, sandbox } = sandboxed();
      const e = await service.sendTest("alice", 12, { to: "eve@x.io", design: EMPTY_EMAIL_DESIGN }).catch((x) => x);
      expect(e).toBeInstanceOf(RecipientNotAllowedError);
      expect(e.details).toEqual({ allowed: ["alice@x.io"], scope: "sandbox" });
      expect(e.message).toContain("sandbox");
      expect(e.hint).toContain("verify your sending domain");
      expect(sandbox.send).not.toHaveBeenCalled();
    });

    it("passes the sandbox's limit through and records nothing", async () => {
      const { service, record } = sandboxed({ send: vi.fn(async () => Promise.reject(new SandboxLimitError(30))) });
      const e = await service.sendTest("alice", 12, { to: "alice@x.io", design: EMPTY_EMAIL_DESIGN }).catch((x) => x);
      expect(e).toBeInstanceOf(SandboxLimitError);
      expect(e.code).toBe("SANDBOX_LIMIT_REACHED");
      expect(record).not.toHaveBeenCalled();
    });

    it("turns a refusal into a ProviderError", async () => {
      const { service } = sandboxed({ send: vi.fn(async () => ({ success: false, error: "Resend said no", remaining: 30 })) });
      const e = await service.sendTest("alice", 12, { to: "alice@x.io", design: EMPTY_EMAIL_DESIGN }).catch((x) => x);
      expect(e).toBeInstanceOf(ProviderError);
      expect(e.message).toContain("Resend said no");
    });

    it("leaves a workspace with a provider on its provider", async () => {
      const { service, sandbox, mailer } = sandboxed();
      expect(await service.sendTest("alice", 10, { to: "eve@x.io", design: EMPTY_EMAIL_DESIGN })).toEqual({ messageId: "m-1" });
      expect(mailer.send).toHaveBeenCalled();
      expect(sandbox.send).not.toHaveBeenCalled();
      expect(sandbox.recipients).not.toHaveBeenCalled();
    });

    it("tells the editor and the API about the sandbox", async () => {
      const { service } = sandboxed();
      expect((await service.loadEditorData("alice", 12)).testSandbox).toBe(true);
      expect((await service.loadEditorData("alice", 10)).testSandbox).toBe(false);
      const agent = principalFromApiKey({ id: 3, projectId: 3, permissions: ["manage"] }, "mcp/1.0.0");
      // The API sends the saved design; template 12's stand-in design does not render.
      service["repos"].templates.findById = async (id: number) => (id === 12 ? tpl(12, 3, { designJson: EMPTY_EMAIL_DESIGN }) : null);
      const r = await service.sendTestFromApi(agent, 12, { to: "alice@x.io" });
      expect(r).toMatchObject({ to: "alice@x.io", messageId: "sb-1", sandbox: { remaining: 29 } });
      expect(r.sandbox!.next).toContain("verify your sending domain");
    });
  });

  it("has no sandbox on its own: a test without a provider is refused as before", async () => {
    const { service } = templateFakes();
    expect((await service.loadEditorData("alice", 12)).testSandbox).toBe(false);
    await expect(service.sendTest("alice", 12, { to: "a@b.co", design: EMPTY_EMAIL_DESIGN })).rejects.toThrow(/No email provider/);
  });

  it("sendTest records the send as a test", async () => {
    const { repos } = templateFakes();
    const record = vi.fn(async () => {});
    const mailer = { send: vi.fn(async (): Promise<SendMailResult> => ({ success: true, messageId: "m-1" })) };
    const service = new TemplateService(
      repos,
      () => mailer,
      { appUrl: "https://app.test", defaultFromEmail: "hello@app.test" },
      undefined,
      new ServiceHooks({ usage: { record } }),
    );
    await service.sendTest("alice", 10, { to: "a@b.co", design: EMPTY_EMAIL_DESIGN });
    expect(record).toHaveBeenCalledWith({ type: "email.sent", projectId: 1, campaignId: null, provider: "RESEND", test: true });
  });

  it("sendTest without a sender goes out from the workspace's verified domain where the host restricts senders", async () => {
    const { repos } = templateFakes();
    const mailer = { send: vi.fn(async (_mail: unknown): Promise<SendMailResult> => ({ success: true, messageId: "m-1" })) };
    const service = new TemplateService(
      repos,
      () => mailer,
      { appUrl: "https://app.test", defaultFromEmail: "hello@app.test" },
      undefined,
      undefined,
      undefined,
      undefined,
      { verifiedDomains: async () => ["acme.com"] },
    );
    await service.sendTest("alice", 10, { to: "a@b.co", from: "", design: EMPTY_EMAIL_DESIGN });
    expect(mailer.send.mock.calls[0][0]).toMatchObject({ from: "hello@acme.com" });
  });

  it("sendTest returns the provider's refusal as a ProviderError", async () => {
    const { service, mailer } = templateFakes();
    mailer.send.mockResolvedValueOnce({ success: false, error: "API key is invalid", permanent: true });
    const e = await service.sendTest("alice", 10, { to: "a@b.co", design: EMPTY_EMAIL_DESIGN }).catch((x) => x);
    expect(e).toBeInstanceOf(ProviderError);
    expect(e.message).toContain("API key is invalid");
  });

  it("sendTest gives up waiting after the timeout and says the email may still arrive", async () => {
    vi.useFakeTimers();
    try {
      const { service, mailer } = templateFakes();
      mailer.send.mockReturnValueOnce(new Promise(() => {}));
      const pending = service.sendTest("alice", 10, { to: "a@b.co", design: EMPTY_EMAIL_DESIGN }).catch((x) => x);
      // The timer starts in the same tick as the send: wait for the send, then run the clock.
      for (let i = 0; i < 100 && mailer.send.mock.calls.length === 0; i++) await Promise.resolve();
      expect(mailer.send).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(TEST_SEND_TIMEOUT_MS + 1);
      const e = await pending;
      expect(e).toBeInstanceOf(ProviderError);
      expect(e.message).toMatch(/may still arrive/);
    } finally {
      vi.useRealTimers();
    }
  });

});

describe("SavedRowService", () => {
  const rows: SavedRow[] = [{ id: 1, userId: "alice", projectId: null, name: "hero", data: {}, createdAt: new Date(), updatedAt: new Date() }];
  const repo = {
    findById: async (id: number) => rows.find((r) => r.id === id) ?? null,
    findByUser: async (u: string) => rows.filter((r) => r.userId === u),
    create: vi.fn(async (d: any) => ({ id: 2, ...d, createdAt: new Date(), updatedAt: new Date() })),
    delete: vi.fn(async () => {}),
  };
  const service = new SavedRowService(repo, projectsRepo());

  it("saves with an optional project the user owns", async () => {
    await expect(service.save("alice", { name: " ", data: {} })).rejects.toBeInstanceOf(ValidationError);
    await expect(service.save("alice", { name: "x", data: {}, projectId: 2 })).rejects.toBeInstanceOf(NotFoundError);
    const r = await service.save("alice", { name: " row ", data: { a: 1 }, projectId: 1 });
    expect(repo.create).toHaveBeenCalledWith({ userId: "alice", projectId: 1, name: "row", data: { a: 1 } });
    expect(r.id).toBe(2);
  });

  it("deletes only the owner's row", async () => {
    await expect(service.delete("bob", 1)).rejects.toBeInstanceOf(NotFoundError);
    await service.delete("alice", 1);
    expect(repo.delete).toHaveBeenCalledWith(1);
  });
});

describe("ProjectService", () => {
  const providers = { findById: async (id: number) => (id === 5 ? { id: 5, userId: "alice" } as any : id === 6 ? { id: 6, userId: "bob" } as any : null) };
  const make = () => new ProjectService({ projects: projectsRepo(), providers });

  it("creates with a trimmed name and null description", async () => {
    const p = await make().create("alice", { name: " New ", description: " " });
    expect(p).toMatchObject({ name: "New", description: null, userId: "alice" });
    const e = await make().create("alice", { name: "" }).catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors.name).toEqual(["Project name is required"]);
  });

  it("updates with provider ownership checks and 'none' as null", async () => {
    const s = make();
    await expect(s.update("alice", 2, { name: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(s.update("alice", 1, { name: "x", providerId: "6" })).rejects.toBeInstanceOf(NotFoundError);
    const p = await s.update("alice", 1, { name: "Renamed", description: "", providerId: "none" });
    expect(p).toMatchObject({ name: "Renamed", description: null, providerId: null });
  });

  it("keeps what an update leaves out, and clears only on an explicit empty value", async () => {
    const s = make();
    await s.update("alice", 1, { name: "Linked", description: "About", providerId: "5" });

    const renamed = await s.update("alice", 1, { name: "Only the name" });
    expect(renamed).toMatchObject({ name: "Only the name", description: "About", providerId: 5 });

    const cleared = await s.update("alice", 1, { description: "", providerId: "" });
    expect(cleared).toMatchObject({ description: null, providerId: null });

    const e = await s.update("alice", 1, { name: "" }).catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
  });

  it("deletes only the user's project", async () => {
    const s = make();
    await expect(s.delete("alice", 2)).rejects.toBeInstanceOf(NotFoundError);
    await s.delete("alice", 1);
    await expect(s.require("alice", 1, "read")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("SettingsService (API keys)", () => {
  const keys: ApiKey[] = [{ id: 1, projectId: 1, name: "k", prefix: "snl_aaaaaaaa", permissions: ["send"], createdAt: new Date() }, { id: 2, projectId: 2, name: "k", prefix: "snl_bbbbbbbb", permissions: ["send"], createdAt: new Date() }];
  const repo = {
    findByHash: async () => null,
    findLegacyByKey: async () => null,
    findByProject: async (pid: number) => keys.filter((k) => k.projectId === pid),
    findById: async (id: number) => keys.find((k) => k.id === id) ?? null,
    create: vi.fn(async (d: any) => ({ id: 3, ...d, createdAt: new Date() })),
    updateLastUsed: async () => {},
    delete: vi.fn(async () => {}),
  };
  const service = new SettingsService(repo, projectsRepo());

  it("scopes everything to the user's project", async () => {
    expect((await service.listApiKeys("alice", 1)).length).toBe(1);
    await expect(service.listApiKeys("alice", 2)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.createApiKey("alice", 1, "  ")).rejects.toBeInstanceOf(ValidationError);
    await expect(service.createApiKey("alice", 1, "x".repeat(256))).rejects.toBeInstanceOf(ValidationError);
    const k = await service.createApiKey("alice", 1, " prod ");
    expect(k.name).toBe("prod");
    expect(k.key).toMatch(/^snl_[a-z2-7]{32}$/);
    expect(k.prefix).toBe(k.key.slice(0, 12));
    // The repository never sees the key, only its hash and prefix.
    const stored = repo.create.mock.calls[0][0];
    expect(stored.key).toBeUndefined();
    expect(stored.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.prefix).toBe(k.prefix);
    await expect(service.deleteApiKey("alice", 2)).rejects.toBeInstanceOf(NotFoundError);
    expect(await service.deleteApiKey("alice", 1)).toEqual({ projectId: 1 });
  });

  it("gives a new key send only, unless it asks for more", async () => {
    repo.create.mockClear();
    expect((await service.createApiKey("alice", 1, "app")).permissions).toEqual(["send"]);
    expect(repo.create.mock.calls[0][0].permissions).toEqual(["send"]);

    expect((await service.createApiKey("alice", 1, "agent", ["manage"])).permissions).toEqual(["manage"]);
    // Deduplicated, in a fixed order.
    expect((await service.createApiKey("alice", 1, "both", ["manage", "send", "manage"])).permissions).toEqual([
      "send",
      "manage",
    ]);
  });

  it("refuses an empty or unknown permission list", async () => {
    repo.create.mockClear();
    await expect(service.createApiKey("alice", 1, "k", [])).rejects.toBeInstanceOf(ValidationError);
    await expect(service.createApiKey("alice", 1, "k", ["admin"])).rejects.toBeInstanceOf(ValidationError);
    await expect(service.createApiKey("alice", 1, "k", "send")).rejects.toBeInstanceOf(ValidationError);
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe("TemplateService through API v1", () => {
  const agent = principalFromApiKey({ id: 3, projectId: 1, permissions: ["manage"] }, "mcp/1.0.0");
  const curl = principalFromApiKey({ id: 4, projectId: 1, permissions: ["manage"] }, null);
  const validDesign = { version: 1, rows: [], settings: {} };
  const service = () => {
    const fakes = templateFakes();
    // The guard over the same projects, with alice's address for test sends.
    const guard = new AccessGuard(fakes.repos.projects, ownerAccessPolicy, {
      findById: async (id: string) => (id === "alice" ? ({ id, email: "alice@x.io" } as never) : null),
    });
    const s = new TemplateService(fakes.repos, () => fakes.mailer, { appUrl: "https://app.test", defaultFromEmail: "hello@app.test" }, guard);
    return { ...fakes, service: s };
  };

  it("lists a page of the key's project, newest first, with a cursor", async () => {
    const { service: s } = service();
    const first = await s.listPage(agent, 1, { limit: 1, beforeId: null });
    expect(first.items.map((t) => t.id)).toEqual([11]);
    expect(first.nextCursor).toBeTruthy();
    const second = await s.listPage(agent, 1, { limit: 1, beforeId: 11 });
    expect(second).toEqual({ items: [expect.objectContaining({ id: 10 })], nextCursor: null });
    await expect(s.listPage(agent, 2, { limit: 10, beforeId: null })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("creates from a design: server-rendered HTML, the first version marked mcp", async () => {
    const { service: s, repos } = service();
    const created = await s.createFromApi(agent, 1, {
      name: "Reset password",
      subject: "Reset your password",
      preheader: "",
      design: validDesign,
    });

    const stored = repos.templates.create.mock.calls[0][0];
    expect(stored).toMatchObject({ projectId: 1, name: "Reset password", subject: "Reset your password", preheader: null, locale: "en" });
    expect(stored.html).toContain("<html");
    expect(stored.designJson).toMatchObject({ rows: [] });
    expect(created?.id).toBe(99);
    expect(repos.templateVersions.rows).toEqual([
      expect.objectContaining({ templateId: 99, version: 1, source: "mcp", subject: "Reset your password", author: null }),
    ]);
  });

  it("refuses a new template once the project holds the cap, before anything is stored", async () => {
    const { service: s, repos } = service();
    repos.templates.countByProject.mockResolvedValue(500);
    const error = await s.createFromApi(agent, 1, { name: "A", subject: "S", design: validDesign }).catch((e) => e);
    expect(error).toBeInstanceOf(LimitReachedError);
    expect(error).toMatchObject({ details: { resource: "templates", limit: 500 } });
    expect(repos.templates.create).not.toHaveBeenCalled();
    repos.templates.countByProject.mockResolvedValue(499);
    expect(await s.createFromApi(agent, 1, { name: "A", subject: "S", design: validDesign })).toMatchObject({ id: 99 });
  });

  it("checks without storing on dryRun, and names the field that is wrong", async () => {
    const { service: s, repos } = service();
    expect(await s.createFromApi(agent, 1, { name: "A", subject: "S", design: validDesign }, { dryRun: true })).toBeNull();
    expect(repos.templates.create).not.toHaveBeenCalled();

    const bad = await s
      .createFromApi(agent, 1, { name: "A", subject: "S", design: { rows: [{ id: 1 }] } }, { dryRun: true })
      .catch((e) => e);
    expect(bad).toBeInstanceOf(ValidationError);
    expect(bad.details.issues[0].path).toMatch(/^design\.rows\[0\]/);

    const typo = await s.createFromApi(agent, 1, { name: "A", subjet: "S", design: validDesign }).catch((e) => e);
    expect(typo.details.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "subjet", code: "unrecognized_keys" })]),
    );
  });

  it("refuses to create in another project, before looking at the body", async () => {
    const { service: s } = service();
    await expect(s.createFromApi(agent, 2, {})).rejects.toBeInstanceOf(NotFoundError);
  });

  it("an update without a design keeps an HTML template's code; one with a design rebuilds it as designed", async () => {
    const { service: s, repos, templates } = service();
    const code = "<p>Hi {{FNAME}}</p>";
    templates.set(13, tpl(13, 1, { html: code, designJson: null }));

    await s.updateFromApi(curl, 13, { subject: "New subject" });
    expect(repos.templates.update.mock.calls[0][0]).toMatchObject({ id: 13, subject: "New subject", designJson: null, html: code });
    expect(repos.templateVersions.rows.at(-1)).toMatchObject({ html: code, format: "html", subject: "New subject" });

    templates.set(13, tpl(13, 1, { html: code, designJson: null, subject: "New subject" }));
    await s.updateFromApi(curl, 13, { design: validDesign });
    const rebuilt = repos.templates.update.mock.calls[1][0];
    expect(rebuilt.designJson).toEqual(validDesign);
    expect(rebuilt.html).toContain("<html");
    expect(repos.templateVersions.rows.at(-1)).toMatchObject({ html: null, format: "design" });
  });

  it("changes an HTML template's code with html, and refuses html for a designed template", async () => {
    const { service: s, repos, templates } = service();
    templates.set(13, tpl(13, 1, { html: "<p>Old</p>", designJson: null }));

    await s.updateFromApi(agent, 13, { html: "<p>Hi {{FNAME}}</p>" });
    expect(repos.templates.update.mock.calls[0][0]).toMatchObject({ id: 13, designJson: null, html: "<p>Hi {{FNAME}}</p>" });
    expect(repos.templateVersions.rows.at(-1)).toMatchObject({ html: "<p>Hi {{FNAME}}</p>", source: "mcp" });

    const designed = await s.updateFromApi(agent, 10, { html: "<p/>" }).catch((e) => e);
    expect(designed).toBeInstanceOf(ValidationError);
    expect(designed.details.issues).toEqual([expect.objectContaining({ path: "html", message: expect.stringMatching(/change it with design/) })]);
    const both = await s.updateFromApi(agent, 13, { html: "<p/>", design: validDesign }).catch((e) => e);
    expect(both.details.issues[0].path).toBe("html");
    const blank = await s.updateFromApi(agent, 13, { html: "  " }).catch((e) => e);
    expect(blank.details.issues[0].message).toMatch(/no HTML/);
    expect(repos.templates.update).toHaveBeenCalledTimes(1);
  });

  it("previews an HTML template as its code with the data filled in", async () => {
    const { service: s, templates } = service();
    templates.set(13, tpl(13, 1, { html: '<p>Hi {{FNAME}}</p><a href="{{link}}">Go</a>', designJson: null, subject: "For {{FNAME}}" }));
    const preview = await s.previewFromApi(agent, 1, { templateId: 13, data: { FNAME: "Ada", link: "javascript:alert(1)" } });
    expect(preview.subject).toBe("For Ada");
    expect(preview.html).toContain("<p>Hi Ada</p>");
    expect(preview.html).not.toContain("javascript:");
    expect(preview.text).toContain("Hi Ada");
  });

  it("updates only what is sent, keeps a version and renders the HTML again", async () => {
    const { service: s, repos } = service();
    await s.updateFromApi(curl, 10, { subject: "New subject" });

    const update = repos.templates.update.mock.calls[0][0];
    expect(update).toMatchObject({ id: 10, subject: "New subject", name: undefined, preheader: null });
    expect(update.html).toContain("<html");
    expect(repos.templateVersions.rows).toEqual([expect.objectContaining({ subject: "New subject", source: "api" })]);

    await expect(s.updateFromApi(curl, 10, {})).rejects.toBeInstanceOf(ValidationError);
    await expect(s.updateFromApi(curl, 20, { subject: "x" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await s.updateFromApi(curl, 10, { subject: "Dry" }, { dryRun: true })).toBeNull();
    expect(repos.templates.update).toHaveBeenCalledTimes(1);
  });

  it("previews a saved template or an unsaved design with variables filled in", async () => {
    const { service: s } = service();
    const saved = await s.previewFromApi(agent, 1, { templateId: 10, subject: "Hi {{name}}", data: { name: "Ada" } });
    expect(saved.subject).toBe("Hi Ada");
    expect(saved.html).toContain("<html");
    expect(typeof saved.text).toBe("string");

    const unsaved = await s.previewFromApi(agent, 1, { design: validDesign });
    expect(unsaved.html).toContain("<html");

    await expect(s.previewFromApi(agent, 1, { templateId: 10, design: validDesign })).rejects.toBeInstanceOf(ValidationError);
    await expect(s.previewFromApi(agent, 1, {})).rejects.toBeInstanceOf(ValidationError);
    await expect(s.previewFromApi(agent, 1, { templateId: 20 })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("sends a test of the saved template to a member, with variables in the subject", async () => {
    const { service: s, mailer } = service();
    s["repos"].templates.findById = async (id: number) => (id === 10 ? tpl(10, 1, { subject: "Hi {{name}}" }) : null);

    expect(await s.sendTestFromApi(agent, 10, { to: "alice@x.io", data: { name: "Ada" } })).toEqual({
      to: "alice@x.io",
      messageId: "m-1",
    });
    expect((mailer.send.mock.calls[0] as any)[0].subject).toBe("[TEST] Hi Ada");
    await expect(s.sendTestFromApi(agent, 10, { to: "eve@x.io" })).rejects.toBeInstanceOf(RecipientNotAllowedError);
    await expect(s.sendTestFromApi(agent, 10, { to: "not an address" })).rejects.toBeInstanceOf(ValidationError);
  });
});
