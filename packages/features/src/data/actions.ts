import type {
  ActionResult,
  AutomationEventInfo,
  ApiKey,
  Campaign,
  CampaignEvent,
  ConditionGroup,
  ContactPage,
  Segment,
  SegmentPreview,
  SegmentSummary,
  SegmentUse,
  ContactTimelinePage,
  DashboardActivity,
  DashboardEvent,
  DashboardStats,
  EmailDefaults,
  EmailTemplate,
  EventDefinition,
  EventDefinitionValues,
  EventFieldSuggestions,
  EventRegistryList,
  FormActionResult,
  MandrillImportReport,
  MandrillTemplateSummary,
  IssuedApiKey,
  IntegrationProvider,
  IntegrationWebhook,
  PublicIntegration,
  ApiPermission,
  LifecyclePlanItemId,
  LifecyclePlanState,
  LifecyclePlanValues,
  LinkStat,
  Project,
  PublicEmailProvider,
  KeyCheck,
  Suppression,
  TemplatePreview,
  TimeSeriesData,
  ProjectAutomationSettings,
  Workflow,
  WorkflowNodeStats,
  WorkflowRunDetail,
  WorkflowRunStats,
  WorkflowReport,
  WorkflowRevenue,
  WorkflowReportPeriod,
  WorkflowSentMessage,
  WorkflowAbTestReport,
  WorkflowAbTestState,
  WorkflowRunSummary,
  WorkflowExport,
  WorkflowSettings,
  SiteTrackingView,
} from "@senlo/core";
import type { CreateWorkspaceValues } from "../workspaces/CreateWorkspaceDialog";
import type { WorkspaceFormValues } from "../workspaces/WorkspaceFields";
import type { CreateTemplateValues } from "../templates/CreateTemplateDialog";
import type { EmailProviderValues } from "../providers/EmailProviderDialog";

/** Filters of the runs list. */
export interface RunsFilter {
  status?: WorkflowRunSummary["status"];
  email?: string;
  includeTests?: boolean;
  beforeId?: number;
  limit?: number;
}

/** A page of an automation's send log. */
export interface SentFilter {
  channel?: "email" | "sms";
  cursor?: string;
  limit?: number;
}

/** Raw form values; the server validates them. */
export type FormValues = Record<string, unknown>;

/**
 * Every call the client data layer makes. Self-hosted implements it with its
 * Server Actions, another shell with whatever reaches its server. Each call
 * resolves to a result, never throws for a refusal: the hooks turn failures
 * into rejected queries and mutations.
 */
/** The "New email" form of an automation's step. */
export interface NewEmailValues {
  name: string;
  subject: string;
  fromName: string;
  fromEmail: string;
}

/** What the segment form sends. */
export interface SegmentValues {
  name: string;
  rules: ConditionGroup;
}

export interface SenloActions {
  workspaces: {
    list(): Promise<ActionResult<Project[]>>;
    create(values: CreateWorkspaceValues): Promise<FormActionResult<Project>>;
    update(projectId: number, values: WorkspaceFormValues): Promise<FormActionResult<Project>>;
    delete(projectId: number): Promise<ActionResult<void>>;
    /** Days each email's details are kept; `null` is forever. */
    logRetention(projectId: number): Promise<ActionResult<{ days: number | null }>>;
    /** The workspace's automation limits (frequency cap). */
    automationSettings(projectId: number): Promise<ActionResult<ProjectAutomationSettings>>;
    /** Sets the frequency cap, or removes it with `frequencyCap: null`. */
    updateAutomationSettings(
      projectId: number,
      settings: { frequencyCap: { emails: number; days: number } | null },
    ): Promise<ActionResult<ProjectAutomationSettings>>;
  };
  templates: {
    list(projectId: number): Promise<ActionResult<EmailTemplate[]>>;
    /** How a saved template looks: merge tags left in, or filled in with `sample`, a send's values. */
    preview(templateId: number, sample?: Record<string, unknown>): Promise<ActionResult<TemplatePreview>>;
    /** Sends the saved template to the signed-in user's own address, filled in with `sample`. */
    sendToMe(templateId: number, sample?: Record<string, unknown>): Promise<ActionResult<{ to: string; viaSandbox: boolean }>>;
    create(projectId: number, values: CreateTemplateValues): Promise<ActionResult<EmailTemplate>>;
    delete(projectId: number, templateId: number): Promise<ActionResult<void>>;
    /** A Mandrill account's templates, read with its API key (never stored). */
    mandrillList(projectId: number, key: string): Promise<ActionResult<MandrillTemplateSummary[]>>;
    /** Creates an HTML template in the workspace for each slug, and a trigger for each unless `createTriggers` is false; `importRejects` carries Mandrill's rejection list into the suppression list. */
    mandrillImport(
      projectId: number,
      key: string,
      slugs: string[],
      options?: { createTriggers?: boolean; importRejects?: boolean },
    ): Promise<ActionResult<MandrillImportReport>>;
  };
  campaigns: {
    listForProject(projectId: number): Promise<ActionResult<Campaign[]>>;
    events(
      campaignId: number,
      params: { page: number; pageSize: number; type?: string; search?: string },
    ): Promise<ActionResult<{ events: CampaignEvent[]; total: number }>>;
    linkStats(campaignId: number): Promise<ActionResult<LinkStat[]>>;
    timeSeries(
      campaignId: number,
      options: { interval: "hour" | "day"; days?: number },
    ): Promise<ActionResult<TimeSeriesData[]>>;
    createTriggered(values: FormValues): Promise<FormActionResult<Campaign>>;
    /** The sender a new email starts with, and the domains it must be on. */
    emailDefaults(projectId: number): Promise<ActionResult<EmailDefaults>>;
    /** An empty template and the trigger that sends it, in one step (an automation's "New email"). */
    createEmail(projectId: number, values: NewEmailValues): Promise<FormActionResult<Campaign>>;
    updateTriggered(campaignId: number, values: FormValues): Promise<FormActionResult<Campaign>>;
    delete(campaignId: number): Promise<ActionResult<void>>;
  };
  emailProviders: {
    list(): Promise<ActionResult<PublicEmailProvider[]>>;
    /** `keyCheck`: what the provider said about the credentials, when they were checked. */
    create(values: EmailProviderValues): Promise<FormActionResult<PublicEmailProvider & { keyCheck?: KeyCheck }>>;
    update(
      providerId: number,
      values: EmailProviderValues,
    ): Promise<FormActionResult<PublicEmailProvider & { keyCheck?: KeyCheck }>>;
    /** `replacementId`: what the workspaces using it switch to; absent leaves them without one. */
    delete(providerId: number, options?: { replacementId?: number | null }): Promise<ActionResult<void>>;
  };
  apiKeys: {
    list(projectId: number): Promise<ActionResult<ApiKey[]>>;
    /** Returns the plain key once; the list carries only the prefix. */
    create(projectId: number, name: string, permissions?: ApiPermission[]): Promise<ActionResult<IssuedApiKey>>;
    delete(apiKeyId: number): Promise<ActionResult<void>>;
  };
  contacts: {
    /** Newest first, a page at a time. */
    list(projectId: number, filter: { search?: string; segmentId?: number; beforeId?: number }): Promise<ActionResult<ContactPage>>;
    /** `cursor`: the previous page's `nextCursor`. */
    timeline(contactId: number, cursor?: string | null): Promise<ActionResult<ContactTimelinePage>>;
  };
  segments: {
    list(projectId: number): Promise<ActionResult<SegmentSummary[]>>;
    get(segmentId: number): Promise<ActionResult<SegmentSummary>>;
    /** The automations that use it. */
    uses(segmentId: number): Promise<ActionResult<SegmentUse[]>>;
    /** Who belongs in it is found by the worker: it comes back `building`. */
    create(projectId: number, values: SegmentValues): Promise<FormActionResult<Segment>>;
    update(segmentId: number, values: SegmentValues): Promise<FormActionResult<Segment>>;
    delete(segmentId: number): Promise<ActionResult<void>>;
    /** How many contacts match rules that are not saved yet. */
    preview(projectId: number, rules: ConditionGroup): Promise<ActionResult<SegmentPreview>>;
  };
  suppressions: {
    listForProject(projectId: number): Promise<ActionResult<Suppression[]>>;
    delete(suppressionId: number): Promise<ActionResult<void>>;
  };
  dashboard: {
    get(
      projectId: number,
      options: { days: number; eventLimit: number },
    ): Promise<
      ActionResult<{ stats: DashboardStats; activity: DashboardActivity[]; events: DashboardEvent[]; revenue: WorkflowRevenue | null }>
    >;
  };
  events: {
    /** The workspace's events: described, seen but not described, and Senlo's own. */
    list(projectId: number): Promise<ActionResult<EventRegistryList>>;
    /** Fields to describe an event with: from its recent events, or what the automations read from it. */
    suggestFields(projectId: number, name: string): Promise<ActionResult<EventFieldSuggestions>>;
    create(projectId: number, values: EventDefinitionValues): Promise<FormActionResult<EventDefinition>>;
    /** Everything but the name, which automations and the user's code refer to. */
    update(projectId: number, name: string, values: Partial<Omit<EventDefinitionValues, "name">>): Promise<FormActionResult<EventDefinition>>;
    /** Removes the description; the event is still accepted and automations still use it. */
    delete(projectId: number, name: string): Promise<ActionResult<void>>;
  };
  integrations: {
    /** The services the workspace connected. */
    list(projectId: number): Promise<ActionResult<PublicIntegration[]>>;
    /** Connects a service, or connects it anew with another key. */
    connect(projectId: number, provider: IntegrationProvider, values: { apiKey: string }): Promise<FormActionResult<PublicIntegration>>;
    /** `webhookRemoved: false`: the webhook is still at the service, and the user has to delete it there. */
    disconnect(projectId: number, provider: IntegrationProvider): Promise<ActionResult<{ webhookRemoved: boolean }>>;
    /** Imports the service's customers as contacts, in the background. Sends nothing. */
    import(projectId: number, provider: IntegrationProvider): Promise<ActionResult<PublicIntegration>>;
    /** The latest webhooks of a service, newest first. */
    recentWebhooks(projectId: number, provider: IntegrationProvider): Promise<ActionResult<IntegrationWebhook[]>>;
  };
  siteTracking: {
    /** The website tracking settings: site key, identity secret, domains, whether the script was seen. Made on first look. */
    get(projectId: number): Promise<ActionResult<SiteTrackingView>>;
    /** The domains the script may report from, as typed; each is checked and normalized. */
    setDomains(projectId: number, values: { domains: string[] }): Promise<FormActionResult<SiteTrackingView>>;
    /** A new site key: the snippet on the site must be updated. */
    rotateKey(projectId: number): Promise<ActionResult<SiteTrackingView>>;
    /** A new identity secret: the user's server must compute tokens with it. */
    rotateIdentitySecret(projectId: number): Promise<ActionResult<SiteTrackingView>>;
  };
  lifecyclePlan: {
    /** The ready-made automations for Stripe and Paddle, and what the workspace has of them. */
    get(projectId: number): Promise<ActionResult<LifecyclePlanState>>;
    /** Adds the chosen ones as drafts with their emails; one that is there already is left alone. */
    install(projectId: number, values: LifecyclePlanValues): Promise<FormActionResult<{ added: LifecyclePlanItemId[] }>>;
    /** Stops offering them on the workspace's pages, for everyone in it. */
    hide(projectId: number): Promise<ActionResult<void>>;
  };
  workflows: {
    list(projectId: number): Promise<ActionResult<Workflow[]>>;
    /** With `segmentId` it starts when a contact enters that segment. */
    create(projectId: number, name: string, segmentId?: number): Promise<ActionResult<Workflow>>;
    saveGraph(
      workflowId: number,
      graph: { nodes: unknown[]; edges: unknown[] },
    ): Promise<ActionResult<void>>;
    setStatus(workflowId: number, status: Workflow["status"]): Promise<ActionResult<void>>;
    delete(workflowId: number): Promise<ActionResult<void>>;
    stats(workflowId: number): Promise<ActionResult<WorkflowNodeStats[]>>;
    /** The saved automation's events with the fields to send and when each last came (the Connect tab). */
    connect(workflowId: number): Promise<ActionResult<AutomationEventInfo[]>>;
    /** Goal, entry rules, kind; a live workflow publishes a new version. */
    updateSettings(workflowId: number, settings: WorkflowSettings): Promise<ActionResult<WorkflowSettings>>;
    /** Runs by outcome; conversion = goal / started. */
    runStats(workflowId: number): Promise<ActionResult<WorkflowRunStats>>;
    /** Contact attributes and the payload keys of `eventName`'s recent events (rule builder suggestions). */
    fieldSuggestions(
      projectId: number,
      eventName: string | null,
    ): Promise<ActionResult<{ contact: string[]; event: string[] }>>;
    /** The workflow's runs, newest first; pass `nextBeforeId` back as `beforeId` for the next page. */
    runs(workflowId: number, filter: RunsFilter): Promise<ActionResult<{ runs: WorkflowRunSummary[]; nextBeforeId: number | null }>>;
    /** One run with its steps, context and graph (the run timeline). */
    run(runId: number): Promise<ActionResult<WorkflowRunDetail>>;
    /** The automation's numbers over the last `days` days: runs, steps and the chart. */
    report(workflowId: number, period: WorkflowReportPeriod): Promise<ActionResult<WorkflowReport>>;
    /** What the automation sent (email and SMS), newest first; pass `nextCursor` back as `cursor`. */
    sent(
      workflowId: number,
      filter: SentFilter,
    ): Promise<ActionResult<{ items: WorkflowSentMessage[]; nextCursor: string | null }>>;
    /** The automation's A/B test steps with their state and each variant's results. */
    abTests(workflowId: number): Promise<ActionResult<WorkflowAbTestReport[]>>;
    /** Picks an A/B test's winner (null: back to splitting); nothing is published. */
    selectAbWinner(
      workflowId: number,
      input: { nodeId: string; winner: string | null },
    ): Promise<ActionResult<WorkflowAbTestState>>;
    /** Cancels a run in progress. */
    cancelRun(runId: number): Promise<ActionResult<{ cancelled: boolean }>>;
    /** Starts a test run of the saved draft for a contact, with a sample event payload. */
    testRun(workflowId: number, input: { email: string; payload: Record<string, unknown> }): Promise<ActionResult<{ runId: number }>>;
    /** A new draft from a gallery template (`WORKFLOW_TEMPLATES`). */
    createFromTemplate(projectId: number, input: { templateId: string; name?: string }): Promise<ActionResult<Workflow>>;
    /** The automation as an export file (its saved draft and settings). */
    export(workflowId: number): Promise<ActionResult<WorkflowExport>>;
    /** A new draft from an export; `emails` maps each email's trigger name to a trigger here (null: leave it empty). */
    import(
      projectId: number,
      input: { workflow: unknown; name?: string; emails: Record<string, number | null> },
    ): Promise<ActionResult<Workflow>>;
    /** A contact's runs in every workflow of the project, by email (automation history). */
    contactRuns(projectId: number, email: string): Promise<ActionResult<WorkflowRunSummary[]>>;
  };
}
