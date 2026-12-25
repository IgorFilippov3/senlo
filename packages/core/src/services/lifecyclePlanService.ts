// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import { AccessGuard } from "../access";
import { auditActor, type Caller } from "../caller";
import { INTEGRATION_PROVIDERS, type Project, type Workflow } from "../domain";
import { FormValidationError } from "../errors";
import { ServiceHooks } from "../hooks";
import {
  LIFECYCLE_PLAN,
  LIFECYCLE_PLAN_ITEM_IDS,
  OWN_PAYMENTS,
  lifecyclePlanEmails,
  lifecyclePlanEvent,
  lifecyclePlanWorkflow,
  startsOnBilling,
  type LifecyclePlanBrand,
  type LifecyclePlanItem,
  type LifecyclePlanItemId,
  type LifecyclePlanState,
} from "../lifecycle-plan";
import { plainProductName } from "../lifecycle-plan-email";
import type {
  ICampaignRepository,
  IEmailTemplateRepository,
  IProjectRepository,
  IWorkflowRepository,
} from "../ports";
import { renderEmailDesign } from "../renderer/renderEmailDesign";
import { parseInput } from "../validation";
import { EVENT_NAME_PATTERN, isReservedEvent } from "../workflow-events";
import { instantiateWorkflowExport, type WorkflowExport } from "../workflow-export";
import type { CampaignService } from "./campaignService";
import { newNodeId } from "./workflowService";

/** The example workspace every account starts with: its name is not the user's product. */
const EXAMPLE_WORKSPACE = "Acme";

/** A web address as people type it: `app.acme.com` is `https://app.acme.com`. */
const webAddress = z
  .string()
  .trim()
  .max(500)
  .transform((value, ctx) => {
    const fail = () => {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a web address, such as https://app.acme.com" });
      return z.NEVER;
    };
    // Braces would read as a merge tag in the email.
    if (/[\s{}]/.test(value)) return fail();
    // "localhost:3000" has a port, not a scheme.
    const full = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value) ? value : `https://${value}`;
    try {
      const url = new URL(full);
      const known = url.hostname === "localhost" || url.hostname.includes(".");
      return (url.protocol === "https:" || url.protocol === "http:") && known ? full : fail();
    } catch {
      return fail();
    }
  });

export const InstallLifecyclePlanSchema = z.object({
  items: z.array(z.enum(LIFECYCLE_PLAN_ITEM_IDS)).min(1, "Choose at least one automation"),
  productName: z.string().max(80, "At most 80 characters").transform(plainProductName).pipe(z.string().min(1, "Enter your product's name")),
  appUrl: webAddress,
  billingUrl: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), webAddress.optional()),
  activityEvent: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(EVENT_NAME_PATTERN, "Event name: lowercase letters, digits and _ . : -, starting with a letter or digit, 64 characters at most")
      .refine((name) => !isReservedEvent(name), "Senlo sends this event itself, choose one your app sends")
      .optional(),
  ),
  provider: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum([...INTEGRATION_PROVIDERS, OWN_PAYMENTS], { errorMap: () => ({ message: "Choose where your customers pay" }) }).optional(),
  ),
});

export interface LifecyclePlanRepositories {
  projects: Pick<IProjectRepository, "findById" | "update">;
  workflows: Pick<IWorkflowRepository, "createPlanItem" | "findByProject" | "findStepsByProject">;
  campaigns: Pick<ICampaignRepository, "create">;
  templates: Pick<IEmailTemplateRepository, "create" | "delete">;
}

/**
 * The lifecycle plan of a workspace ("Starter automations" in the app):
 * which of its automations are there, and adding the ones the user picks, as
 * drafts with their emails written. The one way the plan is added, from the app or by an agent.
 */
export class LifecyclePlanService {
  private readonly access: AccessGuard;

  constructor(
    private readonly repos: LifecyclePlanRepositories,
    private readonly emails: Pick<CampaignService, "emailDefaults">,
    access?: AccessGuard,
    private readonly hooks: ServiceHooks = ServiceHooks.none,
  ) {
    this.access = access ?? new AccessGuard(repos.projects);
  }

  async get(caller: Caller, projectId: number): Promise<LifecyclePlanState> {
    const project = await this.access.requireProject(caller, projectId, "read");
    const [workflows, steps] = await Promise.all([
      this.repos.workflows.findByProject(projectId),
      this.repos.workflows.findStepsByProject(projectId),
    ]);
    const added = new Map(workflows.flatMap((w) => (w.planItem ? [[w.planItem, w] as const] : [])));
    const planned = new Set([...added.values()].map((w) => w.id));

    const items = LIFECYCLE_PLAN.map((item) => {
      const event = lifecyclePlanEvent(item);
      const workflow = added.get(item.id);
      return {
        id: item.id,
        workflow: workflow ? brief(workflow) : null,
        similar: steps
          .filter((s) => !planned.has(s.id) && s.draft.nodes.some((n) => n.type === "trigger" && n.data.event === event))
          .map(brief),
      };
    });
    return {
      items,
      hidden: project.automationSettings?.planHidden === true,
      productName: project.name === EXAMPLE_WORKSPACE ? "" : project.name,
    };
  }

  /** "Hide": the plan is not offered to the workspace by itself any more. It can still be added. */
  async hide(caller: Caller, projectId: number): Promise<void> {
    if (!(await this.markHidden(await this.access.requireProject(caller, projectId, "write")))) return;
    await this.hooks.audit({
      actor: auditActor(caller),
      action: "project.automation_settings_updated",
      target: { type: "project", id: projectId, projectId },
      details: { planHidden: true },
    });
  }

  /** False when it was hidden already. */
  private async markHidden({ id, automationSettings }: Project): Promise<boolean> {
    if (automationSettings?.planHidden) return false;
    await this.repos.projects.update(id, { automationSettings: { ...automationSettings, planHidden: true } });
    return true;
  }

  /**
   * Adds the chosen items as drafts, in the plan's order. One the workspace
   * has already is left as it is, whatever was changed in it; one that was
   * deleted comes anew, with new emails. Each item is added whole or not at
   * all, so after a failure the same call adds the rest. Once it is done, the
   * plan is not offered by itself any more.
   */
  async install(caller: Caller, projectId: number, rawInput: unknown): Promise<{ added: LifecyclePlanItemId[] }> {
    const project = await this.access.requireProject(caller, projectId, "write");
    const { items, productName, appUrl, billingUrl, activityEvent, provider } = parseInput(InstallLifecyclePlanSchema, rawInput);
    const present = new Set((await this.repos.workflows.findByProject(projectId)).map((w) => w.planItem));
    const wanted = LIFECYCLE_PLAN.filter((item) => items.includes(item.id) && !present.has(item.id));
    if (!activityEvent && wanted.some((item) => item.usesActivityEvent)) {
      throw FormValidationError.field("activityEvent", "Choose the event that shows someone uses your product");
    }
    if (!provider && wanted.some(startsOnBilling)) {
      throw FormValidationError.field("provider", "Choose where your customers pay");
    }
    // The workspace's own sender. None before a domain is verified: the email then takes the domain's when it goes out.
    const { fromEmail } = await this.emails.emailDefaults(caller, projectId);

    const added: LifecyclePlanItemId[] = [];
    for (const item of wanted) {
      const workflow = await this.add(caller, projectId, item, lifecyclePlanWorkflow(item, { activityEvent, provider }), { productName, appUrl, billingUrl }, fromEmail || null);
      if (workflow) added.push(item.id);
    }
    await this.markHidden(project);
    return { added };
  }

  /** The item's emails, then the automation that sends them. Null when someone else added it meanwhile. */
  private async add(
    caller: Caller,
    projectId: number,
    item: LifecyclePlanItem,
    automation: WorkflowExport,
    brand: LifecyclePlanBrand,
    fromEmail: string | null,
  ): Promise<Workflow | null> {
    const templates: number[] = [];
    const triggers = new Map<string, number>();
    let workflow: Workflow | null = null;
    try {
      for (const { ref, subject, preheader, design } of lifecyclePlanEmails(item.id, brand)) {
        const name = `${item.name}: ${ref}`;
        const template = await this.repos.templates.create({
          projectId,
          name,
          subject,
          preheader,
          locale: "en",
          html: renderEmailDesign(design, { title: subject, preheader }),
          designJson: design,
        });
        templates.push(template.id);
        const trigger = await this.repos.campaigns.create({
          projectId,
          name,
          templateId: template.id,
          listId: null,
          type: "TRIGGERED",
          status: "DRAFT",
          fromName: brand.productName,
          fromEmail,
        });
        triggers.set(ref, trigger.id);
      }

      const { name, description, settings } = automation;
      const graph = instantiateWorkflowExport(automation, triggers, newNodeId);
      workflow = await this.repos.workflows.createPlanItem(
        { projectId, name, description, settings, planItem: item.id },
        graph.nodes,
        graph.edges.map((e) => ({ id: e.id, sourceNodeId: e.source, targetNodeId: e.target, sourceHandle: e.sourceHandle })),
      );
    } finally {
      // Without the automation its emails are litter in the lists. A template's trigger goes with it.
      if (!workflow) await Promise.allSettled(templates.map((id) => this.repos.templates.delete(id)));
    }
    if (!workflow) return null;

    const details = { plan: item.id };
    for (const id of templates) await this.audit(caller, projectId, "template", id, details);
    for (const id of triggers.values()) await this.audit(caller, projectId, "trigger", id, details);
    await this.audit(caller, projectId, "workflow", workflow.id, details);
    return workflow;
  }

  private audit(caller: Caller, projectId: number, type: "template" | "trigger" | "workflow", id: number, details: Record<string, unknown>) {
    return this.hooks.audit({ actor: auditActor(caller), action: `${type}.created`, target: { type, id, projectId }, details });
  }
}

const brief = ({ id, name, status }: Pick<Workflow, "id" | "name" | "status">) => ({ id, name, status });
