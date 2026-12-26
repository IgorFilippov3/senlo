// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import { AccessGuard } from "../access";
import { ServiceHooks } from "../hooks";
import type {
  Workflow,
  WorkflowExecution,
  WorkflowGraphSnapshot,
  WorkflowReport,
  WorkflowReportPeriod,
  WorkflowRunDetail,
  WorkflowRunSummary,
  WorkflowSentMessage,
  WorkflowAbTestReport,
  WorkflowAbTestState,
  RevenueAmount,
  WorkflowAbVariantResult,
  WorkflowRevenue,
} from "../domain";
import { NotFoundError, NotPublishableError, RecipientNotAllowedError, ValidationError } from "../errors";
import { auditActor, isApiCaller, type Caller } from "../caller";
import type {
  ContactRepository,
  IMessageLogRepository,
  IProjectRepository,
  IWorkflowExecutionRepository,
  IWorkflowRepository,
} from "../ports";
import { parseInput } from "../validation";
import type { TestSandbox } from "../ports";
import { MESSAGE_STEP_CHANNELS, validateWorkflowGraph } from "../workflow-graph";
import { abVariants } from "../workflow-ab";
import { validateWorkflowSettings } from "../workflow-settings";
import { channelSetupReasons } from "../sending-setup";
import { isValidEventName } from "../workflow-events";
import type { AutomationService } from "./automationService";
import type { RevenueService } from "./revenueService";

/** Runs a page of the runs list shows at most. */
export const RUNS_PAGE_LIMIT = 100;
/** Runs a contact's automation history shows. */
export const CONTACT_RUNS_LIMIT = 50;

export const ListRunsSchema = z.object({
  status: z.enum(["RUNNING", "COMPLETED", "CANCELLED", "FAILED"]).optional(),
  /** Only this contact's runs. */
  email: z.string().trim().email().optional(),
  includeTests: z.boolean().optional(),
  beforeId: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(RUNS_PAGE_LIMIT).default(50),
});

const ContactEmailSchema = z.string().trim().min(1, "Email is required").email();

export const TestRunSchema = z.object({
  /** The contact the test run is for: an existing contact, or a test recipient's address (a contact is then created). */
  email: z.string().trim().min(1, "Email is required").email(),
  /** The sample trigger event's payload (`{{event.*}}`). */
  payload: z.record(z.unknown()).default({}),
});

/** Longest period an automation report covers. */
export const REPORT_MAX_DAYS = 365;
/** Longest period an hourly chart covers; past it the chart is daily. */
export const REPORT_MAX_HOURLY_DAYS = 7;
/** Messages a page of an automation's send log shows at most. */
export const SENT_PAGE_LIMIT = 100;

const DAY_MS = 24 * 60 * 60 * 1000;

const EMPTY_MESSAGE_TOTALS: WorkflowReport["messages"] = {
  sent: 0,
  delivered: 0,
  bounced: 0,
  complained: 0,
  failed: 0,
  opened: 0,
  clicked: 0,
  uniqueOpened: 0,
  uniqueClicked: 0,
  unsubscribed: 0,
};

const NO_REVENUE: WorkflowRevenue = { amounts: [], testMode: false, connected: false };

const REPORT_CHANNELS = [...new Set(Object.values(MESSAGE_STEP_CHANNELS))] as [string, ...string[]];

export const ReportPeriodSchema = z.object({
  days: z.coerce.number().int().min(1).max(REPORT_MAX_DAYS).default(30),
  interval: z.enum(["hour", "day"]).default("day"),
  /** Only the messages of steps on this channel. */
  channel: z.enum(REPORT_CHANNELS).nullish(),
});

export const SentLogSchema = z.object({
  channel: z.enum(["email", "sms"]).optional(),
  limit: z.coerce.number().int().min(1).max(SENT_PAGE_LIMIT).default(50),
  /** The previous page's `nextCursor`. */
  cursor: z.string().trim().min(1).optional(),
});

export const SelectAbWinnerSchema = z.object({
  /** The A/B test step. */
  nodeId: z.string().trim().min(1),
  /** The winning variant, or null to go back to splitting. */
  winner: z.string().trim().min(1).nullable(),
});

/** `<sentAt ISO>~<channel>~<id>`: where the next page of a send log starts. */
function sentCursor(message: WorkflowSentMessage): string {
  return `${message.sentAt.toISOString()}~${message.channel}~${message.id}`;
}

function parseSentCursor(cursor: string): { sentAt: Date; channel: "email" | "sms"; id: number } {
  const [at, channel, id] = cursor.split("~");
  const sentAt = new Date(at ?? "");
  const n = Number(id);
  if (Number.isNaN(sentAt.getTime()) || (channel !== "email" && channel !== "sms") || !Number.isInteger(n)) {
    throw new ValidationError("Invalid cursor", { fieldErrors: { cursor: ["Invalid cursor"] } });
  }
  return { sentAt, channel, id: n };
}

export interface AutomationRunsRepositories {
  workflows: IWorkflowRepository;
  executions: IWorkflowExecutionRepository;
  contacts: Pick<ContactRepository, "findById" | "findByEmail" | "upsert">;
  projects: Pick<IProjectRepository, "findById">;
  /** The run's SMS for its timeline; without it the timeline lists none. */
  messageLogs?: Pick<IMessageLogRepository, "listByExecution">;
}

/**
 * Runs as people look at them (the run timeline): a workflow's runs, one run
 * with its steps, a contact's automation history, cancelling a run, and test
 * runs of the draft. Every call checks access to the workflow's project.
 */
export class AutomationRunsService {
  private readonly access: AccessGuard;

  constructor(
    private readonly repos: AutomationRunsRepositories,
    private readonly automation: Pick<AutomationService, "cancelRun" | "startTestRun">,
    access?: AccessGuard,
    private readonly hooks: ServiceHooks = ServiceHooks.none,
    /** A workspace with no provider tests through the host's sandbox (managed); see `testContact`. */
    private readonly sandbox?: TestSandbox,
    /** What the automation's emails earned; without it the reports have none. */
    private readonly revenue: Pick<RevenueService, "ofAutomation" | "ofVariants"> | null = null,
  ) {
    this.access = access ?? new AccessGuard(repos.projects);
  }

  private async requireWorkflow(caller: Caller, id: number, action: "read" | "write"): Promise<Workflow> {
    return this.access.requireInProject(caller, await this.repos.workflows.findById(id), "Workflow", action);
  }

  /** The run and its workflow, if the caller may access the workflow's project. */
  private async requireRun(
    caller: Caller,
    runId: number,
    action: "read" | "write",
  ): Promise<{ run: WorkflowExecution; workflow: Workflow }> {
    const run = await this.repos.executions.findById(runId);
    if (!run) throw new NotFoundError("Run");
    const workflow = await this.requireWorkflow(caller, run.workflowId, action);
    return { run, workflow };
  }

  /** The workflow's runs, newest first; `nextBeforeId` asks for the next page. */
  async listRuns(
    userId: string,
    workflowId: number,
    rawFilter: unknown,
  ): Promise<{ runs: WorkflowRunSummary[]; nextBeforeId: number | null }> {
    const workflow = await this.requireWorkflow(userId, workflowId, "read");
    const filter = parseInput(ListRunsSchema, rawFilter ?? {});
    let contactId: number | undefined;
    if (filter.email) {
      const contact = await this.repos.contacts.findByEmail(workflow.projectId, filter.email);
      if (!contact) return { runs: [], nextBeforeId: null };
      contactId = contact.id;
    }
    const runs = await this.repos.executions.listRuns(workflowId, {
      status: filter.status,
      contactId,
      includeTests: filter.includeTests,
      beforeId: filter.beforeId,
      limit: filter.limit,
    });
    return { runs, nextBeforeId: runs.length === filter.limit ? runs[runs.length - 1].id : null };
  }

  /**
   * The automation's numbers over the last `days` days (test runs left
   * out): runs by outcome, steps by status, and the chart of runs started,
   * messages sent and goals reached, and what the emails earned. An hourly
   * chart longer than a week is daily.
   */
  async report(caller: Caller, workflowId: number, rawPeriod: unknown): Promise<WorkflowReport> {
    const workflow = await this.requireWorkflow(caller, workflowId, "read");
    const input = parseInput(ReportPeriodSchema, rawPeriod ?? {});
    const period: WorkflowReportPeriod = {
      days: input.days,
      interval: input.interval === "hour" && input.days <= REPORT_MAX_HOURLY_DAYS ? "hour" : "day",
      ...(input.channel ? { channel: input.channel } : {}),
    };
    const channel = input.channel ?? null;
    const stepTypes = Object.entries(MESSAGE_STEP_CHANNELS)
      .filter(([, c]) => !channel || c === channel)
      .map(([type]) => type);
    const since = new Date(Date.now() - period.days * DAY_MS);
    const [runs, steps, series, messages, revenue] = await Promise.all([
      this.repos.executions.getRunStats(workflowId, since),
      this.repos.executions.getNodeStats(workflowId, since),
      this.repos.executions.getReportSeries(workflowId, period, stepTypes, { engagement: !channel || channel === "email" }),
      this.repos.executions.getMessageStats(workflowId, since.toISOString().slice(0, 10)),
      this.revenue?.ofAutomation(workflow, since),
    ]);

    // Each sending step gets what became of its messages; a step with
    // counters but no pass in the period (an open of an older email) too.
    // Every step keeps its counters (the canvas and Messages show them
    // all); only the totals follow the channel.
    const nodes = new Map(steps.map((n) => [n.nodeId, { ...n }]));
    const totals = { ...EMPTY_MESSAGE_TOTALS };
    for (const { nodeId, ...stats } of messages) {
      const node = nodes.get(nodeId) ?? { nodeId, total: 0, active: 0, completed: 0, failed: 0, skipped: 0 };
      nodes.set(nodeId, { ...node, messages: stats });
      if (channel && stats.channel !== channel) continue;
      for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += stats[key];
    }
    for (const [nodeId, amounts] of revenue?.byStep ?? []) {
      const node = nodes.get(nodeId) ?? { nodeId, total: 0, active: 0, completed: 0, failed: 0, skipped: 0 };
      nodes.set(nodeId, { ...node, revenue: amounts });
    }

    return {
      period,
      runs,
      nodes: [...nodes.values()],
      series,
      sent: series.reduce((sum, point) => sum + point.sent, 0),
      messages: totals,
      // Only clicks in emails are tracked.
      revenue: channel && channel !== "email" ? null : (revenue?.total ?? NO_REVENUE),
    };
  }

  /**
   * What the automation's real runs sent, email and SMS, newest first; pass
   * `nextCursor` back as `cursor` for the next page. Covers what the
   * workspace's log retention keeps.
   */
  async sentMessages(
    caller: Caller,
    workflowId: number,
    rawFilter: unknown,
  ): Promise<{ items: WorkflowSentMessage[]; nextCursor: string | null }> {
    await this.requireWorkflow(caller, workflowId, "read");
    const filter = parseInput(SentLogSchema, rawFilter ?? {});
    const items = await this.repos.executions.listSentMessages(workflowId, {
      channel: filter.channel,
      limit: filter.limit,
      after: filter.cursor ? parseSentCursor(filter.cursor) : undefined,
    });
    return { items, nextCursor: items.length === filter.limit ? sentCursor(items[items.length - 1]) : null };
  }

  /** One run with the steps of its current pass, its context and the graph it runs on. */
  async getRun(caller: Caller, runId: number): Promise<WorkflowRunDetail> {
    const { run, workflow } = await this.requireRun(caller, runId, "read");
    const generation = run.generation ?? 0;
    const [steps, version, contact, messages] = await Promise.all([
      this.repos.executions.getStepExecutions(run.id, generation),
      run.versionId ? this.repos.workflows.getVersion(run.versionId) : Promise.resolve(null),
      this.repos.contacts.findById(run.contactId),
      this.repos.messageLogs?.listByExecution(run.id),
    ]);
    return {
      run: {
        id: run.id,
        workflowId: run.workflowId,
        workflowName: workflow.name,
        contactId: run.contactId,
        contactEmail: contact?.email ?? null,
        status: run.status,
        exitReason: run.exitReason ?? null,
        currentNodeId: run.currentNodeId,
        isTest: run.isTest ?? false,
        versionId: run.versionId,
        startedAt: run.startedAt,
        completedAt: run.completedAt ?? null,
        context: run.context,
        wakeAt: run.wakeAt ?? null,
        waitingEvent: run.waitingEvent ?? null,
        generation,
      },
      steps,
      graph: version?.graph ?? null,
      // The log row, not the step row, knows what became of the message.
      ...(messages
        ? {
            messages: messages.map((m) => ({
              id: m.id,
              nodeId: m.nodeId ?? null,
              channel: m.channel,
              recipient: m.recipient,
              status: m.status,
              error: m.error ?? null,
              segments: m.segments ?? null,
              sentAt: m.sentAt,
            })),
          }
        : {}),
    };
  }

  /**
   * What the editor's test run dialog starts with: the signed-in user's own
   * address, when a test run may create a contact for it (it is one of the
   * project's test recipients, and of the sandbox's when the workspace tests
   * through it). Null otherwise: the field then starts empty.
   */
  async testRunDefaults(userId: string, workflowId: number): Promise<{ email: string | null }> {
    const workflow = await this.requireWorkflow(userId, workflowId, "read");
    const email = await this.access.userEmail(userId);
    if (!email) return { email: null };
    const project = await this.access.requireProject(userId, workflow.projectId, "read");
    if (!(await this.access.testRecipients(project)).includes(email)) return { email: null };
    if (this.sandbox && !project.providerId) {
      const sandbox = (await this.sandbox.recipients(project)).map((e) => e.trim().toLowerCase());
      if (!sandbox.includes(email)) return { email: null };
    }
    return { email };
  }

  /**
   * The contact a test run is for. A contact the workspace already has may
   * be tested from the editor whatever its address. Otherwise (and always
   * through the API) the address must be a test recipient of the project:
   * a member of the organization in managed, the project owner's address
   * self-hosted. A missing contact is then created, counted like any new
   * contact; no `contact_added` is fired, so no automation starts for it.
   */
  private async testContact(caller: Caller, projectId: number, rawEmail: string) {
    // No provider: the run's emails go through the host's sandbox, so only
    // its recipients, from the UI too. Refused now rather than at the step.
    if (this.sandbox) {
      const project = await this.access.requireProject(caller, projectId, "write");
      if (!project.providerId) {
        const allowed = (await this.sandbox.recipients(project)).map((e) => e.trim().toLowerCase()).filter(Boolean);
        if (!allowed.includes(rawEmail.trim().toLowerCase())) throw new RecipientNotAllowedError(allowed, "sandbox");
      }
    }
    // From the editor, an existing contact is tested as it is (IHO-27).
    if (!isApiCaller(caller)) {
      const known = await this.repos.contacts.findByEmail(projectId, rawEmail);
      if (known) return known;
    }
    const email = rawEmail.trim();
    const project = await this.access.requireProject(caller, projectId, "write");
    const { allowed, scope } = await this.access.testRecipientRule(project);
    if (!allowed.includes(email.toLowerCase())) throw new RecipientNotAllowedError(allowed, scope);

    const existing = await this.repos.contacts.findByEmail(projectId, email);
    if (existing) return existing;
    await this.hooks.requireQuota({ type: "contact.create", projectId });
    const contact = await this.repos.contacts.upsert({ projectId, email });
    await this.hooks.recordUsage({ type: "contact.created", projectId, contactId: contact.id });
    return contact;
  }

  /** Cancels a run in progress; `cancelled: false` when it had already ended. */
  async cancelRun(userId: string, runId: number): Promise<{ cancelled: boolean }> {
    const { run, workflow } = await this.requireRun(userId, runId, "write");
    const cancelled = await this.automation.cancelRun(run.id, "cancelled_user");
    if (cancelled) {
      await this.hooks.audit({
        actor: { userId },
        action: "workflow.run_cancelled",
        target: { type: "workflow", id: workflow.id, projectId: workflow.projectId },
        details: { runId: run.id, contactId: run.contactId },
      });
    }
    return { cancelled };
  }

  /**
   * The automation's A/B tests: every A/B test step of the draft, with its
   * state (started, winner) and each variant's results over the whole test.
   * A variant with no sends yet has zeros.
   */
  async abTests(caller: Caller, workflowId: number): Promise<WorkflowAbTestReport[]> {
    const workflow = await this.requireWorkflow(caller, workflowId, "read");
    const nodes = (await this.repos.workflows.getNodes(workflowId)).filter((n) => n.type === "ab_test");
    if (nodes.length === 0) return [];
    const [states, results, revenue] = await Promise.all([
      this.repos.executions.listAbTests(workflowId),
      this.repos.executions.getAbVariantResults(workflowId),
      this.revenue?.ofVariants(workflow),
    ]);
    return nodes.map((node) => ({
      nodeId: node.id,
      state: states.find((s) => s.nodeId === node.id) ?? null,
      variants: abVariants(node.data).map((variant): WorkflowAbVariantResult & { revenue: RevenueAmount[] } => {
        const earned = revenue?.get(node.id)?.get(variant.id) ?? [];
        const found = results.find((r) => r.nodeId === node.id && r.id === variant.id);
        if (found) {
          const { nodeId: _nodeId, ...result } = found;
          return { ...result, revenue: earned };
        }
        return {
          id: variant.id, entered: 0, converted: 0, sent: 0, delivered: 0, uniqueOpened: 0, uniqueClicked: 0, unsubscribed: 0, revenue: earned,
        };
      }),
    }));
  }

  /**
   * Picks the A/B test's winner (null puts the test back to splitting):
   * every contact who reaches the step from now on gets it. Kept outside the
   * graph, so nothing is published; runs past the step keep their variant.
   */
  async selectAbWinner(caller: Caller, workflowId: number, rawInput: unknown): Promise<WorkflowAbTestState> {
    const workflow = await this.requireWorkflow(caller, workflowId, "write");
    const input = parseInput(SelectAbWinnerSchema, rawInput ?? {});
    const node = (await this.repos.workflows.getNodes(workflowId)).find((n) => n.id === input.nodeId && n.type === "ab_test");
    if (!node) throw new NotFoundError("A/B test");
    if (input.winner !== null && !abVariants(node.data).some((v) => v.id === input.winner)) {
      throw new ValidationError("Unknown variant", { fieldErrors: { winner: [`The A/B test has no variant ${input.winner}`] } });
    }
    const state = await this.repos.executions.setAbTestWinner(workflowId, node.id, input.winner);
    await this.hooks.audit({
      actor: auditActor(caller),
      action: input.winner ? "workflow.ab_winner_selected" : "workflow.ab_winner_cleared",
      target: { type: "workflow", id: workflow.id, projectId: workflow.projectId },
      details: { nodeId: node.id, winner: input.winner },
    });
    return state;
  }

  /**
   * A contact's runs in every workflow of the project, newest first (the
   * contact's automation history), found by email; empty when there is no
   * such contact.
   */
  async contactRuns(userId: string, projectId: number, rawEmail: unknown): Promise<WorkflowRunSummary[]> {
    await this.access.requireProject(userId, projectId, "read");
    const email = parseInput(ContactEmailSchema, rawEmail);
    const contact = await this.repos.contacts.findByEmail(projectId, email);
    if (!contact) return [];
    return this.repos.executions.listContactRuns(contact.id, CONTACT_RUNS_LIMIT);
  }

  /**
   * Starts a test run of the saved draft for a contact of the workspace,
   * with a sample trigger event (the trigger's event name and `payload`).
   * The draft must be complete, as for going live; the workflow need not be
   * live. See `AutomationService.startTestRun` for what a test run skips.
   */
  async startTestRun(caller: Caller, workflowId: number, rawInput: unknown): Promise<{ runId: number }> {
    const workflow = await this.requireWorkflow(caller, workflowId, "write");
    const input = parseInput(TestRunSchema, rawInput);

    const graph = await this.draftGraph(workflowId);
    const check = validateWorkflowGraph(
      graph.nodes,
      graph.edges.map((e) => ({ source: e.sourceNodeId, target: e.targetNodeId, sourceHandle: e.sourceHandle })),
    );
    // The workspace's side too, as going live checks it: an SMS step without
    // an SMS provider would otherwise be skipped or fail halfway through.
    const project = graph.nodes.some((n) => n.type === "send_sms") ? await this.repos.projects.findById(workflow.projectId) : null;
    const reasons = [
      ...(check.valid ? [] : check.reasons),
      ...validateWorkflowSettings(workflow.settings),
      ...channelSetupReasons(project, graph.nodes),
    ];
    if (reasons.length > 0) throw new NotPublishableError("This draft cannot run yet.", reasons);

    const eventName = graph.nodes.find((n) => n.type === "trigger")?.data?.event;
    if (typeof eventName !== "string" || !isValidEventName(eventName)) {
      throw new ValidationError("Choose the event that starts the automation.");
    }

    const contact = await this.testContact(caller, workflow.projectId, input.email);

    const version = await this.repos.workflows.createTestVersion(workflowId, graph, workflow.settings ?? {});
    const run = await this.automation.startTestRun({
      workflowId,
      contactId: contact.id,
      version,
      event: { name: eventName, payload: input.payload },
    });
    await this.hooks.audit({
      actor: auditActor(caller),
      action: "workflow.test_run_started",
      target: { type: "workflow", id: workflow.id, projectId: workflow.projectId },
      details: { runId: run.id, contactId: contact.id },
    });
    return { runId: run.id };
  }

  private async draftGraph(id: number): Promise<WorkflowGraphSnapshot> {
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
}
