import { describe, expect, it, vi } from "vitest";
import { AccessGuard, ownerAccessPolicy } from "../access";
import { NotFoundError, ProviderError, ValidationError } from "../errors";
import {
  convertMandrillText,
  fetchMandrillRejects,
  fetchMandrillTemplates,
  mandrillContentOf,
  MANDRILL_REJECTS_PAGE,
  REVIEW,
  suppressionReasonOf,
  type FetchLike,
  type MandrillTemplate,
} from "../import/mandrill";
import { MAX_IMPORT_TEMPLATES, TemplateImportService } from "../services/templateImportService";
import type { EmailTemplate } from "../emailTemplate";
import type { Campaign, Project } from "../domain";
import { FormValidationError } from "../errors";

const KEY = "md-AbCdEfGhIjKlMnOpQrStUv";

const mt = (over: Partial<MandrillTemplate>): MandrillTemplate => ({
  slug: "s",
  name: "Template",
  code: null,
  subject: null,
  from_email: null,
  from_name: null,
  publish_code: null,
  publish_subject: null,
  publish_from_email: null,
  publish_from_name: null,
  published_at: null,
  updated_at: "2026-01-01 10:00:00",
  ...over,
});

const answer = (status: number, body: unknown): FetchLike => vi.fn(async () => ({ ok: status < 400, status, json: async () => body }));

describe("convertMandrillText", () => {
  it("turns Mailchimp merge tags into Senlo's, keeping the names", () => {
    const { text, review } = convertMandrillText("Hi *|FNAME|*, reset: <a href=\"*|RESET_URL|*\">go</a> *| ORDER_ID |*");
    expect(text).toBe('Hi {{FNAME}}, reset: <a href="{{RESET_URL}}">go</a> {{ORDER_ID}}');
    expect(review).toEqual([]);
  });

  it("makes *|UNSUB|* the unsubscribe link and drops the preview-text tag", () => {
    expect(convertMandrillText('<a href="*|UNSUB|*">x</a><span>*|MC_PREVIEW_TEXT|*</span>').text).toBe(
      '<a href="{{unsubscribe_url}}">x</a><span></span>',
    );
    expect(convertMandrillText("*|UNSUB:https://x.io/u|*").text).toBe("{{unsubscribe_url}}");
  });

  it("keeps Handlebars variables as they are", () => {
    expect(convertMandrillText("Hi {{fname}} {{order.total}}")).toEqual({ text: "Hi {{fname}} {{order.total}}", review: [] });
  });

  it("strips Mailchimp's editor attributes", () => {
    expect(convertMandrillText('<div mc:edit="body" class="x">A</div><td mc:hideable>B</td>').text).toBe(
      '<div class="x">A</div><td>B</td>',
    );
  });

  it("keeps what cannot run and says so", () => {
    const conditions = convertMandrillText("*|IF:VIP|*Gold*|ELSE:|*Silver*|END:IF|*");
    expect(conditions.text).toBe("*|IF:VIP|*Gold*|ELSE:|*Silver*|END:IF|*");
    expect(conditions.review).toEqual([REVIEW.mailchimpConditions]);

    expect(convertMandrillText("{{#if vip}}Gold{{else}}Silver{{/if}}").review).toEqual([REVIEW.handlebarsBlocks]);
    expect(convertMandrillText("{{upper name}} {{{rawHtml}}}").review).toEqual([REVIEW.handlebarsHelpers]);
    const own = convertMandrillText("© *|CURRENT_YEAR|* *|LIST:COMPANY|* *|DATE:Y|*");
    expect(own.text).toContain("{{CURRENT_YEAR}}");
    expect(own.review).toEqual([REVIEW.mailchimpOwnTags(["*|DATE:Y|*", "*|LIST:COMPANY|*"])]);
  });

  it("inserts *|HTML:NAME|* as a plain value, and says so", () => {
    expect(convertMandrillText("*|HTML:BODY|*")).toEqual({ text: "{{BODY}}", review: [REVIEW.rawHtmlTags] });
  });
});

describe("mandrillContentOf", () => {
  it("takes the published version, which is what Mandrill sends", () => {
    const c = mandrillContentOf(
      mt({ code: "<p>draft</p>", subject: "Draft", publish_code: "<p>live</p>", publish_subject: "Live", publish_from_email: "a@x.io", published_at: "2026-01-02" }),
    );
    expect(c).toMatchObject({ html: "<p>live</p>", subject: "Live", fromEmail: "a@x.io", published: true });
  });

  it("takes the draft when the template was never published", () => {
    expect(mandrillContentOf(mt({ code: "<p>draft</p>", subject: "Draft" }))).toMatchObject({ html: "<p>draft</p>", subject: "Draft", published: false });
  });
});

describe("fetchMandrillTemplates", () => {
  it("posts the key to templates/list and returns the templates", async () => {
    const fetchFn = answer(200, [mt({ slug: "a" }), { nope: true }]);
    expect((await fetchMandrillTemplates(`  ${KEY} `, fetchFn)).map((t) => t.slug)).toEqual(["a"]);
    const [url, init] = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://mandrillapp.com/api/1.0/templates/list");
    expect(JSON.parse(init.body)).toEqual({ key: KEY });
  });

  it("refuses a malformed key before calling Mandrill", async () => {
    const fetchFn = answer(200, []);
    await expect(fetchMandrillTemplates("short", fetchFn)).rejects.toBeInstanceOf(ValidationError);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("explains Mandrill's refusals, and never repeats the key", async () => {
    const invalid = await fetchMandrillTemplates(KEY, answer(500, { status: "error", name: "Invalid_Key", message: `Invalid API key ${KEY}` })).catch((e) => e);
    expect(invalid).toBeInstanceOf(ValidationError);
    expect(invalid.message).toBe("Mandrill did not accept this API key.");

    const other = await fetchMandrillTemplates(KEY, answer(500, { status: "error", name: "GeneralError", message: KEY })).catch((e) => e);
    expect(other).toBeInstanceOf(ProviderError);
    expect(JSON.stringify(other)).not.toContain(KEY);

    const down = await fetchMandrillTemplates(KEY, vi.fn(async () => Promise.reject(new Error(`ECONNRESET ${KEY}`)))).catch((e) => e);
    expect(down).toBeInstanceOf(ProviderError);
    expect(down.message).not.toContain(KEY);
  });
});

describe("TemplateImportService", () => {
  const project = { id: 1, userId: "alice", name: "Shop", providerId: 5 } as Project;
  const account = [
    mt({ slug: "reset", name: "Password reset", publish_code: "<p>Hi *|FNAME|*</p><a href=\"*|RESET_URL|*\">Reset</a>", publish_subject: "Reset for *|FNAME|*", published_at: "2026-01-02", publish_from_email: "hi@shop.io", publish_from_name: "Shop" }),
    mt({ slug: "vip", name: "VIP", code: "*|IF:VIP|*Gold*|END:IF|*", subject: "" }),
    mt({ slug: "empty", name: "Empty", code: "" }),
  ];

  const rejectList = [
    { email: "dead@x.io", reason: "hard-bounce", expired: false },
    { email: "angry@x.io", reason: "spam", expired: false },
    { email: "left@x.io", reason: "unsub", expired: false },
    { email: "full@x.io", reason: "soft-bounce", expired: false },
    { email: "manual@x.io", reason: "custom", expired: false },
    { email: "known@x.io", reason: "hard-bounce", expired: false },
    { email: "dead@x.io", reason: "hard-bounce", expired: false },
  ];
  /** Mandrill by path: templates/list answers the account, rejects/list the rejects. */
  const mandrill = (rejects: unknown = rejectList): FetchLike =>
    vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (url.endsWith("rejects/list") ? rejects : account) }));

  function setup(fetchFn: FetchLike = mandrill()) {
    let nextId = 50;
    let nextTrigger = 400;
    const create = vi.fn(async (d: any) => ({ id: nextId++, locale: "en", preheader: null, ...d }) as EmailTemplate);
    const createTriggered = vi.fn(async (_c: unknown, _i: any) => ({ id: nextTrigger++ }) as Campaign);
    const audit = vi.fn(async () => {});
    const suppressions = {
      findByProjectAndEmail: vi.fn(async (_p: number, email: string) => (email === "known@x.io" ? ({ email, reason: "UNSUBSCRIBE" } as never) : null)),
      create: vi.fn(async (d: any) => d),
    };
    const projects = { findById: async (id: number) => (id === 1 ? project : null) };
    const guard = new AccessGuard(projects as never, ownerAccessPolicy);
    const service = new TemplateImportService({ templates: { create }, suppressions }, guard, { audit } as never, { createTriggered }, fetchFn);
    return { service, create, createTriggered, audit, suppressions, fetchFn };
  }

  it("lists the account's templates by name, with what each needs", async () => {
    const { service } = setup();
    const list = await service.listMandrill("alice", 1, KEY);
    expect(list.map((t) => [t.slug, t.published, t.review.length > 0, t.blocked])).toEqual([
      ["empty", false, false, "Has no HTML in Mandrill."],
      ["reset", true, false, null],
      ["vip", false, true, null],
    ]);
  });

  it("creates an HTML template per slug, converted, with its variables and Mandrill's sender", async () => {
    const { service, create, audit } = setup();
    const report = await service.importMandrill("alice", 1, KEY, ["reset", "vip"]);

    expect(create).toHaveBeenCalledWith({
      projectId: 1,
      name: "Password reset",
      subject: "Reset for {{FNAME}}",
      html: '<p>Hi {{FNAME}}</p><a href="{{RESET_URL}}">Reset</a>',
      designJson: null,
    });
    expect(report.imported[0]).toEqual({
      slug: "reset",
      name: "Password reset",
      templateId: 50,
      variables: ["FNAME", "RESET_URL"],
      fromEmail: "hi@shop.io",
      fromName: "Shop",
      triggerId: 400,
      triggerError: null,
      review: [],
    });
    // No subject: the name stands in, and the report says so.
    expect(create.mock.calls[1][0]).toMatchObject({ subject: "VIP", designJson: null });
    expect(report.imported[1].review).toEqual([REVIEW.mailchimpConditions, REVIEW.noSubject]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "template.imported", details: expect.objectContaining({ source: "mandrill", count: 2 }) }));
    expect(JSON.stringify(audit.mock.calls)).not.toContain(KEY);
  });

  it("skips what is gone or cannot be imported, and creates nothing for it", async () => {
    const { service, create, audit } = setup();
    const report = await service.importMandrill("alice", 1, KEY, ["empty", "deleted"]);
    expect(report).toEqual({
      imported: [],
      skipped: [
        { slug: "empty", reason: "Has no HTML in Mandrill." },
        { slug: "deleted", reason: "No longer in the Mandrill account." },
      ],
      rejects: null,
    });
    expect(create).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("checks the workspace before calling Mandrill, and the picked slugs", async () => {
    const { service, fetchFn, create } = setup();
    await expect(service.listMandrill("bob", 1, KEY)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.importMandrill("alice", 2, KEY, ["reset"])).rejects.toBeInstanceOf(NotFoundError);
    expect(fetchFn).not.toHaveBeenCalled();

    await expect(service.importMandrill("alice", 1, KEY, [])).rejects.toThrow(/Pick the templates/);
    await expect(service.importMandrill("alice", 1, KEY, "reset")).rejects.toThrow(/Pick the templates/);
    const many = Array.from({ length: MAX_IMPORT_TEMPLATES + 1 }, (_, i) => `t${i}`);
    await expect(service.importMandrill("alice", 1, KEY, many)).rejects.toThrow(/at most/);
    expect(create).not.toHaveBeenCalled();
  });

  it("imports a slug once when it is picked twice", async () => {
    const { service, create } = setup();
    await service.importMandrill("alice", 1, KEY, ["reset", "reset"]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("makes a trigger per template, as the trigger form would: the sender from Mandrill, a sample per variable", async () => {
    const { service, createTriggered } = setup();
    const report = await service.importMandrill("alice", 1, KEY, ["reset", "vip"]);
    expect(createTriggered).toHaveBeenNthCalledWith(1, "alice", {
      name: "Password reset",
      description: "Imported from Mandrill (slug: reset)",
      projectId: 1,
      templateId: 50,
      fromName: "Shop",
      fromEmail: "hi@shop.io",
      variablesSchema: JSON.stringify({ FNAME: "FNAME", RESET_URL: "RESET_URL" }),
    });
    // No sender, no variables: blank fields, which the form reads as none.
    expect(createTriggered.mock.calls[1][1]).toMatchObject({ templateId: 51, fromName: "", fromEmail: "", variablesSchema: "" });
    expect(report.imported.map((t) => [t.slug, t.triggerId])).toEqual([["reset", 400], ["vip", 401]]);
  });

  it("leaves out a sender address the form would refuse", async () => {
    const { service, createTriggered } = setup(answer(200, [mt({ slug: "x", code: "<p/>", from_email: "not an address" })]));
    await service.importMandrill("alice", 1, KEY, ["x"]);
    expect(createTriggered.mock.calls[0][1]).toMatchObject({ fromEmail: "" });
  });

  it("makes no triggers when asked not to", async () => {
    const { service, createTriggered } = setup();
    const report = await service.importMandrill("alice", 1, KEY, ["reset"], { createTriggers: false });
    expect(createTriggered).not.toHaveBeenCalled();
    expect(report.imported[0]).toMatchObject({ templateId: 50, triggerId: null, triggerError: null });
  });

  it("keeps the template when its trigger fails, and says why in words", async () => {
    const { service, create, createTriggered } = setup();
    createTriggered.mockRejectedValueOnce(FormValidationError.field("fromEmail", "Invalid email"));
    const report = await service.importMandrill("alice", 1, KEY, ["reset", "vip"]);
    expect(create).toHaveBeenCalledTimes(2);
    expect(report.imported[0]).toMatchObject({ triggerId: null, triggerError: "The trigger could not be created: fromEmail: Invalid email" });
    expect(report.imported[1]).toMatchObject({ triggerId: 400, triggerError: null });
  });

  it("carries hard bounces, complaints and unsubscribes into the suppression list when asked", async () => {
    const { service, suppressions, audit } = setup();
    const report = await service.importMandrill("alice", 1, KEY, ["reset"], { importRejects: true });
    expect(suppressions.create.mock.calls.map(([d]) => d)).toEqual([
      { projectId: 1, email: "dead@x.io", reason: "BOUNCE" },
      { projectId: 1, email: "angry@x.io", reason: "SPAM" },
      { projectId: 1, email: "left@x.io", reason: "UNSUBSCRIBE" },
    ]);
    // known@x.io keeps its own reason; soft bounce, custom and the duplicate are not carried over.
    expect(report.rejects).toEqual({ added: 3, alreadySuppressed: 1, skipped: 3, truncated: false });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ suppressed: 3 }) }));
  });

  it("reads no rejects unless asked", async () => {
    const { service, fetchFn, suppressions } = setup();
    const report = await service.importMandrill("alice", 1, KEY, ["reset"]);
    expect(report.rejects).toBeNull();
    expect((fetchFn as ReturnType<typeof vi.fn>).mock.calls.map(([url]) => url)).toEqual(["https://mandrillapp.com/api/1.0/templates/list"]);
    expect(suppressions.create).not.toHaveBeenCalled();
  });

  it("says when Mandrill answered a full page of rejects", async () => {
    const page = Array.from({ length: MANDRILL_REJECTS_PAGE }, (_, i) => ({ email: `u${i}@x.io`, reason: "hard-bounce", expired: false }));
    const { service } = setup(mandrill(page));
    const report = await service.importMandrill("alice", 1, KEY, ["reset"], { importRejects: true });
    expect(report.rejects).toMatchObject({ added: MANDRILL_REJECTS_PAGE, truncated: true });
  });
});

describe("Mandrill rejects", () => {
  it("asks for the list without expired entries", async () => {
    const fetchFn = answer(200, [{ email: "a@x.io", reason: "spam", expired: false }, { nope: 1 }]);
    expect(await fetchMandrillRejects(KEY, fetchFn)).toEqual([{ email: "a@x.io", reason: "spam", expired: false }]);
    const [url, init] = (fetchFn as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://mandrillapp.com/api/1.0/rejects/list");
    expect(JSON.parse(init.body)).toEqual({ include_expired: false, key: KEY });
  });

  it("maps reasons, and leaves out what is temporary, manual or expired", () => {
    const r = (reason: string, expired = false) => suppressionReasonOf({ email: "a@x.io", reason, expired });
    expect([r("hard-bounce"), r("spam"), r("unsub"), r("soft-bounce"), r("custom"), r("hard-bounce", true)]).toEqual([
      "BOUNCE",
      "SPAM",
      "UNSUBSCRIBE",
      null,
      null,
      null,
    ]);
  });
});
