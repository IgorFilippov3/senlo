// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import { requireBelowCap } from "../project-caps";
import { AccessGuard, type AccessAction } from "../access";
import { ServiceHooks } from "../hooks";
import { fixedBaseUrl, resolveProjectBaseUrl, type ResolveBaseUrl } from "../base-url";
import type { MailSettings } from "../config";
import { EMPTY_EMAIL_DESIGN, EMPTY_EMAIL_HTML } from "../constants";
import type { Campaign, EmailProvider, EmailProviderType, Project } from "../domain";
import type { EmailDesignDocument } from "../emailDesign";
import { MAX_HTML_TEMPLATE_LENGTH, isHtmlTemplate, type TemplatePreview } from "../emailTemplate";
import type {
  EmailTemplate,
  EmailTemplateVersion,
  EmailTemplateVersionSummary,
  TemplateVersionSource,
} from "../emailTemplate";
import { sameJson } from "../canonical-json";
import { FormValidationError, NotFoundError, ProviderError, RecipientNotAllowedError, ValidationError } from "../errors";
import type { SendMailOptions, SendMailResult, SenderPolicy, TestSandbox } from "../ports";
import { resolveSender } from "../sender-domains";
import { auditActor, isApiCaller, type Caller } from "../caller";
import { replaceMergeTags, type MergeTag } from "../merge-tags";
import { parseApiInput } from "../api-issues";
import { pageOf, type Page, type PageRequest } from "../api-v1/pagination";
import {
  ApiCreateTemplateSchema,
  ApiPreviewTemplateSchema,
  ApiTestSendSchema,
  ApiUpdateTemplateSchema,
  type ApiTemplatePreview,
} from "../api-v1/schemas";
import type {
  ICampaignRepository,
  IEmailProviderRepository,
  IEmailTemplateRepository,
  IMailer,
  IProjectRepository,
  ITemplateVersionRepository,
} from "../ports";
import { htmlToPlainText } from "../renderer/htmlToText";
import { renderEmailDesign } from "../renderer/renderEmailDesign";
import { sanitizeUrlsInHtml } from "../renderer/escape";
import { migrateEmailDesign } from "../migrations";
import { parseInput } from "../validation";

export const CreateTemplateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(255),
  subject: z.string().trim().min(1, "Subject is required").max(255),
  locale: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || "en"),
});

export type CreateTemplateInput = z.input<typeof CreateTemplateSchema>;

export { MAX_HTML_TEMPLATE_LENGTH, isHtmlTemplate } from "../emailTemplate";

/** What the HTML editor saves: the code and the template's info. */
export const SaveHtmlTemplateSchema = z.object({
  html: z
    .string()
    .refine((v) => v.trim().length > 0, "The template has no HTML")
    .refine((v) => v.length <= MAX_HTML_TEMPLATE_LENGTH, "The HTML is too large (at most 1 MB)"),
  name: z.string().trim().min(1, "Name is required").max(255),
  subject: z.string().trim().min(1, "Subject is required").max(255),
  preheader: z.string().trim().max(255).nullable().optional(),
  locale: z
    .string()
    .trim()
    .optional()
    .transform((v) => v || "en"),
});

export type SaveHtmlTemplateInput = z.input<typeof SaveHtmlTemplateSchema>;


/** What the editor hands back on save. */
export interface EditorSaveInput {
  design: EmailDesignDocument;
  html: string;
  metadata?: {
    name: string;
    subject: string;
    locale?: string;
    preheader?: string | null;
  };
}

export interface TestSendInput {
  /**
   * Values for the template's variables, as a trigger send would pass them.
   * When given, the subject's variables are filled in too.
   */
  data?: Record<string, unknown>;
  to: string;
  from?: string;
  /** The document to render. Ignored when `html` is given. */
  design?: EmailDesignDocument;
  /** An HTML template's code, sent with its merge tags filled in instead of a rendered design. */
  html?: string;
  subject?: string;
}

/** Everything the editor page needs, loaded with one access check. */
export interface EditorData {
  template: EmailTemplate;
  project: Project;
  /** The trigger the template belongs to, for its variables; null for a plain template. */
  campaign: Campaign | null;
  design: EmailDesignDocument;
  /** An HTML template's code; `null` for a designed template. The editor page opens the HTML editor when set. */
  html: string | null;
  mergeTags: MergeTag[];
  /** The project's public address, for the editor's preview, export and relative images. */
  baseUrl: string;
  /** No provider, and tests go through the host's sandbox (managed). */
  testSandbox: boolean;
}

/**
 * One plain address: no display name, no list, and nothing that could end a
 * header line. The test-send addresses come straight from the client.
 */
const SINGLE_ADDRESS = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;


export interface TemplateServiceRepositories {
  templates: IEmailTemplateRepository;
  projects: IProjectRepository;
  campaigns: Pick<ICampaignRepository, "findById" | "findByTemplateId">;
  providers: Pick<IEmailProviderRepository, "findById">;
  templateVersions: ITemplateVersionRepository;
}

/** At most this many versions in a template's history list. */
export const TEMPLATE_VERSION_LIST_LIMIT = 100;

/** Where a caller's save comes from: the editor, or API v1 (`mcp` when the client says so). */
export function versionSource(caller: Caller): Exclude<TemplateVersionSource, "baseline"> {
  if (!isApiCaller(caller)) return "editor";
  return caller.client?.toLowerCase().startsWith("mcp") ? "mcp" : "api";
}

/** The part of a template a version keeps: what the recipient gets. */
interface TemplateContent {
  design: EmailDesignDocument;
  /** An HTML template's code (its design is then the empty one); null for a designed template. */
  html: string | null;
  subject: string;
  preheader: string | null;
}

/**
 * The design with its conditions and loops taken off. Without a recipient's
 * data a condition hides its part and a loop renders nothing, so an email
 * made of variants would look empty.
 */
function withoutConditions(design: EmailDesignDocument): { design: EmailDesignDocument; hasConditions: boolean } {
  let hasConditions = false;
  const strip = <T extends object>(item: T): T => {
    const { condition, loop, ...rest } = item as T & { condition?: unknown; loop?: unknown };
    if (condition || loop) hasConditions = true;
    return rest as T;
  };
  const rows = design.rows.map((row) => ({
    ...strip(row),
    columns: row.columns.map((column) => ({ ...column, blocks: column.blocks.map(strip) })),
  }));
  return { design: { ...design, rows }, hasConditions };
}

function contentOf(template: Pick<EmailTemplate, "designJson" | "html" | "subject" | "preheader">): TemplateContent {
  return {
    design: template.designJson ?? EMPTY_EMAIL_DESIGN,
    html: template.designJson ? null : template.html,
    subject: template.subject,
    preheader: template.preheader || null,
  };
}

/** The merge data of a preview: a sample recipient, with the caller's variables on top. */
function previewData(variables: Record<string, unknown> | undefined, project: Project) {
  return {
    contact: { email: "recipient@example.com", name: "Test Recipient", first_name: "Test", last_name: "Recipient", ...variables },
    custom: variables,
    project: { name: project.name },
  };
}

/** A test's subject: variables filled in only when the caller gave values. */
function testSubject(subject: string, input: TestSendInput, project: Project): string {
  if (!input.data) return subject;
  return replaceMergeTags(
    subject,
    { contact: { email: input.to, ...input.data }, custom: input.data, project: { name: project.name } },
    undefined,
    { escape: false },
  );
}

function sameContent(a: TemplateContent, b: TemplateContent): boolean {
  return (
    a.subject === b.subject &&
    (a.preheader || null) === (b.preheader || null) &&
    (a.html ?? null) === (b.html ?? null) &&
    sameJson(a.design, b.design)
  );
}

/** A trigger's variables as merge tags for the editor's picker. */
export function mergeTagsFromVariables(
  variablesSchema: Record<string, unknown> | null | undefined,
): MergeTag[] {
  if (!variablesSchema) return [];
  return Object.keys(variablesSchema).map((key) => ({
    label: key
      .split("_")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" "),
    value: `{{${key}}}`,
    category: "custom",
  }));
}

/**
 * Email templates: the list, create and delete inside a project, what the
 * editor loads and saves, and test sends.
 */
export class TemplateService {
  private readonly access: AccessGuard;

  constructor(
    private readonly repos: TemplateServiceRepositories,
    /** The adapter that sends through a provider (`MailerFactory.create`). */
    private readonly mailerFor: (provider: EmailProvider) => IMailer,
    private readonly settings: Pick<MailSettings, "appUrl" | "defaultFromEmail">,
    access?: AccessGuard,
    private readonly hooks: ServiceHooks = ServiceHooks.none,
    /** Where a project's links and relative images point; see `ResolveBaseUrl`. */
    private readonly resolveBaseUrl: ResolveBaseUrl = fixedBaseUrl(settings.appUrl),
    /** Tests for a workspace with no provider (managed); absent, such a test is refused. */
    private readonly sandbox?: TestSandbox,
    /** Where the host restricts senders: a test without one goes out from the workspace's own domain. */
    private readonly senders?: SenderPolicy,
  ) {
    this.access = access ?? new AccessGuard(repos.projects);
  }

  /** The template and its project, if the caller may do `action` on them. */
  async requireTemplate(
    caller: Caller,
    templateId: number,
    action: AccessAction,
  ): Promise<{ template: EmailTemplate; project: Project }> {
    const template = await this.access.requireInProject(
      caller,
      await this.repos.templates.findById(templateId),
      "Template",
      action,
    );
    const project = await this.access.requireProject(caller, template.projectId, action);
    return { template, project };
  }

  async listProjectTemplates(caller: Caller, projectId: number): Promise<EmailTemplate[]> {
    await this.access.requireProject(caller, projectId, "read");
    return this.repos.templates.findByProject(projectId);
  }

  /**
   * How the saved template looks, for a place that shows it without its editor
   * (an automation's email step). With `sample`, the values of a send, it is
   * the email one recipient gets; without, every part of it with its tags left in.
   */
  async preview(caller: Caller, templateId: number, sample?: Record<string, unknown>): Promise<TemplatePreview> {
    const { template, project } = await this.requireTemplate(caller, templateId, "read");
    const { name, subject } = template;
    if (sample) {
      const data = { ...previewData(sample, project), unsubscribeUrl: "#" };
      const isEmpty = template.designJson ? template.designJson.rows.length === 0 : template.html.trim() === "";
      const html = template.designJson
        ? renderEmailDesign(template.designJson, { baseUrl: await resolveProjectBaseUrl(this.resolveBaseUrl, project.id), title: subject, data })
        : sanitizeUrlsInHtml(replaceMergeTags(template.html, data));
      return { name, subject: replaceMergeTags(subject, data, undefined, { escape: false }), html, isEmpty, hasConditions: false };
    }
    if (!template.designJson) {
      return { name, subject, html: sanitizeUrlsInHtml(template.html), isEmpty: template.html.trim() === "", hasConditions: false };
    }
    const { design, hasConditions } = withoutConditions(migrateEmailDesign(template.designJson));
    const html = renderEmailDesign(design, {
      baseUrl: await resolveProjectBaseUrl(this.resolveBaseUrl, project.id),
      title: subject,
    });
    return { name, subject, html, isEmpty: design.rows.length === 0, hasConditions };
  }

  /** A new, empty template from form fields. */
  async create(caller: Caller, projectId: number, rawInput: unknown): Promise<EmailTemplate> {
    await this.access.requireProject(caller, projectId, "write");
    const input = parseInput(CreateTemplateSchema, rawInput);
    const template = await this.repos.templates.create({
      projectId,
      name: input.name,
      subject: input.subject,
      locale: input.locale,
      html: EMPTY_EMAIL_HTML,
      designJson: EMPTY_EMAIL_DESIGN,
    });
    await this.audit(caller, "created", template.id, projectId);
    return template;
  }

  /** The template must be in the project the caller named, which must be theirs. */
  async delete(userId: string, projectId: number, templateId: number): Promise<void> {
    await this.access.requireProject(userId, projectId, "write");
    this.access.requireSameProject(
      projectId,
      await this.repos.templates.findById(templateId),
      "Template",
    );
    await this.repos.templates.delete(templateId);
    await this.audit(userId, "deleted", templateId, projectId);
  }

  private audit(caller: Caller, verb: string, templateId: number, projectId: number) {
    return this.hooks.audit({
      actor: auditActor(caller),
      action: `template.${verb}`,
      target: { type: "template", id: templateId, projectId },
    });
  }

  /**
   * The editor's data. `campaignId`, when given, must be a trigger of the same
   * project; otherwise the trigger using the template, if any.
   */
  async loadEditorData(
    userId: string,
    templateId: number,
    campaignId?: number | null,
  ): Promise<EditorData> {
    const { template, project } = await this.requireTemplate(userId, templateId, "read");

    let campaign = campaignId
      ? await this.repos.campaigns.findById(campaignId)
      : await this.repos.campaigns.findByTemplateId(templateId);
    if (campaign && campaign.projectId !== template.projectId) campaign = null;

    return {
      template,
      project,
      campaign,
      design: template.designJson ?? EMPTY_EMAIL_DESIGN,
      html: isHtmlTemplate(template) ? template.html : null,
      mergeTags: mergeTagsFromVariables(campaign?.variablesSchema),
      baseUrl: await resolveProjectBaseUrl(this.resolveBaseUrl, project.id),
      testSandbox: !project.providerId && Boolean(this.sandbox),
    };
  }

  async saveFromEditor(
    userId: string,
    templateId: number,
    input: EditorSaveInput,
  ): Promise<EmailTemplate> {
    const { template } = await this.requireTemplate(userId, templateId, "write");
    // The visual editor opened on an HTML template would see an empty design,
    // and its save would replace the code with that. The page opens the HTML
    // editor instead; this stops a tab opened before that, or any other caller.
    if (isHtmlTemplate(template)) {
      throw new ValidationError("This is an HTML template. Edit its code in the HTML editor.");
    }
    await this.recordVersion(
      template,
      {
        design: input.design,
        html: null,
        subject: input.metadata?.subject ?? template.subject,
        preheader: input.metadata ? (input.metadata.preheader ?? null) : template.preheader,
      },
      userId,
    );
    const updated = await this.repos.templates.update({
      id: templateId,
      designJson: input.design,
      html: input.html,
      name: input.metadata?.name,
      subject: input.metadata?.subject,
      locale: input.metadata?.locale,
      preheader: input.metadata?.preheader,
    });
    if (!updated) throw new NotFoundError("Template");
    await this.audit(userId, "saved", templateId, template.projectId);
    return updated;
  }

  /**
   * The HTML editor's save: the code and the template's info. Only for an
   * HTML template; a designed one is saved from its design, so its HTML is
   * always what the design renders.
   */
  async saveHtml(userId: string, templateId: number, rawInput: unknown): Promise<EmailTemplate> {
    const parsed = SaveHtmlTemplateSchema.safeParse(rawInput);
    if (!parsed.success) {
      // The HTML editor has no form fields to put errors under: it shows the
      // message, so the message is the first reason, not "Validation failed".
      const { fieldErrors, formErrors } = parsed.error.flatten();
      const first = [...Object.values(fieldErrors).flat(), ...formErrors].find(Boolean);
      throw new FormValidationError(fieldErrors, formErrors, first ?? "The template could not be saved.");
    }
    const input = parsed.data;
    const { template } = await this.requireTemplate(userId, templateId, "write");
    if (!isHtmlTemplate(template)) {
      throw new ValidationError("This template is built in the visual editor. Its HTML is generated on save.");
    }
    await this.recordVersion(
      template,
      { design: EMPTY_EMAIL_DESIGN, html: input.html, subject: input.subject, preheader: input.preheader || null },
      userId,
    );
    const updated = await this.repos.templates.update({
      id: templateId,
      html: input.html,
      name: input.name,
      subject: input.subject,
      preheader: input.preheader ?? null,
      locale: input.locale,
    });
    if (!updated) throw new NotFoundError("Template");
    await this.audit(userId, "saved", templateId, template.projectId);
    return updated;
  }

  // ---------------------------------------------------------------- API v1

  /** A page of the project's templates, newest first, without designs. */
  async listPage(caller: Caller, projectId: number, page: PageRequest): Promise<Page<EmailTemplate>> {
    await this.access.requireProject(caller, projectId, "read");
    return pageOf(
      await this.repos.templates.findPageByProject(projectId, page.limit + 1, page.beforeId),
      page.limit,
    );
  }

  /** One template and its design (the empty one when it was never designed). */
  async getWithDesign(caller: Caller, templateId: number): Promise<{ template: EmailTemplate; design: EmailDesignDocument }> {
    const { template } = await this.requireTemplate(caller, templateId, "read");
    return { template, design: template.designJson ?? EMPTY_EMAIL_DESIGN };
  }

  /** The stored HTML of a design, rendered as the editor renders it on save. */
  private async renderStoredHtml(projectId: number, content: TemplateContent): Promise<string> {
    return renderEmailDesign(content.design, {
      baseUrl: await resolveProjectBaseUrl(this.resolveBaseUrl, projectId),
      title: content.subject,
      preheader: content.preheader ?? undefined,
    });
  }

  /**
   * A template from a design document (API v1). The server renders the HTML;
   * the first version is kept. With `dryRun` the request is checked and
   * nothing is stored: the result is null.
   */
  async createFromApi(
    caller: Caller,
    projectId: number,
    rawInput: unknown,
    { dryRun = false }: { dryRun?: boolean } = {},
  ): Promise<EmailTemplate | null> {
    await this.access.requireProject(caller, projectId, "write");
    const input = parseApiInput(ApiCreateTemplateSchema, rawInput);
    await requireBelowCap("templates", () => this.repos.templates.countByProject(projectId));
    if (dryRun) return null;

    const content: TemplateContent = {
      design: input.design as EmailDesignDocument,
      html: null,
      subject: input.subject,
      preheader: input.preheader || null,
    };
    const template = await this.repos.templates.create({
      projectId,
      name: input.name,
      subject: content.subject,
      preheader: content.preheader,
      locale: input.locale ?? "en",
      html: await this.renderStoredHtml(projectId, content),
      designJson: content.design,
    });
    await this.recordVersion(template, content, caller);
    await this.audit(caller, "created", template.id, projectId);
    return template;
  }

  /**
   * Changes the fields sent (API v1); `design` replaces the whole document.
   * The change is kept as a version and the HTML is rendered again. With
   * `dryRun` nothing is stored: the result is null.
   */
  async updateFromApi(
    caller: Caller,
    templateId: number,
    rawInput: unknown,
    { dryRun = false }: { dryRun?: boolean } = {},
  ): Promise<EmailTemplate | null> {
    const { template, project } = await this.requireTemplate(caller, templateId, "write");
    const input = parseApiInput(ApiUpdateTemplateSchema, rawInput);
    if (dryRun) return null;

    if (input.html !== undefined && !isHtmlTemplate(template)) {
      // The shape `parseApiInput` answers, so an agent gets the field and the reason.
      const message = "This template is a design: change it with design. html changes only an HTML template's code.";
      throw new ValidationError(
        `html: ${message}`,
        { issues: [{ path: "html", message, code: "custom" }], issueCount: 1 },
        "Fix the fields listed in issues and send the request again.",
      );
    }
    const current = contentOf(template);
    // A new design makes any template a designed one, an HTML template too
    // (an agent rebuilding imported code). Without one, an HTML template keeps
    // its code, or takes the new code: its empty design would replace the code with nothing.
    const next: TemplateContent = {
      design: (input.design as EmailDesignDocument | undefined) ?? current.design,
      html: input.design !== undefined ? null : (input.html ?? current.html),
      subject: input.subject ?? current.subject,
      preheader: input.preheader !== undefined ? input.preheader || null : current.preheader,
    };
    await this.recordVersion(template, next, caller);
    const updated = await this.repos.templates.update({
      id: templateId,
      name: input.name,
      locale: input.locale,
      subject: next.subject,
      preheader: next.preheader,
      designJson: next.html !== null ? null : next.design,
      html: next.html ?? (await this.renderStoredHtml(project.id, next)),
    });
    if (!updated) throw new NotFoundError("Template", templateId);
    await this.audit(caller, "saved", templateId, project.id);
    return updated;
  }

  /**
   * The rendered email for a saved template or an unsaved design, with the
   * variables in `data` filled in, as a recipient would get it. Stores and
   * sends nothing.
   */
  async previewFromApi(caller: Caller, projectId: number, rawInput: unknown): Promise<ApiTemplatePreview> {
    const input = parseApiInput(ApiPreviewTemplateSchema, rawInput);

    let project: Project;
    let content: TemplateContent;
    if (input.templateId !== undefined) {
      const found = await this.requireTemplate(caller, input.templateId, "read");
      project = found.project;
      content = contentOf(found.template);
    } else {
      project = await this.access.requireProject(caller, projectId, "read");
      content = { design: input.design as EmailDesignDocument, html: null, subject: "", preheader: null };
    }
    if (input.subject !== undefined) content.subject = input.subject;
    if (input.preheader !== undefined) content.preheader = input.preheader || null;

    const data = previewData(input.data, project);
    // An HTML template is its own document: its tags filled in and its links checked, as a send does.
    const html =
      content.html !== null
        ? sanitizeUrlsInHtml(replaceMergeTags(content.html, data))
        : renderEmailDesign(content.design, {
            baseUrl: await resolveProjectBaseUrl(this.resolveBaseUrl, project.id),
            title: content.subject,
            preheader: content.preheader ?? undefined,
            data,
          });
    return {
      subject: replaceMergeTags(content.subject, data, undefined, { escape: false }),
      html,
      text: htmlToPlainText(html),
    };
  }

  /**
   * A test send of the saved template (API v1): only to the organization's
   * members (`sendTest`), with `data` for its variables.
   */
  async sendTestFromApi(
    caller: Caller,
    templateId: number,
    rawInput: unknown,
  ): Promise<{ to: string; messageId: string | null; sandbox?: { remaining: number; next: string } }> {
    const input = parseApiInput(ApiTestSendSchema, rawInput);
    const { template } = await this.requireTemplate(caller, templateId, "write");
    const { messageId, sandbox } = await this.sendTest(caller, templateId, {
      to: input.to,
      from: input.from,
      ...(isHtmlTemplate(template) ? { html: template.html } : { design: template.designJson ?? EMPTY_EMAIL_DESIGN }),
      data: input.data,
    });
    return {
      to: input.to,
      messageId: messageId ?? null,
      ...(sandbox ? { sandbox: { remaining: sandbox.remaining, next: SANDBOX_NEXT_STEP } } : {}),
    };
  }

  /**
   * The saved template to the signed-in user's own address, and to nobody
   * else, filled in with `sample`: "Send it to me" beside an email. The rules
   * are `sendTest`'s.
   */
  async sendToMe(userId: string, templateId: number, sample?: Record<string, unknown>): Promise<{ to: string; viaSandbox: boolean }> {
    const { template } = await this.requireTemplate(userId, templateId, "write");
    const to = await this.access.userEmail(userId);
    if (!to) throw new ValidationError("Your account has no email address to send the test to.");
    const { sandbox } = await this.sendTest(userId, templateId, {
      to,
      ...(isHtmlTemplate(template) ? { html: template.html } : { design: template.designJson ?? EMPTY_EMAIL_DESIGN }),
      data: sample,
    });
    return { to, viaSandbox: sandbox !== undefined };
  }

  /**
   * Stores what is about to be saved as the template's next version, before
   * the template itself changes: if that write then fails, retrying the same
   * save finds an identical version and adds no second one. Nothing changed
   * since the last version, nothing is stored. A template with no history yet
   * first gets a `baseline` version of what it had, unless that was the empty
   * design of a new template.
   */
  private async recordVersion(before: EmailTemplate, next: TemplateContent, caller: Caller): Promise<void> {
    const versions = this.repos.templateVersions;
    const latest = await versions.latest(before.id);

    if (latest) {
      if (sameContent(latest, next)) return;
    } else {
      const current = contentOf(before);
      // An HTML template always has content worth keeping: what it was
      // imported or created with. A designed one only once it left the empty design.
      const hasContent = isHtmlTemplate(before) || !sameJson(before.designJson, EMPTY_EMAIL_DESIGN);
      if (hasContent && !sameContent(current, next)) {
        await versions.append({ templateId: before.id, ...current, source: "baseline" });
      }
    }

    await versions.append({
      templateId: before.id,
      ...next,
      source: versionSource(caller),
      createdByUserId: !isApiCaller(caller) ? caller : "userId" in caller.actor ? caller.actor.userId : null,
      createdByApiKeyId: isApiCaller(caller) && "apiKeyId" in caller.actor ? caller.actor.apiKeyId : null,
    });
  }

  /** The template's versions, newest first, without their designs. */
  async listVersions(caller: Caller, templateId: number): Promise<EmailTemplateVersionSummary[]> {
    await this.requireTemplate(caller, templateId, "read");
    return this.repos.templateVersions.listByTemplate(templateId, TEMPLATE_VERSION_LIST_LIMIT);
  }

  /** One version with its design, to restore in the editor. Must belong to `templateId`. */
  async getVersion(caller: Caller, templateId: number, versionId: number): Promise<EmailTemplateVersion> {
    await this.requireTemplate(caller, templateId, "read");
    const version = await this.repos.templateVersions.findById(versionId);
    if (!version || version.templateId !== templateId) throw new NotFoundError("Template version", versionId);
    return version;
  }

  /**
   * Sends the editor's test email now, through the workspace's provider, and
   * answers with what the provider said: no queue, no retries. A refusal
   * comes back with the provider's reason; no answer within
   * `TEST_SEND_TIMEOUT_MS` is an error that says the email may still arrive.
   * Counted like any send (quota, usage) and written to the audit log; not to
   * a trigger's send log, which a test does not belong to.
   *
   * A workspace with no provider tests through the host's sandbox when there
   * is one (managed, IHO-25): only to its members with a confirmed address,
   * from the editor too, with the sandbox's sender; `sandbox` in the answer
   * says so and how many such tests are left.
   */
  async sendTest(
    caller: Caller,
    templateId: number,
    input: TestSendInput,
  ): Promise<{ messageId?: string; sandbox?: { remaining: number } }> {
    const { template, project } = await this.requireTemplate(caller, templateId, "write");

    if (!SINGLE_ADDRESS.test(input.to)) {
      throw new ValidationError("Enter a single valid recipient address.");
    }
    const sandbox = project.providerId ? undefined : this.sandbox;
    if (!project.providerId && !sandbox) {
      throw new ValidationError(
        "No email provider is selected for this workspace. Choose one in Settings → Email Provider, or add one on the Providers page first.",
      );
    }
    const recipient = input.to.trim().toLowerCase();
    if (sandbox) {
      const allowed = (await sandbox.recipients(project)).map((e) => e.trim().toLowerCase()).filter(Boolean);
      if (!allowed.includes(recipient)) throw new RecipientNotAllowedError(allowed, "sandbox");
    } else if (isApiCaller(caller)) {
      // The editor may test on any address; an API caller (a coding agent)
      // only on the organization's own, so it cannot mail strangers.
      const { allowed, scope } = await this.access.testRecipientRule(project);
      if (!allowed.includes(recipient)) throw new RecipientNotAllowedError(allowed, scope);
    }
    // The sandbox picks its own sender, so `from` is not even checked there.
    if (!sandbox && input.from && !SINGLE_ADDRESS.test(input.from)) {
      throw new ValidationError("Enter a single valid sender address.");
    }
    // Through the policy, like every provider check: an organization's
    // provider is usable by its members. Sending through it changes nothing
    // about the provider, so reading it is enough (the template needed write).
    const provider = sandbox
      ? null
      : await this.access.requireOwned(caller, await this.repos.providers.findById(project.providerId!), "Email provider", "read");
    const via = provider ? (provider.type as EmailProviderType) : "sandbox";
    await this.hooks.requireQuota({ type: "email.send", projectId: project.id });

    const data = {
      contact: {
        email: input.to,
        name: "Test Recipient",
        first_name: "Test",
        last_name: "Recipient",
        ...input.data,
      },
      custom: input.data,
      project: { name: project.name },
      unsubscribeUrl: "#test-unsubscribe",
    };
    // An HTML template is its own document: its tags are filled in and the
    // links checked, as `personalizeEmail` does for a real send.
    const html =
      input.html !== undefined
        ? sanitizeUrlsInHtml(replaceMergeTags(input.html, data))
        : renderEmailDesign(input.design ?? EMPTY_EMAIL_DESIGN, {
            baseUrl: await resolveProjectBaseUrl(this.resolveBaseUrl, project.id),
            data,
          });

    const mail: Omit<SendMailOptions, "from"> = {
      to: input.to,
      subject: `[TEST] ${testSubject(input.subject || template.subject || "No Subject", input, project)}`,
      html,
      text: htmlToPlainText(html),
      tags: { project_id: String(project.id), campaign_id: "0", contact_id: "0" },
      stream: "transactional",
    };
    const from = sandbox
      ? null
      : await resolveSender(input.from, { projectId: project.id, defaultFromEmail: this.settings.defaultFromEmail, senders: this.senders });
    const result: (SendMailResult & { remaining?: number }) | null = await withTimeout<SendMailResult & { remaining?: number }>(
      sandbox
        ? sandbox.send(project, mail)
        : this.mailerFor(provider!).send({ from: from!, ...mail }),
      TEST_SEND_TIMEOUT_MS,
    );

    const outcome = !result
      ? { success: false, error: `No answer from ${via} within ${TEST_SEND_TIMEOUT_MS / 1000} seconds` }
      : result;
    await this.hooks.audit({
      actor: auditActor(caller),
      action: "template.test_sent",
      target: { type: "template", id: templateId, projectId: project.id },
      details: outcome.success ? { provider: via, success: true } : { provider: via, success: false, error: outcome.error },
    });

    if (!result) {
      throw new ProviderError(
        `The provider did not answer within ${TEST_SEND_TIMEOUT_MS / 1000} seconds. The email may still arrive; check the provider's logs.`,
      );
    }
    if (!result.success) {
      throw new ProviderError(`The provider refused the test email: ${result.error || "no reason given"}`);
    }
    await this.hooks.recordUsage({ type: "email.sent", projectId: project.id, campaignId: null, provider: via, test: true });
    return {
      messageId: result.messageId,
      ...(sandbox ? { sandbox: { remaining: result.remaining ?? 0 } } : {}),
    };
  }
}

/** What an agent tells the user after a sandbox test (API v1 `sandbox.next`). */
export const SANDBOX_NEXT_STEP =
  "The test went through Senlo's sandbox, which only emails your organization's members. To email your customers, add and verify your sending domain on the Domains page; production email goes out from it after a short review.";

/** How long the editor waits for the provider to accept a test email. */
export const TEST_SEND_TIMEOUT_MS = 15_000;

/** The promise's value, or null when it takes longer than `ms`. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
