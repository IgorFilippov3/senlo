// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { AccessGuard } from "../access";
import { auditActor, type Caller } from "../caller";
import { MAX_HTML_TEMPLATE_LENGTH } from "../emailTemplate";
import { FormValidationError, ValidationError } from "../errors";
import { ServiceHooks } from "../hooks";
import {
  mandrillContentOf,
  convertMandrillText,
  fetchMandrillRejects,
  fetchMandrillTemplates,
  MANDRILL_REJECTS_PAGE,
  REVIEW,
  suppressionReasonOf,
  type FetchLike,
} from "../import/mandrill";
import type { Campaign } from "../domain";
import type { IEmailTemplateRepository, ISuppressionRepository } from "../ports";
import { templateVariables } from "../template-variables";
import type { ImportedTemplate, MandrillImportReport, MandrillTemplateSummary, RejectsImportReport } from "../import/types";

export type { ImportedTemplate, MandrillImportReport, MandrillTemplateSummary, RejectsImportReport } from "../import/types";

/** At most this many templates in one import; a bigger account imports in several. */
export const MAX_IMPORT_TEMPLATES = 100;

export interface TemplateImportRepositories {
  templates: Pick<IEmailTemplateRepository, "create">;
  suppressions: Pick<ISuppressionRepository, "create" | "findByProjectAndEmail">;
}

/** Makes a trigger as the trigger form does (`CampaignService.createTriggered`), with its checks and audit. */
export interface TriggerMaker {
  createTriggered(caller: Caller, input: unknown): Promise<Campaign>;
}

export interface MandrillImportOptions {
  /** A trigger per imported template, so it can be sent at once. Default true. */
  createTriggers?: boolean;
  /** Mandrill's rejection list into the workspace's suppression list. Default false. */
  importRejects?: boolean;
}

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

/**
 * Imports templates from other services as HTML templates (IHO-7, IHO-11).
 * Mandrill first. Nothing about the source account is stored: its key comes
 * with each call and goes no further than the request to it.
 */
export class TemplateImportService {
  constructor(
    private readonly repos: TemplateImportRepositories,
    private readonly access: AccessGuard,
    private readonly hooks: ServiceHooks = ServiceHooks.none,
    private readonly triggers: TriggerMaker | null = null,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
  ) {}

  /** The account's templates and what each needs, for the screen to pick from. */
  async listMandrill(caller: Caller, projectId: number, key: string): Promise<MandrillTemplateSummary[]> {
    await this.access.requireProject(caller, projectId, "write");
    const templates = await fetchMandrillTemplates(String(key ?? ""), this.fetchFn);
    return templates
      .map(mandrillContentOf)
      .map((t) => {
        const converted = convertMandrillText(t.html);
        return {
          slug: t.slug,
          name: t.name,
          subject: t.subject,
          published: t.published,
          updatedAt: t.updatedAt,
          review: [...new Set([...convertMandrillText(t.subject).review, ...converted.review])],
          blocked: blockedReason(t.html),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Creates an HTML template for each slug asked for, and says what each needs. */
  async importMandrill(
    caller: Caller,
    projectId: number,
    key: string,
    slugs: unknown,
    options: MandrillImportOptions = {},
  ): Promise<MandrillImportReport> {
    const project = await this.access.requireProject(caller, projectId, "write");
    const withTriggers = options?.createTriggers !== false && this.triggers !== null;
    const wanted = parseSlugs(slugs);
    const byslug = new Map((await fetchMandrillTemplates(String(key ?? ""), this.fetchFn)).map((t) => [t.slug, mandrillContentOf(t)]));

    const report: MandrillImportReport = { imported: [], skipped: [], rejects: null };
    for (const slug of wanted) {
      const source = byslug.get(slug);
      if (!source) {
        report.skipped.push({ slug, reason: "No longer in the Mandrill account." });
        continue;
      }
      const blocked = blockedReason(source.html);
      if (blocked) {
        report.skipped.push({ slug, reason: blocked });
        continue;
      }
      const html = convertMandrillText(source.html);
      const subject = convertMandrillText(source.subject);
      const review = [...new Set([...subject.review, ...html.review])];
      if (!subject.text.trim()) review.push(REVIEW.noSubject);

      const template = await this.repos.templates.create({
        projectId: project.id,
        name: source.name.slice(0, 255),
        subject: (subject.text.trim() || source.name).slice(0, 255),
        html: html.text,
        designJson: null,
      });
      const used = templateVariables({ subject: template.subject, designJson: null, html: template.html });
      const variables = [...used.plain].sort();

      let triggerId: number | null = null;
      let triggerError: string | null = null;
      if (withTriggers) {
        try {
          const trigger = await this.triggers!.createTriggered(caller, {
            name: template.name,
            description: `Imported from Mandrill (slug: ${slug})`.slice(0, 1000),
            projectId: project.id,
            templateId: template.id,
            fromName: source.fromName?.slice(0, 255) ?? "",
            // An address the form would refuse is left out: the workspace's sender is used then.
            fromEmail: source.fromEmail && EMAIL.test(source.fromEmail) ? source.fromEmail : "",
            // Each variable's sample is its own name, so the editor's preview shows where it lands.
            variablesSchema: variables.length ? JSON.stringify(Object.fromEntries(variables.map((v) => [v, v]))) : "",
          });
          triggerId = trigger.id;
        } catch (error) {
          // The template stays: the user can make its trigger by hand.
          triggerError = triggerErrorMessage(error);
        }
      }

      report.imported.push({
        slug,
        name: template.name,
        templateId: template.id,
        variables,
        fromEmail: source.fromEmail,
        fromName: source.fromName,
        triggerId,
        triggerError,
        review,
      });
    }

    // After the templates: a failure here leaves the templates imported and says so.
    if (options?.importRejects) {
      report.rejects = await this.importRejects(project.id, key);
    }

    if (report.imported.length || (report.rejects && report.rejects.added)) {
      await this.hooks.audit({
        actor: auditActor(caller),
        action: "template.imported",
        target: { type: "project", id: project.id, projectId: project.id },
        details: {
          source: "mandrill",
          count: report.imported.length,
          templateIds: report.imported.map((t) => t.templateId),
          triggers: report.imported.filter((t) => t.triggerId !== null).length,
          suppressed: report.rejects?.added ?? 0,
        },
      });
    }
    return report;
  }

  /**
   * Mandrill's hard bounces, spam complaints and unsubscribes onto the
   * workspace's suppression list, so the new provider never mails an address
   * Mandrill already knew to be dead or unwilling. An address already on the
   * list keeps its reason: the list's upsert would overwrite it.
   */
  private async importRejects(projectId: number, key: string): Promise<RejectsImportReport> {
    const rejects = await fetchMandrillRejects(key, this.fetchFn);
    const result: RejectsImportReport = { added: 0, alreadySuppressed: 0, skipped: 0, truncated: rejects.length >= MANDRILL_REJECTS_PAGE };
    const seen = new Set<string>();
    for (const reject of rejects) {
      const email = reject.email.trim();
      const reason = suppressionReasonOf(reject);
      if (!email || !reason || seen.has(email)) {
        result.skipped += 1;
        continue;
      }
      seen.add(email);
      if (await this.repos.suppressions.findByProjectAndEmail(projectId, email)) {
        result.alreadySuppressed += 1;
        continue;
      }
      await this.repos.suppressions.create({ projectId, email, reason });
      result.added += 1;
    }
    return result;
  }
}

/** A failed trigger in words: the form's field and reason rather than "Validation failed". */
function triggerErrorMessage(error: unknown): string {
  if (error instanceof FormValidationError) {
    const [field, messages] = Object.entries(error.fieldErrors).find(([, m]) => m?.length) ?? [];
    if (field && messages?.[0]) return `The trigger could not be created: ${field}: ${messages[0]}`;
  }
  return error instanceof Error && error.message ? `The trigger could not be created: ${error.message}` : "The trigger could not be created.";
}

function blockedReason(html: string): string | null {
  if (!html.trim()) return "Has no HTML in Mandrill.";
  if (html.length > MAX_HTML_TEMPLATE_LENGTH) return "Its HTML is larger than 1 MB.";
  return null;
}

function parseSlugs(slugs: unknown): string[] {
  if (!Array.isArray(slugs) || slugs.some((s) => typeof s !== "string" || !s.trim())) {
    throw new ValidationError("Pick the templates to import.");
  }
  const unique = [...new Set(slugs.map((s: string) => s.trim()))];
  if (unique.length === 0) throw new ValidationError("Pick the templates to import.");
  if (unique.length > MAX_IMPORT_TEMPLATES) {
    throw new ValidationError(`Import at most ${MAX_IMPORT_TEMPLATES} templates at a time.`);
  }
  return unique;
}
