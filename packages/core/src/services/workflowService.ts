// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { triggerProviderProblem } from "../billing-events";
import { canonical, sameJson } from "../canonical-json";
import { requireBelowCap } from "../project-caps";
import { z } from "zod";
import { AccessGuard, type AccessAction } from "../access";
import { ServiceHooks } from "../hooks";
import type {
  Workflow,
  WorkflowEdge,
  WorkflowGraphSnapshot,
  WorkflowNode,
  WorkflowSettings,
  WorkflowStatus,
} from "../domain";
import { FormValidationError, NotFoundError, NotPublishableError, ValidationError } from "../errors";
import { auditActor, type Caller } from "../caller";
import { pageOf, type Page, type PageRequest } from "../api-v1/pagination";
import type {
  ContactRepository,
  ICampaignRepository,
  IContactEventRepository,
  IEventDefinitionRepository,
  IEmailTemplateRepository,
  IProjectRepository,
  ISegmentRepository,
  IWorkflowRepository,
  SenderPolicy,
} from "../ports";
import { parseInput } from "../validation";
import { validateWorkflowGraph } from "../workflow-graph";
import { abVariantTriggerId, abVariants } from "../workflow-ab";
import { validateWorkflowSettings } from "../workflow-settings";
import { isValidEventName } from "../workflow-events";
import { exportSegmentRefs, segmentIdsOf } from "../workflow-segments";
import { automationEventFields, automationEventNames, automationWarnings, type AutomationEmail } from "../workflow-warnings";
import { automationEvents, type AutomationEventInfo } from "../workflow-connect";
import type { HttpStepHeader } from "../workflow-http";
import { secretStepOf } from "../workflow-webhook-steps";
import { channelSetupReasons } from "../sending-setup";
import { senderDomainOf } from "../sender-domains";
import {
  buildWorkflowExport,
  exportEmailRefs,
  instantiateWorkflowExport,
  parseWorkflowExport,
  type WorkflowExport,
} from "../workflow-export";
import { findWorkflowTemplate } from "../workflow-templates";

/**
 * A node as the builder holds it. No position: the builder lays the graph
 * out from its structure, so a `position` an older client still sends is
 * dropped here.
 */
export const GraphNodeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  data: z.record(z.unknown()).default({}),
});

export const GraphEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: z.string().nullish(),
});

export const WorkflowGraphSchema = z.object({
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
});

export type GraphNode = z.infer<typeof GraphNodeSchema>;
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;
export type WorkflowGraph = z.infer<typeof WorkflowGraphSchema>;

const DurationSchema = z.object({
  duration: z.number().int().positive(),
  unit: z.enum(["minutes", "hours", "days"]),
});

/** A workflow's settings as the builder sends them; the rules inside are checked by `validateWorkflowSettings`. */
export const WorkflowSettingsSchema = z
  .object({
    kind: z.enum(["transactional", "lifecycle"]).optional(),
    goal: z.object({ event: z.string().trim(), filters: z.unknown().optional() }).strict().optional(),
    entry: z
      .object({ mode: z.enum(["once", "after_exit", "restart"]), cooldown: DurationSchema.optional() })
      .strict()
      .optional(),
  })
  .strict();

/**
 * An import: the export file's JSON, an optional new name, and which
 * trigger each email of the export (`emailRef`, the trigger's name in the
 * source workspace) sends here: a trigger id, or null to leave the step
 * empty. A name not in `emails` is looked up among the workspace's triggers.
 */
export const ImportWorkflowSchema = z.object({
  workflow: z.unknown(),
  name: z.string().trim().min(1).max(255).optional(),
  emails: z.record(z.number().int().positive().nullable()).default({}),
});

export const FromTemplateSchema = z.object({
  templateId: z.string().min(1),
  name: z.string().trim().min(1).max(255).optional(),
});

export const CreateWorkflowSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(255),
  /** Starts when a contact enters this segment; without it the trigger is still to be chosen. */
  segmentId: z.number().int().positive().optional(),
});

/** The node every new workflow starts with. */
export function defaultTriggerNode(segmentId?: number): Omit<WorkflowNode, "workflowId"> {
  return {
    id: `trigger-${Date.now()}`,
    type: "trigger",
    data: segmentId === undefined ? { event: "" } : { event: "segment_entered", segmentId },
  };
}

/** The step types the builder and the engine know. */
export const WORKFLOW_NODE_TYPES = [
  "trigger",
  "action",
  "delay",
  "condition",
  "wait_event",
  "update_contact",
  "http_request",
  "send_slack",
  "send_discord",
  "send_teams",
  "send_telegram",
  "send_sms",
  "ab_test",
  "exit",
] as const;

/** Whether the graph starts on an event that stopped coming. */
const startsOnStopped = (graph: WorkflowGraphSnapshot) => graph.nodes.some((n) => n.type === "trigger" && n.data?.event === "event_stopped");

/** Which trigger (campaign) an action node sends (`data.triggerId`). */
function actionCampaignId(node: GraphNode): number | null {
  const raw = node.data.triggerId;
  if (raw === undefined || raw === null || raw === "") return null;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export interface WorkflowServiceRepositories {
  workflows: IWorkflowRepository;
  projects: Pick<IProjectRepository, "findById">;
  campaigns: Pick<ICampaignRepository, "findById" | "findByProject">;
  contactEvents: Pick<IContactEventRepository, "payloadKeys" | "eventStats">;
  /** The events the project described: their fields are known before the first one comes. */
  eventDefinitions: Pick<IEventDefinitionRepository, "findByName" | "findByProject">;
  contacts: Pick<ContactRepository, "attributeKeys" | "anyWithPhone">;
  /** The segments triggers and conditions refer to. */
  segments: Pick<ISegmentRepository, "findByProject">;
  /** The templates email steps send: read for the API's warnings. */
  templates: Pick<IEmailTemplateRepository, "findById">;
}

/** An API write of an automation: the stored workflow (null for a dry run) and what is probably wrong with it. */
export interface AutomationWriteResult {
  workflow: Workflow | null;
  warnings: string[];
}

/** How many contacts and events field suggestions are read from. */
export const FIELD_SUGGESTION_SAMPLE = 500;

/** What the rule builder suggests for a field. */
export interface FieldSuggestions {
  /** Contact attribute keys seen in the project. */
  contact: string[];
  /** Payload keys of recent events with the trigger's name. */
  event: string[];
}

/**
 * Workflows as the builder manages them: list, create with a starting
 * trigger node, load and save the graph, status, delete. Running them is
 * `AutomationService`.
 */
export class WorkflowService {
  private readonly access: AccessGuard;

  constructor(
    private readonly repos: WorkflowServiceRepositories,
    access?: AccessGuard,
    private readonly hooks: ServiceHooks = ServiceHooks.none,
    /** Where the host restricts senders (Senlo Cloud): an automation whose emails would be refused does not go live. */
    private readonly senders: SenderPolicy | null = null,
  ) {
    this.access = access ?? new AccessGuard(repos.projects);
  }

  /** The workflow, if the caller may access its project. */
  async requireWorkflow(caller: Caller, id: number, action: AccessAction): Promise<Workflow> {
    return this.access.requireInProject(caller, await this.repos.workflows.findById(id), "Workflow", action);
  }

  async listForProject(caller: Caller, projectId: number): Promise<Workflow[]> {
    await this.access.requireProject(caller, projectId, "read");
    return this.repos.workflows.findByProject(projectId);
  }

  /** A page of the project's workflows, newest first (API v1). */
  async listPage(caller: Caller, projectId: number, page: PageRequest): Promise<Page<Workflow>> {
    await this.access.requireProject(caller, projectId, "read");
    return pageOf(await this.repos.workflows.findPageByProject(projectId, page.limit + 1, page.beforeId), page.limit);
  }

  /**
   * A draft with its trigger node. The node is saved separately because the
   * repository creates the workflow row first; a failure there leaves an
   * editable, empty workflow rather than none.
   */
  async create(userId: string, projectId: number, rawInput: unknown): Promise<Workflow> {
    await this.access.requireProject(userId, projectId, "write");
    const { name, segmentId } = parseInput(CreateWorkflowSchema, rawInput);
    if (segmentId !== undefined && !(await this.repos.segments.findByProject(projectId)).some((s) => s.id === segmentId)) {
      throw new NotFoundError("Segment");
    }
    const workflow = await this.repos.workflows.create({
      projectId,
      name,
      status: "DRAFT",
    });
    await this.repos.workflows.saveGraph(workflow.id, [defaultTriggerNode(segmentId)], []);
    await this.audit(userId, "created", workflow);
    return workflow;
  }

  /**
   * The events the saved automation listens for, as its Connect tab shows
   * them: what each is for, the payload fields to send, and when the last one
   * came (within the project's log retention).
   */
  async connectInfo(caller: Caller, id: number): Promise<AutomationEventInfo[]> {
    const workflow = await this.requireWorkflow(caller, id, "read");
    const { projectId } = workflow;
    const settings = workflow.settings ?? {};
    const [nodes, edges] = await Promise.all([this.repos.workflows.getNodes(id), this.repos.workflows.getEdges(id)]);
    const snapshot = { nodes, edges };
    const events = automationEvents(snapshot, settings);
    if (events.length === 0) return [];
    const [stats, emails, definitions] = await Promise.all([
      this.repos.contactEvents.eventStats(projectId, { names: events.map((e) => e.name), limit: events.length }),
      this.emailsOf(projectId, snapshot),
      this.repos.eventDefinitions.findByProject(projectId),
    ]);
    const described = new Map(definitions.map((d) => [d.name, d]));
    const seen = new Map(stats.map((s) => [s.name, s.lastSeenAt]));
    const read = automationEventFields(snapshot, settings, emails);
    return Promise.all(
      events.map(async (e) => {
        const inLog = seen.get(e.name) ?? null;
        // A description keeps the date after the log has dropped the event.
        const lastSeenAt = inLog ?? described.get(e.name)?.lastSeenAt ?? null;
        // Everything the app is to send: what the event is described with, and what this automation reads besides.
        const known = [...new Set([...(described.get(e.name)?.fields ?? []).map((f) => f.name), ...(read.get(e.name) ?? [])])];
        const fields =
          known.length === 0 && inLog
            ? await this.repos.contactEvents.payloadKeys(projectId, e.name, FIELD_SUGGESTION_SAMPLE)
            : known;
        return { ...e, fields, lastSeenAt };
      }),
    );
  }

  /**
   * Field names for the rule builder: the project's contact attributes, and
   * the fields of `eventName`: the described ones, then the payload keys seen.
   * Sampled from the latest rows; a suggestion, not a schema.
   */
  async fieldSuggestions(userId: string, projectId: number, eventName?: string | null): Promise<FieldSuggestions> {
    await this.access.requireProject(userId, projectId, "read");
    const name = eventName && isValidEventName(eventName) ? eventName : null;
    const [contact, seen, definition] = await Promise.all([
      this.repos.contacts.attributeKeys(projectId, FIELD_SUGGESTION_SAMPLE),
      name ? this.repos.contactEvents.payloadKeys(projectId, name, FIELD_SUGGESTION_SAMPLE) : [],
      name ? this.repos.eventDefinitions.findByName(projectId, name) : null,
    ]);
    return { contact, event: [...new Set([...(definition?.fields ?? []).map((f) => f.name), ...seen])] };
  }

  /**
   * The payload fields the project's automations read from an event (rules,
   * delays, texts, the emails they send), in drafts and live versions, sorted.
   */
  async eventFieldsRead(caller: Caller, projectId: number, eventName: string): Promise<string[]> {
    await this.access.requireProject(caller, projectId, "read");
    const fields = new Set<string>();
    for (const { draft, live } of await this.repos.workflows.findStepsByProject(projectId)) {
      for (const { nodes, settings } of live ? [live, draft] : [draft]) {
        const snapshot = { nodes, edges: [] };
        // Reading the emails is the slow part: only for automations that use the event.
        if (!automationEvents(snapshot, settings).some((e) => e.name === eventName)) continue;
        const read = automationEventFields(snapshot, settings, await this.emailsOf(projectId, snapshot));
        read.get(eventName)?.forEach((field) => fields.add(field));
      }
    }
    return [...fields].sort();
  }

  async getGraph(
    userId: string,
    id: number,
  ): Promise<{ workflow: Workflow; nodes: WorkflowNode[]; edges: WorkflowEdge[] }> {
    const workflow = await this.requireWorkflow(userId, id, "read");
    const [nodes, edges] = await Promise.all([
      this.repos.workflows.getNodes(id),
      this.repos.workflows.getEdges(id),
    ]);
    return { workflow, nodes, edges };
  }

  /**
   * Validates the builder's graph and stores it. Edges must join nodes of
   * the graph, and an action node may only send a trigger of the workflow's
   * own project: the send path checks that too, but a bad reference should
   * fail at save, where the user can fix it.
   */
  async saveGraph(userId: string, id: number, rawGraph: unknown): Promise<void> {
    const workflow = await this.requireWorkflow(userId, id, "write");
    const snapshot = await this.prepareGraph(workflow, rawGraph);

    // A live workflow's save is a publish (D2): new runs take the new graph at
    // once, runs in flight finish on the version they started on. So it must
    // be complete; an incomplete one can be kept as a draft only after a pause.
    const live = workflow.status === "ACTIVE";
    if (live) {
      this.requireLaunchable(snapshot, workflow.settings, "Pause the automation to save an incomplete draft.", await this.channelReasons(workflow.projectId, snapshot));
    }

    await this.repos.workflows.saveGraph(id, snapshot.nodes, snapshot.edges);
    let version: number | undefined;
    if (live) version = (await this.publishIfChanged(workflow, snapshot))?.version;
    await this.audit(userId, "graph_saved", workflow, {
      nodes: snapshot.nodes.length,
      edges: snapshot.edges.length,
      ...(version !== undefined ? { version } : {}),
    });
  }

  /**
   * The builder's graph checked and ready to store, as a version keeps it:
   * node types, trigger event names, step options, email steps sending
   * triggers of the workflow's own project, header values sealed.
   */
  private async prepareGraph(
    workflow: Pick<Workflow, "id" | "projectId">,
    rawGraph: unknown,
  ): Promise<WorkflowGraphSnapshot> {
    const id = workflow.id;
    const graph = parseInput(WorkflowGraphSchema, rawGraph);

    const nodeIds = new Set(graph.nodes.map((n) => n.id));
    if (nodeIds.size !== graph.nodes.length) {
      throw new ValidationError("Node ids must be unique");
    }
    for (const edge of graph.edges) {
      if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
        throw new ValidationError(`Edge ${edge.id} connects a node that is not in the graph`);
      }
    }

    for (const node of graph.nodes) {
      if (!(WORKFLOW_NODE_TYPES as readonly string[]).includes(node.type)) {
        throw new FormValidationError({ [node.id]: [`Unknown step type "${node.type}"`] });
      }
    }

    // A draft may have no event yet; a name it does have must be one the API accepts.
    for (const node of graph.nodes) {
      if (node.type !== "trigger") continue;
      const event = node.data.event;
      if (event !== undefined && event !== "" && (typeof event !== "string" || !isValidEventName(event))) {
        throw new FormValidationError({ [node.id]: ["Event name: lowercase letters, digits and _ . : -"] });
      }
      if (node.data.tag !== undefined && typeof node.data.tag !== "string") {
        throw new FormValidationError({ [node.id]: ["Tag must be text"] });
      }
      const problem = triggerProviderProblem(node.data);
      if (problem) throw new FormValidationError({ [node.id]: [problem] });
    }

    for (const node of graph.nodes) {
      if (node.type === "condition" && node.data.mode !== undefined && node.data.mode !== "api" && node.data.mode !== "rules") {
        throw new FormValidationError({ [node.id]: ['A Condition decides by "rules" or "api"'] });
      }
      if (node.type === "delay" && node.data.mode !== undefined && node.data.mode !== "for" && node.data.mode !== "until") {
        throw new FormValidationError({ [node.id]: ['A Wait is "for" a time or "until" a date'] });
      }
    }

    for (const node of graph.nodes) {
      const onError = node.data.onError;
      if (onError !== undefined && onError !== "fail" && onError !== "continue") {
        throw new FormValidationError({ [node.id]: ['"If this step fails" must be "fail" or "continue"'] });
      }
    }

    for (const node of graph.nodes) {
      // A Send email step's trigger, and every A/B test variant's: each must be this workspace's.
      const campaignIds =
        node.type === "action"
          ? [actionCampaignId(node)]
          : node.type === "ab_test"
            ? abVariants(node.data).map(abVariantTriggerId)
            : [];
      for (const campaignId of campaignIds) {
        if (campaignId === null) continue;
        const campaign = await this.repos.campaigns.findById(campaignId);
        if (!campaign || campaign.projectId !== workflow.projectId) {
          throw new FormValidationError({ [node.id]: ["Trigger not found in this workspace"] });
        }
      }
    }

    if (segmentIdsOf(graph.nodes).length > 0) {
      const known = new Set((await this.repos.segments.findByProject(workflow.projectId)).map((s) => s.id));
      for (const node of graph.nodes) {
        if (segmentIdsOf([node]).some((segmentId) => !known.has(segmentId))) {
          throw new FormValidationError({ [node.id]: ["Segment not found in this workspace"] });
        }
      }
    }

    const hasSecrets = (n: GraphNode) =>
      (n.type === "http_request" && n.data.headers !== undefined) || secretStepOf(n.type) !== null;
    if (graph.nodes.some(hasSecrets)) {
      const stored = new Map((await this.repos.workflows.getNodes(id)).map((n) => [n.id, n]));
      for (const node of graph.nodes) {
        const kind = secretStepOf(node.type);
        if (kind) {
          const before = stored.get(node.id)?.data?.[kind.sealedField];
          node.data = await this.sealStepSecret(node.id, node.type, node.data, typeof before === "string" ? before : undefined);
          continue;
        }
        if (node.type !== "http_request" || node.data.headers === undefined) continue;
        const before = stored.get(node.id)?.data?.headers;
        node.data = {
          ...node.data,
          headers: await this.sealHeaders(node.id, node.data.headers, Array.isArray(before) ? before : []),
        };
      }
    }

    const snapshot: WorkflowGraphSnapshot = {
      nodes: graph.nodes.map((n) => ({
        id: n.id,
        type: n.type,
        data: n.data,
      })),
      edges: graph.edges.map((e) => ({
        id: e.id,
        sourceNodeId: e.source,
        targetNodeId: e.target,
        sourceHandle: e.sourceHandle ?? null,
      })),
    };
    return snapshot;
  }

  /**
   * A chat step's data as stored (the webhook URL of Slack, Discord, Teams,
   * the bot token of Telegram): the clear secret the builder or the API
   * sends is checked and sealed into the sealed field; a sealed value sent
   * back is kept as is. The clear secret is never stored or sent back. One
   * equal to the stored one keeps its token, as a header value does, so
   * saving the same graph again is not a change.
   */
  private async sealStepSecret(
    nodeId: string,
    type: string,
    data: Record<string, any>,
    stored: string | undefined,
  ): Promise<Record<string, any>> {
    const kind = secretStepOf(type)!;
    const { [kind.clearField]: clear, ...rest } = data;
    if (clear !== undefined && typeof clear !== "string") {
      throw new FormValidationError({ [nodeId]: [`A ${kind.label}'s ${kind.secretName} must be text`] });
    }
    if (rest[kind.sealedField] !== undefined && typeof rest[kind.sealedField] !== "string") {
      throw new FormValidationError({ [nodeId]: [`A ${kind.label}'s stored ${kind.secretName} is malformed`] });
    }
    const secret = (clear as string | undefined)?.trim() ?? "";
    // Nothing typed: the stored secret (if the client sent it back) stays.
    if (secret === "") return rest;
    if (!kind.isValid(secret)) {
      throw new FormValidationError({ [nodeId]: [`A ${kind.label}'s ${kind.secretName} ${kind.rule}`] });
    }
    const same = stored !== undefined && (await this.repos.workflows.openSecret(stored)) === secret;
    return { ...rest, [kind.sealedField]: same ? stored : await this.repos.workflows.sealSecret(secret) };
  }

  /**
   * An HTTP request step's headers as stored: a `value` the builder sends
   * (new or edited) is sealed into `sealed`; a `sealed` it sends back is kept
   * as is. No clear value is ever stored or sent back to the client. A
   * value equal to the one stored under the same name keeps its token, so
   * saving the same graph again (the editor still holds the clear value it
   * sent) is not a change and a live workflow publishes no new version.
   */
  private async sealHeaders(nodeId: string, raw: unknown, stored: HttpStepHeader[]): Promise<HttpStepHeader[]> {
    if (!Array.isArray(raw)) throw new FormValidationError({ [nodeId]: ["HTTP request headers are malformed"] });
    const headers: HttpStepHeader[] = [];
    for (const item of raw) {
      const header = item as HttpStepHeader | null;
      if (!header || typeof header.name !== "string") {
        throw new FormValidationError({ [nodeId]: ["An HTTP request header has no name"] });
      }
      const name = header.name.trim();
      if (name === "") continue;
      if (typeof header.value === "string") {
        const previous = stored.find((h) => h.name === name && typeof h.sealed === "string")?.sealed;
        const same = previous !== undefined && (await this.repos.workflows.openSecret(previous)) === header.value;
        headers.push({ name, sealed: same ? previous : await this.repos.workflows.sealSecret(header.value) });
      } else if (typeof header.sealed === "string") {
        headers.push({ name, sealed: header.sealed });
      } else {
        // No value yet (an imported step): kept by name; going live asks for it.
        headers.push({ name });
      }
    }
    return headers;
  }

  /** `NotPublishableError` with every reason when the graph or the settings cannot run. */
  private requireLaunchable(
    graph: WorkflowGraphSnapshot,
    settings: WorkflowSettings | undefined,
    message: string,
    /** What the workspace lacks for the graph's channels (`channelReasons`). */
    channelReasons: string[] = [],
  ): void {
    const check = validateWorkflowGraph(
      graph.nodes,
      graph.edges.map((e) => ({ source: e.sourceNodeId, target: e.targetNodeId, sourceHandle: e.sourceHandle })),
    );
    const reasons = [...(check.valid ? [] : check.reasons), ...validateWorkflowSettings(settings), ...channelReasons];
    if (reasons.length > 0) throw new NotPublishableError(message, reasons);
  }

  /** Why the workspace cannot run the graph's channel steps (`channelSetupReasons`). */
  private async channelReasons(projectId: number, graph: WorkflowGraphSnapshot): Promise<string[]> {
    if (!graph.nodes.some((n) => n.type === "send_sms")) return [];
    return channelSetupReasons(await this.repos.projects.findById(projectId), graph.nodes);
  }

  /**
   * Why the host would refuse the graph's emails: the workspace cannot send
   * yet, or an email's own sender is off its verified domains. Checked when
   * going live only: a live automation stays editable if a domain is lost.
   */
  private async senderReasons(projectId: number, graph: WorkflowGraphSnapshot): Promise<string[]> {
    if (!this.senders) return [];
    const triggerIds = new Set<number>();
    for (const node of graph.nodes) {
      const ids =
        node.type === "action"
          ? [actionCampaignId(node as GraphNode)]
          : node.type === "ab_test"
            ? abVariants(node.data).map(abVariantTriggerId)
            : [];
      for (const id of ids) if (id !== null) triggerIds.add(id);
    }
    if (triggerIds.size === 0) return [];

    const domains = await this.senders.verifiedDomains(projectId);
    if (domains === null) return [];
    if (domains.length === 0) {
      return ["This workspace cannot send emails yet: add and verify your sending domain on the Domains page."];
    }
    const project = await this.repos.projects.findById(projectId);
    if (!project?.providerId) {
      return ["This workspace cannot send emails yet: your domain is verified and waits for our review. Test runs work meanwhile."];
    }
    const emails = await Promise.all([...triggerIds].map((id) => this.repos.campaigns.findById(id)));
    return emails.flatMap((email) =>
      email?.projectId === projectId && email.fromEmail && !domains.includes(senderDomainOf(email.fromEmail) ?? "")
        ? [`The email "${email.name}" is sent from ${email.fromEmail}, which is not on your verified domain (${domains.join(", ")}). Change it in the email's sender settings.`]
        : [],
    );
  }

  /**
   * Publishes the graph and the workflow's settings as the next version,
   * unless both equal the active one (a pause and resume, or a save without
   * changes, makes no version).
   */
  private async publishIfChanged(workflow: Workflow, graph: WorkflowGraphSnapshot) {
    const settings = workflow.settings ?? {};
    const active = workflow.activeVersionId ? await this.repos.workflows.getVersion(workflow.activeVersionId) : null;
    if (active && sameGraph(active.graph, graph) && sameValue(active.settings, settings)) return null;
    const version = await this.repos.workflows.publishVersion(workflow.id, graph, settings);
    if (startsOnStopped(graph) && !(active && startsOnStopped(active.graph))) {
      await this.repos.workflows.markStoppedChecked(workflow.id, new Date());
    }
    return version;
  }

  /** The live graph of a workflow, as a version stores it. */
  private async liveGraph(id: number): Promise<WorkflowGraphSnapshot> {
    const [nodes, edges] = await Promise.all([this.repos.workflows.getNodes(id), this.repos.workflows.getEdges(id)]);
    return {
      nodes: nodes.map(({ id: nodeId, type, data }) => ({ id: nodeId, type, data })),
      edges: edges.map(({ id: edgeId, sourceNodeId, targetNodeId, sourceHandle }) => ({
        id: edgeId,
        sourceNodeId,
        targetNodeId,
        sourceHandle: sourceHandle ?? null,
      })),
    };
  }

  /**
   * Stores the workflow's settings (goal, entry rules, kind). On a live
   * workflow this publishes a new version with the saved graph, like a
   * graph save (D2): new runs follow the new settings, runs in progress keep
   * theirs.
   */
  async updateSettings(userId: string, id: number, rawSettings: unknown): Promise<WorkflowSettings> {
    const workflow = await this.requireWorkflow(userId, id, "write");
    const settings = parseInput(WorkflowSettingsSchema, rawSettings) as WorkflowSettings;
    const problems = validateWorkflowSettings(settings);
    if (problems.length > 0) throw new ValidationError("These settings cannot be saved.", { reasons: problems });

    let version: number | undefined;
    if (workflow.status === "ACTIVE") {
      const graph = await this.liveGraph(id);
      this.requireLaunchable(
        graph,
        settings,
        "These settings cannot be saved on a live automation.",
        await this.channelReasons(workflow.projectId, graph),
      );
      await this.repos.workflows.update(id, { settings });
      version = (await this.publishIfChanged({ ...workflow, settings }, graph))?.version;
    } else {
      await this.repos.workflows.update(id, { settings });
    }
    await this.audit(userId, "settings_saved", workflow, version !== undefined ? { version } : undefined);
    return settings;
  }

  /**
   * Going live checks the saved graph with the builder's own rules, so a
   * broken flow cannot be activated from the list or by a direct call. A
   * failure is a `ValidationError` whose `details.reasons` lists every problem.
   */
  async setStatus(caller: Caller, id: number, status: WorkflowStatus): Promise<Workflow> {
    const workflow = await this.requireWorkflow(caller, id, "write");
    if (status === "ACTIVE") {
      await this.activate(workflow);
    } else {
      // Pausing keeps the active version: runs in flight go on (D3), new ones do not start.
      await this.repos.workflows.update(id, { status });
    }
    await this.audit(caller, "status_changed", workflow, { from: workflow.status, to: status });
    return { ...workflow, status };
  }

  /** The workflow as an export file (D7, D8): its saved draft and settings. */
  async exportWorkflow(caller: Caller, id: number): Promise<WorkflowExport> {
    return this.exportOf(await this.requireWorkflow(caller, id, "read"));
  }

  /**
   * A new DRAFT workflow from an export, in the user's workspace. An email
   * the user did not map and whose name no trigger here has is left empty
   * ("Choose an email"); header values are entered again (D8).
   */
  async importWorkflow(userId: string, projectId: number, rawInput: unknown): Promise<Workflow> {
    await this.access.requireProject(userId, projectId, "write");
    const workflow = await this.importInto(projectId, rawInput, false);
    await this.audit(userId, "imported", workflow);
    return workflow;
  }

  /**
   * A new DRAFT from an export through the API: like an import, but every
   * email must resolve (by the id in `emails`, or by a trigger with that
   * name); a 400 lists those that do not (D9). With `dryRun` everything is
   * checked and nothing stored: the result is null.
   */
  async createFromApi(
    caller: Caller,
    projectId: number,
    rawInput: unknown,
    { dryRun = false }: { dryRun?: boolean } = {},
  ): Promise<AutomationWriteResult> {
    await this.access.requireProject(caller, projectId, "write");
    const prepared = await this.prepareImport(projectId, rawInput, true);
    await requireBelowCap("automations", () => this.repos.workflows.countByProject(projectId));
    // Before anything is stored, so a failed read leaves nothing behind to retry around.
    const warnings = await this.warningsFor(projectId, prepared);
    if (dryRun) return { workflow: null, warnings };
    const workflow = await this.persistImport(projectId, prepared);
    await this.audit(caller, "imported", workflow);
    return { workflow, warnings };
  }

  /**
   * Replaces a workflow's draft (graph, settings, name) with an export
   * (API v1). Node and edge ids the workflow already has are kept, so step
   * statistics and stored header secrets stay; other ids are new. A live
   * workflow's save is a publish (D2), as in the builder: the new graph must
   * be complete. With `dryRun` nothing is stored: the result is null.
   */
  async replaceFromApi(
    caller: Caller,
    id: number,
    rawInput: unknown,
    { dryRun = false }: { dryRun?: boolean } = {},
  ): Promise<AutomationWriteResult> {
    const workflow = await this.requireWorkflow(caller, id, "write");
    const prepared = await this.prepareImport(workflow.projectId, rawInput, true, workflow.id);
    const live = workflow.status === "ACTIVE";
    if (live) {
      this.requireLaunchable(
        prepared.snapshot,
        prepared.settings,
        "This automation is live: the new draft must be able to run. Pause it to keep an incomplete draft.",
        await this.channelReasons(workflow.projectId, prepared.snapshot),
      );
    }
    const warnings = await this.warningsFor(workflow.projectId, prepared);
    if (dryRun) return { workflow: null, warnings };

    await this.repos.workflows.saveGraph(id, prepared.snapshot.nodes, prepared.snapshot.edges);
    await this.repos.workflows.update(id, {
      name: prepared.name,
      description: prepared.description,
      settings: prepared.settings,
    });
    let version: number | undefined;
    if (live) version = (await this.publishIfChanged({ ...workflow, settings: prepared.settings }, prepared.snapshot))?.version;
    await this.audit(caller, "replaced", workflow, {
      nodes: prepared.snapshot.nodes.length,
      ...(version !== undefined ? { version } : {}),
    });
    return { workflow: (await this.repos.workflows.findById(id)) ?? { ...workflow, name: prepared.name }, warnings };
  }

  /**
   * What is probably wrong with a checked import (see `workflow-warnings.ts`):
   * the event log answers which events and fields came, the email steps'
   * triggers lead to the templates they send.
   */
  private warningsFor(projectId: number, prepared: PreparedImport): Promise<string[]> {
    return this.graphWarnings(projectId, prepared.snapshot, prepared.settings, (nodeId) => prepared.exportIdOf.get(nodeId) ?? nodeId);
  }

  /**
   * The warnings for a saved draft, as the API reads it (`GET /automations/{id}`),
   * so an agent asked to review an automation sees what a write would tell it.
   * The draft's node ids are the export's, so no relabelling.
   */
  async savedWarnings(caller: Caller, id: number): Promise<string[]> {
    const workflow = await this.requireWorkflow(caller, id, "read");
    const [nodes, edges] = await Promise.all([this.repos.workflows.getNodes(id), this.repos.workflows.getEdges(id)]);
    return this.graphWarnings(workflow.projectId, { nodes, edges }, workflow.settings ?? {}, (nodeId) => nodeId);
  }

  private async graphWarnings(
    projectId: number,
    snapshot: WorkflowGraphSnapshot,
    settings: WorkflowSettings,
    label: (nodeId: string) => string,
  ): Promise<string[]> {
    const names = automationEventNames(snapshot, settings);
    const stats = await this.repos.contactEvents.eventStats(projectId, { names, limit: Math.max(names.length, 1) });
    const seenEvents = new Map<string, string[]>(
      await Promise.all(
        stats.map(async (s) => [s.name, await this.repos.contactEvents.payloadKeys(projectId, s.name, FIELD_SUGGESTION_SAMPLE)] as const),
      ),
    );

    const describedEvents = new Map(
      (await this.repos.eventDefinitions.findByProject(projectId)).map((d) => [
        d.name,
        { fields: d.fields.map((f) => f.name), lastSeenAt: d.lastSeenAt },
      ]),
    );

    const emails = await this.emailsOf(projectId, snapshot);

    // Looked up only for an automation that texts: most do not.
    let sms: { hasProvider: boolean; contactsHavePhones: boolean } | undefined;
    if (snapshot.nodes.some((n) => n.type === "send_sms")) {
      const project = await this.repos.projects.findById(projectId);
      sms = {
        hasProvider: !!project?.smsProviderId,
        // A repository that cannot say counts as "has some": no warning on a guess.
        contactsHavePhones: (await this.repos.contacts.anyWithPhone?.(projectId)) ?? true,
      };
    }

    return automationWarnings({
      graph: snapshot,
      settings,
      seenEvents,
      describedEvents,
      emails,
      sms,
      label,
    });
  }

  /** The email steps' triggers and the templates they send, by node id. */
  private async emailsOf(projectId: number, snapshot: WorkflowGraphSnapshot): Promise<Map<string, AutomationEmail>> {
    // A template's design, or for an HTML template (no design) its code, where its tags are.
    const contents = new Map<number, { design: unknown; html: string | null } | undefined>();
    const contentOf = async (templateId: number) => {
      if (!contents.has(templateId)) {
        const template = await this.repos.templates.findById(templateId);
        contents.set(
          templateId,
          template && template.projectId === projectId
            ? { design: template.designJson ?? null, html: template.designJson ? null : template.html }
            : undefined,
        );
      }
      return contents.get(templateId);
    };
    const emails = new Map<string, AutomationEmail>();
    for (const node of snapshot.nodes) {
      if (node.type !== "action") continue;
      const triggerId = actionCampaignId(node as GraphNode);
      if (triggerId === null) continue;
      const trigger = await this.repos.campaigns.findById(triggerId);
      if (!trigger || trigger.projectId !== projectId) continue;
      const ids = [...new Set([trigger.templateId, ...Object.values(trigger.localeTemplates ?? {})])].filter(
        (t): t is number => Number.isInteger(t),
      );
      const templates: AutomationEmail["templates"] = [];
      for (const templateId of ids) {
        const content = await contentOf(templateId);
        if (content !== undefined) templates.push({ id: templateId, ...content });
      }
      emails.set(node.id, { triggerId, triggerName: trigger.name, templates });
    }
    return emails;
  }

  /** Going live through the API, with the builder's checks. */
  publish(caller: Caller, id: number): Promise<Workflow> {
    return this.setStatus(caller, id, "ACTIVE");
  }

  /** Pausing through the API: only a live workflow; runs in flight go on (D3). */
  async pause(caller: Caller, id: number): Promise<Workflow> {
    const workflow = await this.requireWorkflow(caller, id, "write");
    if (workflow.status !== "ACTIVE") {
      throw new ValidationError(
        `Only a live automation can be paused; this one is ${workflow.status}.`,
        undefined,
        "Nothing to do: it starts no runs now.",
      );
    }
    return this.setStatus(caller, id, "PAUSED");
  }

  /**
   * A new DRAFT from a gallery template (D10): its graph and settings, email
   * steps matched to triggers of this workspace with the same name, the
   * others left to choose.
   */
  async createFromTemplate(userId: string, projectId: number, rawInput: unknown): Promise<Workflow> {
    await this.access.requireProject(userId, projectId, "write");
    const input = parseInput(FromTemplateSchema, rawInput);
    const template = findWorkflowTemplate(input.templateId);
    if (!template) throw new NotFoundError("Template");
    const workflow = await this.importInto(projectId, { workflow: template.workflow, name: input.name }, false);
    await this.audit(userId, "created", workflow, { template: template.id });
    return workflow;
  }

  private async exportOf(workflow: Workflow): Promise<WorkflowExport> {
    const [graph, campaigns] = await Promise.all([
      this.liveGraph(workflow.id),
      this.repos.campaigns.findByProject(workflow.projectId),
    ]);
    const names = new Map(campaigns.map((c) => [c.id, c.name]));
    const segments =
      segmentIdsOf(graph.nodes).length > 0 ? new Map((await this.repos.segments.findByProject(workflow.projectId)).map((s) => [s.id, s.name])) : null;
    return buildWorkflowExport(
      workflow,
      graph,
      (id) => names.get(id) ?? null,
      (id) => segments?.get(id) ?? null,
    );
  }

  private async importInto(projectId: number, rawInput: unknown, strict: boolean): Promise<Workflow> {
    return this.persistImport(projectId, await this.prepareImport(projectId, rawInput, strict));
  }

  /** A new DRAFT from a checked import. */
  private async persistImport(projectId: number, prepared: PreparedImport): Promise<Workflow> {
    const workflow = await this.repos.workflows.create({
      projectId,
      name: prepared.name,
      description: prepared.description,
      status: "DRAFT",
      settings: prepared.settings,
    });
    await this.repos.workflows.saveGraph(workflow.id, prepared.snapshot.nodes, prepared.snapshot.edges);
    return workflow;
  }

  /**
   * An export checked and turned into a graph for `projectId`, storing
   * nothing. With `intoWorkflowId`, the graph replaces that workflow's draft:
   * ids it already has are kept, and a header the export names without a
   * value keeps the secret stored for it.
   */
  private async prepareImport(
    projectId: number,
    rawInput: unknown,
    strict: boolean,
    intoWorkflowId?: number,
  ): Promise<PreparedImport> {
    const input = parseInput(ImportWorkflowSchema, rawInput);
    const parsed = parseWorkflowExport(input.workflow);
    if (!parsed.success) throw new ValidationError(parsed.error);
    const exp = parsed.data;

    const settings = parseInput(WorkflowSettingsSchema, exp.settings) as WorkflowSettings;
    const problems = validateWorkflowSettings(settings);
    if (problems.length > 0) throw new ValidationError("The export's settings cannot be used.", { reasons: problems });

    // Emails: the id the caller chose, else a trigger of this workspace with that name.
    const triggers = (await this.repos.campaigns.findByProject(projectId)).filter((c) => c.type === "TRIGGERED");
    const emails = new Map<string, number | null>();
    const missing: string[] = [];
    for (const ref of exportEmailRefs(exp)) {
      if (ref in input.emails) {
        const chosen = input.emails[ref];
        if (chosen !== null && !triggers.some((t) => t.id === chosen)) {
          throw new ValidationError(`Trigger ${chosen} not found in this workspace`);
        }
        emails.set(ref, chosen);
        continue;
      }
      const byName = triggers.find((t) => t.name === ref) ?? triggers.find((t) => t.name.toLowerCase() === ref.toLowerCase());
      if (byName) emails.set(ref, byName.id);
      else if (strict) missing.push(ref);
      else emails.set(ref, null);
    }
    if (missing.length > 0) {
      throw new ValidationError("Some emails of the automation have no trigger in this workspace.", {
        reasons: missing.map((name) => `No trigger named "${name}"`),
      });
    }

    // Segments by name, as emails.
    const segmentRefs = exportSegmentRefs(exp);
    const segments = new Map(
      segmentRefs.length > 0 ? (await this.repos.segments.findByProject(projectId)).map((s) => [s.name, s.id] as const) : [],
    );
    const noSegment = strict ? segmentRefs.filter((name) => !segments.has(name)) : [];
    if (noSegment.length > 0) {
      throw new ValidationError("Some segments of the automation are not in this workspace.", {
        reasons: noSegment.map((name) => `No segment named "${name}"`),
      });
    }

    // Node and edge ids are unique across the instance, so an export's own
    // ids are only kept for the records the workflow already has.
    const storedNodes = intoWorkflowId !== undefined ? await this.repos.workflows.getNodes(intoWorkflowId) : [];
    const storedEdges = intoWorkflowId !== undefined ? await this.repos.workflows.getEdges(intoWorkflowId) : [];
    const keep = new Set([...storedNodes.map((n) => n.id), ...storedEdges.map((e) => e.id)]);
    const exportIdOf = new Map<string, string>();
    const graph = instantiateWorkflowExport(exp, emails, (exportId) => {
      const id = keep.has(exportId) ? exportId : newNodeId();
      exportIdOf.set(id, exportId);
      return id;
    }, segments);

    // The export carries header names only: a header of a kept step keeps its secret.
    const storedById = new Map(storedNodes.map((n) => [n.id, n]));
    for (const node of graph.nodes) {
      // The same for a kept chat step's webhook URL or bot token, unless the import brings a new one.
      const secretKind = secretStepOf(node.type);
      if (secretKind) {
        const sealed = storedById.get(node.id)?.data?.[secretKind.sealedField];
        const clear = node.data[secretKind.clearField];
        const typed = typeof clear === "string" && clear.trim() !== "";
        if (typeof sealed === "string" && !typed) node.data = { ...node.data, [secretKind.sealedField]: sealed };
        continue;
      }
      if (node.type !== "http_request" || !Array.isArray(node.data.headers)) continue;
      const before = storedById.get(node.id)?.data?.headers;
      if (!Array.isArray(before)) continue;
      node.data = {
        ...node.data,
        headers: (node.data.headers as HttpStepHeader[]).map((h) => {
          const sealed = (before as HttpStepHeader[]).find((b) => b.name === h.name && typeof b.sealed === "string")?.sealed;
          return h.value === undefined && h.sealed === undefined && sealed ? { ...h, sealed } : h;
        }),
      };
    }

    // Checked before anything is stored, so a bad file leaves nothing behind.
    // A step's error is reported by its id in the export, not the new one.
    let snapshot: WorkflowGraphSnapshot;
    try {
      snapshot = await this.prepareGraph({ id: intoWorkflowId ?? 0, projectId }, graph);
    } catch (error) {
      if (!(error instanceof FormValidationError)) throw error;
      const fieldErrors = Object.fromEntries(
        Object.entries(error.fieldErrors).map(([key, messages]) => [
          exportIdOf.has(key) ? `nodes.${exportIdOf.get(key)}` : key,
          messages,
        ]),
      );
      throw new FormValidationError(fieldErrors, error.formErrors, error.message);
    }

    return {
      name: input.name ?? exp.name,
      description: exp.description ?? null,
      settings,
      snapshot,
      exportIdOf,
    };
  }

  /** Going live: the saved graph and settings must pass the builder's rules; publishes the version first. */
  private async activate(workflow: Workflow): Promise<void> {
    const graph = await this.liveGraph(workflow.id);
    this.requireLaunchable(
      graph,
      workflow.settings,
      "This automation cannot go live yet.",
      [...(await this.channelReasons(workflow.projectId, graph)), ...(await this.senderReasons(workflow.projectId, graph))],
    );
    // The version first: an ACTIVE workflow always has one to start runs on.
    await this.publishIfChanged(workflow, graph);
    // Who stopped while it was a draft or paused is not caught up with.
    if (workflow.status !== "ACTIVE" && startsOnStopped(graph)) await this.repos.workflows.markStoppedChecked(workflow.id, new Date());
    await this.repos.workflows.update(workflow.id, { status: "ACTIVE" });
  }

  async delete(userId: string, id: number): Promise<Workflow> {
    const workflow = await this.requireWorkflow(userId, id, "write");
    await this.repos.workflows.delete(id);
    await this.audit(userId, "deleted", workflow);
    return workflow;
  }

  private audit(caller: Caller, verb: string, workflow: Workflow, details?: Record<string, unknown>) {
    return this.hooks.audit({
      actor: auditActor(caller),
      action: `workflow.${verb}`,
      target: { type: "workflow", id: workflow.id, projectId: workflow.projectId },
      details,
    });
  }
}

/** An export checked and ready to store as a workflow's draft. */
interface PreparedImport {
  name: string;
  description: string | null;
  settings: WorkflowSettings;
  snapshot: WorkflowGraphSnapshot;
  /** The export's id of each node and edge of `snapshot`: warnings name steps as the caller did. */
  exportIdOf: Map<string, string>;
}

/** A node or edge id for an imported graph (ids are unique per instance). */
export function newNodeId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 21);
}

/** Equal values, object keys in any order. */
const sameValue = sameJson;

/** Equal graphs: same nodes (id, type, data) and edges, in any order. */
function sameGraph(a: WorkflowGraphSnapshot, b: WorkflowGraphSnapshot): boolean {
  const key = (g: WorkflowGraphSnapshot) =>
    JSON.stringify({
      nodes: [...g.nodes]
        .sort((x, y) => x.id.localeCompare(y.id))
        .map((n) => [n.id, n.type, canonical(n.data)]),
      edges: [...g.edges]
        .sort((x, y) => x.id.localeCompare(y.id))
        .map((e) => [e.id, e.sourceNodeId, e.targetNodeId, e.sourceHandle ?? null]),
    });
  return key(a) === key(b);
}
