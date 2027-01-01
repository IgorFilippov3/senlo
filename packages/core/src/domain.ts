import type { ApiPermission } from "./api-principal";
import type { ConditionGroup } from "./workflow-conditions";
/** An account. `passwordHash` is set for credentials sign-in only. */
export interface User {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  passwordHash: string | null;
}

export interface Project {
  id: number;
  /** The creator; the owner while `organizationId` is null. */
  userId?: string | null;
  /** Owning organization in a managed install; always null in self-hosted. */
  organizationId?: string | null;
  name: string;
  description?: string | null;
  /** The email provider. */
  providerId?: number | null;
  /** The SMS provider: a workspace has one provider per channel. */
  smsProviderId?: number | null;
  /** Automation limits of the project (frequency cap). */
  automationSettings?: ProjectAutomationSettings;
  createdAt: Date;
  updatedAt: Date;
}

/** What a project set about its automations (`projects.automation_settings`). */
export interface ProjectAutomationSettings {
  /**
   * At most `emails` automation messages per contact in `days` days, emails
   * and SMS counted together (the key is from when email was the only
   * channel). A send step over the cap is skipped (`frequency_cap`) and the
   * run goes on.
   */
  frequencyCap?: { emails: number; days: number };
  /** The starter automations are not offered by themselves any more: something of them was added, or the user hid them. */
  planHidden?: boolean;
}

export interface Contact {
  id: number;
  projectId: number;
  email: string;
  name?: string | null;
  /** E.164, or null: the number an SMS step sends to. */
  phone?: string | null;
  locale?: string | null;
  meta?: Record<string, unknown> | null;
  unsubscribed: boolean;
  unsubscribedAt?: Date | null;
  /**
   * The contact does not want SMS: SMS steps skip them. About SMS only;
   * `unsubscribed` is about email.
   */
  smsOptedOut?: boolean;
  smsOptedOutAt?: Date | null;
  /** Last page view on the user's site (website tracking, IHO-85), to the hour; null when never seen. */
  lastSeenAt?: Date | null;
  createdAt: Date;
}

export type CampaignStatus =
  | "DRAFT"
  | "SCHEDULED"
  | "SENDING"
  | "COMPLETED"
  | "CANCELLED"
  | "ARCHIVED";

export type CampaignType = "STANDARD" | "TRIGGERED";

export interface Campaign {
  id: number;
  projectId: number;
  name: string;
  description?: string | null;
  type: CampaignType;
  status: CampaignStatus;

  // Sender info
  fromName?: string | null;
  fromEmail?: string | null;
  replyTo?: string | null;

  // Email content override
  subject?: string | null;
  preheader?: string | null;

  templateId: number;
  localeTemplates?: Record<string, number> | null;
  listId?: number | null;
  variablesSchema?: Record<string, any> | null;
  scheduledAt?: Date | null;
  sentAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** What a new email's form starts with (`CampaignService.emailDefaults`). */
export interface EmailDefaults {
  fromName: string;
  /** Empty when there is nothing sure to suggest. */
  fromEmail: string;
  /** The only domains a sender may be on; null where any goes (self-hosted). */
  domains: string[] | null;
  /**
   * What an email without a sender goes out from, where the host decides
   * it (`domains` is not null); null otherwise, and while no domain is verified.
   */
  defaultSender: string | null;
}

export type CampaignEventType =
  | "SENT"
  | "DELIVERED"
  | "OPEN"
  | "CLICK"
  | "BOUNCE"
  | "SPAM_REPORT"
  | "UNSUBSCRIBE"
  | "FAILED";

export interface CampaignEvent {
  id: number;
  campaignId: number;
  contactId?: number | null;
  email: string;
  type: CampaignEventType;
  linkUrl?: string | null;
  metadata?: Record<string, unknown> | null;
  /** The send it is about (from the tracking token); null for events of mail sent before the token carried it. */
  sendLogId?: number | null;
  occurredAt: Date;
}

export type WorkflowStatus = "DRAFT" | "ACTIVE" | "PAUSED" | "ARCHIVED";

/** An event name: one of `SYSTEM_EVENT_TYPES` or a custom name matching `EVENT_NAME_PATTERN`. */
export type WorkflowEventType = string;

/** One stored event of a contact (`contact_events`), kept for the project's log retention. */
export interface ContactEvent {
  id: number;
  projectId: number;
  contactId: number;
  name: string;
  payload: Record<string, unknown>;
  idempotencyKey: string | null;
  createdAt: Date;
}

/**
 * Where a described event comes from: the user's server (`POST /api/events`),
 * their website, or a connected service (Stripe, ...). Senlo's system events
 * are not described in the registry, so they have no source here.
 */
export const EVENT_SOURCES = ["server", "browser", "integration"] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

export const EVENT_FIELD_TYPES = ["string", "number", "boolean", "date", "array", "object"] as const;
export type EventFieldType = (typeof EVENT_FIELD_TYPES)[number];

/** A payload field as the user described it. A hint for people and the builder: payloads are not checked against it. */
export interface EventField {
  name: string;
  type: EventFieldType;
  description?: string;
}

/** An event the project described (`event_definitions`). Its name does not change: automations and the user's code refer to it. */
export interface EventDefinition {
  id: number;
  projectId: number;
  name: string;
  source: EventSource;
  description: string | null;
  fields: EventField[];
  /** When the event last came, give or take an hour. Outlives the event log, which the retention job trims. */
  lastSeenAt: Date | null;
  createdAt: Date;
}

/** Services whose webhooks a workspace can connect. */
export const INTEGRATION_PROVIDERS = ["stripe", "paddle"] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

/**
 * `pending`: created, its webhook secret is not known yet (the webhook URL
 * carries the id, so the row comes first); `active`: connected; `error`: the
 * last webhook could not be processed, `lastError` says why.
 */
export const INTEGRATION_STATUSES = ["pending", "active", "error"] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

/** The one-off import of a service's customers as contacts. */
export interface IntegrationImport {
  status: "running" | "done" | "failed";
  startedAt: Date;
  finishedAt: Date | null;
  /** Contacts created or updated so far. */
  contacts: number;
  /** Customers left out: no usable email. */
  skipped: number;
  /** Why it failed, for the user. */
  error: string | null;
}

/** A service connected to a workspace (`integrations`), at most one per provider. Server-side only: `config` holds its secrets. */
export interface Integration {
  id: number;
  projectId: number;
  provider: IntegrationProvider;
  /** The API key, the webhook secret. Sealed in the database, plain here. */
  config: Record<string, unknown>;
  /** The stored config was sealed with another `SECRETS_KEY`; `config` is empty. */
  configUnreadable?: boolean;
  status: IntegrationStatus;
  /** When the service's last webhook was accepted. */
  lastEventAt: Date | null;
  lastError: string | null;
  /** The last import of its customers; null before the first. */
  customerImport: IntegrationImport | null;
  createdAt: Date;
  updatedAt: Date;
}

/** An integration as a browser may see it: without its secrets. */
export interface PublicIntegration
  extends Pick<Integration, "id" | "provider" | "configUnreadable" | "status" | "lastEventAt" | "lastError" | "customerImport" | "createdAt"> {
  /** The start and end of the key, to tell which one it is; null when it cannot be read. */
  keyHint: string | null;
  /** Connected to the service's test mode: no real money behind its events. */
  testMode: boolean;
}

/** `ignored`: a type Senlo has no event for. */
export const INTEGRATION_WEBHOOK_OUTCOMES = ["processed", "ignored", "failed"] as const;
export type IntegrationWebhookOutcome = (typeof INTEGRATION_WEBHOOK_OUTCOMES)[number];

/** How many webhooks the log keeps per integration. */
export const INTEGRATION_WEBHOOKS_KEPT = 100;

/**
 * A webhook accepted from a connected service. The log is trimmed by count
 * and not by the plan's retention, so it holds no body and no customer data.
 */
export interface IntegrationWebhook {
  id: number;
  integrationId: number;
  /** The service's id of its event (`evt_...`). */
  externalId: string;
  /** The service's name of it, such as `invoice.paid`. */
  type: string;
  outcome: IntegrationWebhookOutcome;
  /** The Senlo event it became; null when it became none. */
  event: string | null;
  /** Why it failed, or what did not happen (a plan limit stopped the automations). */
  detail: string | null;
  receivedAt: Date;
}

/**
 * What a service's subscription was when Senlo last heard of it, for a
 * service whose webhooks do not say what changed. No customer data.
 */
export interface IntegrationSubscription {
  /** The service's id of it (`sub_...`). */
  externalId: string;
  /** Its prices and quantities in one string, to compare. */
  items: string;
  plan: string | null;
  /** Per billing period, in the currency's smallest unit. */
  amountMinor: number | null;
  currency: string;
  /** When the service last changed it. */
  changedAt: Date;
}

export interface Workflow {
  id: number;
  projectId: number;
  name: string;
  description?: string | null;
  status: WorkflowStatus;
  /** The version new runs start on; set when the workflow goes live or a live graph is saved. */
  activeVersionId?: number | null;
  /** The active version's trigger event name, for the trigger lookup. */
  triggerEvent?: string | null;
  /** The draft's settings (goal, entry rules, kind); published with the graph. */
  settings?: WorkflowSettings;
  /** Added as this item of the lifecycle plan (`LifecyclePlanItemId`); null for every other automation. */
  planItem?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * How a workflow treats contacts, besides its graph. Copied into each
 * version, so a run follows the settings it started with.
 */
export interface WorkflowSettings {
  /**
   * `transactional` (default): mail the contact asked for; an unsubscribed
   * or suppressed contact's email step is skipped and the run goes on.
   * `lifecycle`: marketing mail (win-back, nurture, upsell); such a contact
   * ends the run, and unsubscribing ends their runs at once.
   */
  kind?: "transactional" | "lifecycle";
  /** When the contact does `event` (and `filters` hold), every run of theirs in this workflow ends: the goal is reached. */
  goal?: { event: string; filters?: ConditionGroup };
  /**
   * Who may enter. `after_exit` (default): again once the previous run ended;
   * `once`: never twice; `restart`: a new trigger event of a contact whose
   * run is in progress moves that run back to its start, with the new event
   * (the same run, not a new one). `cooldown`: not within this time after the last start.
   */
  entry?: {
    mode: "once" | "after_exit" | "restart";
    cooldown?: { duration: number; unit: "minutes" | "hours" | "days" };
  };
}

/** A workflow's graph as the builder saved it, without the workflow id. */
export interface WorkflowGraphSnapshot {
  nodes: Omit<WorkflowNode, "workflowId">[];
  edges: Omit<WorkflowEdge, "workflowId">[];
}

/**
 * One published graph of a workflow. Immutable: a run executes the version
 * it started on, so editing a live workflow never changes a run in flight.
 */
export interface WorkflowVersion {
  id: number;
  workflowId: number;
  /** 1, 2, 3 per workflow; a test version (a draft run from the builder) is numbered -1, -2, … */
  version: number;
  graph: WorkflowGraphSnapshot;
  settings: WorkflowSettings;
  /** A snapshot of the draft for a test run; never active. */
  isTest?: boolean;
  createdAt: Date;
}

/** Why a run ended (`workflow_executions.exit_reason`). */
export type ExecutionExitReason =
  | "completed"
  | "exit_node"
  | "error"
  | "invalid_run"
  | "upgrade"
  | "cancelled_api"
  | "goal"
  | "unsubscribed"
  | "suppressed"
  | "cancelled_user"
  | (string & {});

export interface WorkflowNode {
  id: string;
  workflowId: number;
  type: string;
  data: Record<string, any>;
}

export interface WorkflowEdge {
  id: string;
  workflowId: number;
  sourceNodeId: string;
  targetNodeId: string;
  sourceHandle?: string | null;
}

/**
 * What a run carries with it: the event that started it and the output of
 * its steps. Copied into the run, so the event log can be deleted by
 * retention without touching runs in flight.
 */
export interface ExecutionContext {
  /** The trigger event; absent for a run started without one. */
  event?: { name: string; payload: Record<string, unknown> };
  /** nodeId -> output (HTTP body, payload of a waited event). */
  steps: Record<string, unknown>;
}

export interface WorkflowExecution {
  id: number;
  workflowId: number;
  contactId: number;
  status: "RUNNING" | "COMPLETED" | "CANCELLED" | "FAILED";
  /** The version the run executes; null only for a row from before versions (cancelled by `db:upgrade-automations`). */
  versionId: number | null;
  context: ExecutionContext;
  /** The cursor: the step the run is at. Null only on rows from before cursors. */
  currentNodeId: string | null;
  /** When the cursor step is due (for a run waiting for an event: its timeout). */
  wakeAt?: Date | null;
  /** The event a Wait for event step waits for; set only while it waits. */
  waitingEvent?: string | null;
  /** The goal event, copied from the version's settings at start. */
  goalEvent?: string | null;
  exitReason?: ExecutionExitReason | null;
  /** A test run (started from the builder): not counted, not in stats, delays skipped. */
  isTest?: boolean;
  /** How many times a `restart` entry moved the run back to its start; step rows are per generation. */
  generation?: number;
  startedAt: Date;
  completedAt?: Date | null;
}

/** A run as the runs list and a contact's history show it. */
export interface WorkflowRunSummary {
  id: number;
  workflowId: number;
  workflowName?: string;
  contactId: number;
  contactEmail: string | null;
  status: WorkflowExecution["status"];
  exitReason?: ExecutionExitReason | null;
  currentNodeId: string | null;
  isTest: boolean;
  versionId: number | null;
  startedAt: Date;
  completedAt?: Date | null;
}

/** One run with its steps (of its current generation) and context, for the run timeline. */
export interface WorkflowRunDetail {
  run: WorkflowRunSummary & {
    context: ExecutionContext;
    wakeAt?: Date | null;
    waitingEvent?: string | null;
    generation: number;
  };
  steps: WorkflowStepExecution[];
  /** The graph of the version the run executes, to name and order its steps. */
  graph: WorkflowGraphSnapshot | null;
  /**
   * What the run sent on channels other than email (SMS), with the status
   * as it is now: a step row only knows the message was handed over. Of
   * every pass of the run; absent from a host without the message log.
   */
  messages?: WorkflowRunMessage[];
}

export interface WorkflowStepExecution {
  id: number;
  executionId: number;
  nodeId: string;
  /** The run's generation the row belongs to (see `WorkflowExecution.generation`). */
  generation?: number;
  /** SKIPPED: the step failed and its `onError` was "continue" (or, later, it did not apply). */
  status: "PENDING" | "COMPLETED" | "FAILED" | "SKIPPED";
  result?: Record<string, any> | null;
  startedAt: Date;
  completedAt?: Date | null;
}

export interface WorkflowNodeStats {
  nodeId: string;
  total: number;
  active: number;
  completed: number;
  failed: number;
  /** The step did not apply (a blocked contact's email) or failed with `onError: continue`. */
  skipped: number;
  /** Runs that ended early while at this step: the goal reached, cancelled, unsubscribed or suppressed. */
  exited?: number;
  /**
   * Of `active`, runs whose email step waits for the host's sending limit
   * (IHO-106); absent when none. Never set on self-hosted, which has no such limit.
   */
  waitingForSendLimit?: number;
  /** What became of the messages a sending step sent (email and SMS), when the report has it. */
  messages?: WorkflowMessageStats;
  /** What was paid after a click in the step's email, when something was; the currencies in the report's order. */
  revenue?: RevenueAmount[];
}

/** Payments in one currency, refunds taken off. */
export interface RevenueAmount {
  /** ISO 4217, uppercase. */
  currency: string;
  /** In the currency's smallest unit. */
  amountMinor: number;
  /** How many payments, refunded ones too. */
  payments: number;
}

/** What an automation, or all of a workspace's, earned. Currencies are never added up. */
export interface WorkflowRevenue {
  /** The currency with the most payments first. Empty while nothing was paid. */
  amounts: RevenueAmount[];
  /** Some of it was paid with a service's test key. */
  testMode: boolean;
  /** Stripe or Paddle is connected to the workspace. */
  connected: boolean;
}

/**
 * Delivery and engagement of the messages one step sent, from the daily
 * counters (they outlive the delivery log). Opens and clicks are email only;
 * unique ones are unique per address and day.
 */
export interface WorkflowMessageStats {
  channel: "email" | "sms";
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  failed: number;
  opened: number;
  clicked: number;
  uniqueOpened: number;
  uniqueClicked: number;
  /** Unsubscribed through this step's email (its link or the one-click header). */
  unsubscribed: number;
}

/** A workflow's runs by outcome. Conversion = `goal / started`. */
export interface WorkflowRunStats {
  started: number;
  running: number;
  /** Ended at the end of a branch or an Exit step (not by the goal). */
  completed: number;
  /** Ended by the goal event. */
  goal: number;
  failed: number;
  cancelled: number;
}

/** What an automation report covers: the last `days` days, in hourly or daily UTC buckets. */
export interface WorkflowReportPeriod {
  days: number;
  interval: "hour" | "day";
  /**
   * Only the messages of steps on this channel (`MESSAGE_STEP_CHANNELS`
   * values: email, sms, slack...): what Sent, the delivery counters and
   * the chart's sent, opened and clicked count. Runs are counted whatever it is.
   */
  channel?: string | null;
}

/** One bucket of an automation's chart; `timestamp` is the bucket's start (ISO, UTC). */
export interface WorkflowReportPoint {
  timestamp: string;
  /** Runs started in the bucket. */
  entered: number;
  /** Messages its steps sent (email, SMS, team alerts): message steps completed in the bucket. */
  sent: number;
  /** Runs that reached the goal in the bucket. */
  converted: number;
  /** Unique email opens and clicks in the bucket (a daily chart only: hourly buckets have none). */
  opened: number;
  clicked: number;
}

/**
 * An automation's numbers over a period, without test runs: its runs by
 * outcome (runs started in the period), its steps (steps started in the
 * period; `active` is every step waiting now) and the chart.
 */
export interface WorkflowReport {
  period: WorkflowReportPeriod;
  runs: WorkflowRunStats;
  nodes: WorkflowNodeStats[];
  series: WorkflowReportPoint[];
  /** Messages sent in the period (the sum of `series[].sent`). */
  sent: number;
  /** Delivery and engagement of email and SMS steps over the period's days (UTC), all steps together. */
  messages: Omit<WorkflowMessageStats, "channel">;
  /** Paid in the period; null for a channel without tracked clicks. */
  revenue: WorkflowRevenue | null;
}

/**
 * An A/B test step's state, kept outside the graph so choosing a winner
 * publishes nothing: when the first real run reached it, and the winner.
 */
export interface WorkflowAbTestState {
  workflowId: number;
  nodeId: string;
  startedAt: Date;
  /** The variant every contact gets from now on (`A`…`D`); null while the test runs. */
  winner: string | null;
  winnerAt: Date | null;
}

/** One variant's results, over the whole test. */
export interface WorkflowAbVariantResult {
  id: string;
  /** Runs the step sent this variant to (its step completed). */
  entered: number;
  /** Of those, runs that reached the automation's goal. */
  converted: number;
  /** From the step's daily counters for this variant. */
  sent: number;
  delivered: number;
  uniqueOpened: number;
  uniqueClicked: number;
  unsubscribed: number;
}

/** An A/B test as its tab shows it: the step, its state and each variant's results. */
export interface WorkflowAbTestReport {
  nodeId: string;
  /** Null until the first real run reaches the step. */
  state: WorkflowAbTestState | null;
  variants: Array<WorkflowAbVariantResult & { revenue: RevenueAmount[] }>;
}

/** A message an automation sent, as its send log lists it. */
export interface WorkflowSentMessage {
  channel: "email" | "sms";
  /** The log row's id in its channel's log. */
  id: number;
  runId: number;
  /** The step that sent it. */
  nodeId: string | null;
  contactId: number | null;
  /** The address or phone number it went to. */
  recipient: string;
  /** As the provider last reported it (email: SUCCESS, DELIVERED, BOUNCED...; SMS: SENT, DELIVERED...). */
  status: string;
  error: string | null;
  sentAt: Date;
}

export type EmailProviderType =
  | "RESEND"
  | "MAILGUN"
  | "SES"
  | "POSTMARK"
  | "SENDGRID"
  | "MAILJET"
  | "CLOUDFLARE"
  | "GROUNDMAIL"
  | "MAILTRAP"
  | "TENEO"
  | "SMTP"
  /**
   * Sending the host runs on its own account (Senlo Cloud: "Senlo sending"
   * through the platform's Amazon SES, IHO-77). No credentials in `config`;
   * the host's `HostedSending` builds the mailer. Not in
   * `EMAIL_PROVIDER_TYPES`: a user cannot create one through the provider
   * form or the API, only the host can.
   */
  | "SENLO";

/** Providers that send SMS. */
export type SmsProviderType = "TWILIO";

/** What a provider sends: a workspace has one provider per channel. */
export type ProviderChannel = "email" | "sms";

export type ProviderType = EmailProviderType | SmsProviderType;

/**
 * A sending provider of any channel. The name is from when email was the
 * only one (so is the table's, `email_providers`); `channel` says which it is.
 */
export interface EmailProvider {
  id: number;
  userId?: string | null;
  /** See `Project.organizationId`. */
  organizationId?: string | null;
  name: string;
  /** Follows from `type` (`providerChannelOf`); stored so that lists can filter on it. */
  channel: ProviderChannel;
  type: ProviderType;
  config: Record<string, any>;
  /**
   * The stored config could not be decrypted (sealed with another
   * `SECRETS_KEY`); `config` is empty. Listed so the credentials can be
   * re-entered; refused for sending.
   */
  configUnreadable?: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * A provider as a browser may see it: the config without its credentials,
 * plus the names of the credential fields that hold a value.
 */
export interface PublicEmailProvider extends Omit<EmailProvider, "config"> {
  config: Record<string, string | number>;
  secretsSet: string[];
}

/** An API key as listed: the key itself is stored hashed and never returned again. */
export interface ApiKey {
  id: number;
  projectId: number;
  name: string;
  /** The first characters of the key, to tell keys apart in a list. */
  prefix: string;
  /** What the key may do (`send`, `manage`); fixed when it is created. */
  permissions: ApiPermission[];
  lastUsedAt?: Date | null;
  createdAt: Date;
}

/** A freshly created key: the only time the plain `key` leaves the server. */
export interface IssuedApiKey extends ApiKey {
  key: string;
}

export interface TriggeredSendLog {
  id: number;
  campaignId: number;
  email: string;
  status:
    | "PENDING"
    | "SUCCESS"
    | "FAILED"
    | "BOUNCED"
    | "COMPLAINED"
    | "DELIVERED";
  providerMessageId?: string | null;
  error?: string | null;
  data?: Record<string, any> | null;
  /** The automation run that sent it; null for API and campaign sends. */
  workflowExecutionId?: number | null;
  /** The step of that run that sent it. */
  nodeId?: string | null;
  /** The A/B test variant it is (`A`…`D`), for an A/B test step's send. */
  variant?: string | null;
  sentAt: Date;
}

/** Channels whose sends are logged in `message_logs`: everything to the contact that is not email. */
export type MessageChannel = "sms";

/**
 * One message to a contact on a channel that is not email (an SMS). Email
 * has `TriggeredSendLog`, with its campaign and statistics.
 */
export interface MessageLog {
  id: number;
  projectId: number;
  channel: MessageChannel;
  /** Null once the contact is deleted. */
  contactId?: number | null;
  /** Where it went: a phone number in E.164. */
  recipient: string;
  /**
   * PENDING: the row exists, the provider has not answered yet. SENT: the
   * provider accepted it. DELIVERED / FAILED: what the provider reported
   * later, or a refusal at the send.
   */
  status: "PENDING" | "SENT" | "DELIVERED" | "FAILED";
  /** The provider it went through; null once that provider is deleted. */
  providerId?: number | null;
  providerMessageId?: string | null;
  error?: string | null;
  /** SMS parts billed, when the provider says. */
  segments?: number | null;
  /** The provider's raw answers; never the message text. */
  data?: Record<string, unknown> | null;
  /** The automation run that sent it, and the step in it. */
  workflowExecutionId?: number | null;
  nodeId?: string | null;
  /** Sent by a test run. */
  isTest: boolean;
  sentAt: Date;
  updatedAt: Date;
}

/** What a new log row needs; the rest has defaults (`status` PENDING, `isTest` false). */
export type NewMessageLog = Pick<MessageLog, "projectId" | "channel" | "recipient"> &
  Partial<Omit<MessageLog, "id" | "projectId" | "channel" | "recipient" | "sentAt" | "updatedAt">>;

/** A run's message as its timeline shows it. */
export interface WorkflowRunMessage {
  id: number;
  nodeId: string | null;
  channel: MessageChannel;
  recipient: string;
  status: MessageLog["status"];
  error: string | null;
  segments: number | null;
  sentAt: Date;
}

export interface SavedRow {
  id: number;
  userId: string;
  projectId?: number | null;
  name: string;
  data: any;
  createdAt: Date;
  updatedAt: Date;
}

export interface Suppression {
  id: number;
  projectId: number;
  email: string;
  reason: "SPAM" | "BOUNCE" | "UNSUBSCRIBE";
  createdAt: Date;
}

/** A phone number a project must not text. */
export interface PhoneSuppression {
  id: number;
  projectId: number;
  /** E.164. */
  phone: string;
  /**
   * OPT_OUT: the recipient told the provider to stop (a STOP reply), and the
   * provider refuses to deliver. INVALID: the provider says the number is
   * not one that can get SMS.
   */
  reason: "OPT_OUT" | "INVALID";
  /** What the provider said. */
  detail?: string | null;
  createdAt: Date;
}

export interface LinkStat {
  url: string;
  totalClicks: number;
  uniqueClicks: number;
}

export interface TimeSeriesData {
  timestamp: string;
  opens: number;
  clicks: number;
}

/** A trigger's delivery and engagement totals, as its detail page shows them. */
export interface CampaignStats {
  sent: number;
  delivered: number;
  errors: number;
  opens: { unique: number; total: number };
  clicks: { unique: number; total: number };
}

export interface DashboardStats {
  totalSent: number;
  delivered: number;
  bounced: number;
  opened: number;
  clicked: number;
  savedSends: number;
}

export interface DashboardActivity {
  timestamp: string;
  success: number;
  suppressed: number;
}

export interface DashboardEvent {
  id: string | number;
  type:
    | "SUPPRESSION_ADDED"
    | "CAMPAIGN_COMPLETED"
    | "CAMPAIGN_STARTED"
    | "BOUNCE"
    | "SPAM"
    | "FAILED";
  title: string;
  description: string;
  occurredAt: Date;
}
