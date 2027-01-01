import type { ContactListFilter, ContactListItem, ContactTimelineCursor, ContactTimelineEntry } from "./contact-directory";
import type { ContactHistory, Segment, SegmentChange, SegmentSummary } from "./segments";
import type { PageView, SiteTracking } from "./site-tracking";
import type { ApiPermission } from "./api-principal";
import type {
  User,
  Project,
  Contact,
  ContactEvent,
  EventDefinition,
  EventFieldType,
  Integration,
  IntegrationProvider,
  IntegrationSubscription,
  IntegrationWebhook,
  Campaign,
  CampaignEvent,
  EmailProvider,
  TriggeredSendLog,
  MessageChannel,
  MessageLog,
  NewMessageLog,
  PhoneSuppression,
  LinkStat,
  RevenueAmount,
  SavedRow,
  TimeSeriesData,
  Suppression,
  DashboardStats,
  DashboardActivity,
  DashboardEvent,
  ApiKey,
  Workflow,
  WorkflowNode,
  WorkflowEdge,
  WorkflowExecution,
  WorkflowRunStats,
  ExecutionContext,
  WorkflowGraphSnapshot,
  WorkflowSettings,
  WorkflowVersion,
  ExecutionExitReason,
  WorkflowStepExecution,
  WorkflowRunSummary,
} from "./domain";
import type {
  CreateEmailTemplateInput,
  EmailTemplate,
  EmailTemplateVersion,
  EmailTemplateVersionSummary,
  NewEmailTemplateVersion,
  UpdateEmailTemplateInput,
} from "./emailTemplate";

// ============================================================
// Mailer Interface
// ============================================================

/**
 * What kind of send a message is. A send through the API (a sign-in code, a
 * receipt) and a test send are `transactional`; an automation step
 * (onboarding, lifecycle) is `lifecycle`. Providers that route by it use it,
 * Groundmail picks its IP pool; the others ignore it.
 */
export type SendStream = "transactional" | "lifecycle";

export interface SendMailOptions {
  from: string;
  to: string;
  subject: string;
  html: string;
  /**
   * text/plain alternative. Sending HTML only costs deliverability and leaves
   * text-only readers with nothing.
   */
  text?: string;
  replyTo?: string;
  tags?: Record<string, string>;
  /**
   * Extra RFC 5322 headers, currently List-Unsubscribe and
   * List-Unsubscribe-Post. Adapters drop the ones their provider reserves.
   */
  headers?: Record<string, string>;
  /** Missing means transactional. */
  stream?: SendStream;
}

export interface SendMailResult {
  success: boolean;
  messageId?: string;
  error?: string;
  /**
   * The provider took the request but refused the address for good, and
   * said so in its response (Cloudflare). The send is not retried; the
   * worker records a bounce and suppresses the address, as a bounce webhook
   * would.
   */
  permanentBounce?: boolean;
  /**
   * Retrying cannot succeed: the provider refused the credentials or the
   * request itself (a bad key, an unverified sender domain). The queue
   * fails the job at once instead of retrying it.
   */
  permanent?: boolean;
  /**
   * Not now, later: the host's sending limit is full until this time
   * (managed: warm-up or the plan's daily cap, IHO-106). The queue moves the
   * job to that time without spending an attempt; a job that has waited
   * `MAX_SEND_WAIT_MS` since its first deferral fails instead.
   */
  deferUntil?: Date;
}

/**
 * What a provider said about saved credentials:
 * - `valid`: they work;
 * - `limited`: they work for sending but may not do the check itself
 *   (a sending-only key); saved as they are;
 * - `invalid`: the provider refused them; not saved;
 * - `unknown`: no clear answer (network, timeout, 5xx, an ambiguous refusal);
 *   saved, with a warning.
 */
export type KeyCheck =
  | { status: "valid" }
  | { status: "limited" | "invalid" | "unknown"; message: string };

/**
 * Test emails for a workspace with no provider yet (managed only; IHO-25).
 * The host sends them from its own account, with its own sender and a note
 * in the footer, and counts them against its limit. Absent (self-hosted), a
 * test without a provider is refused as before.
 */
/**
 * Which domains a workspace may send from: managed's verified Senlo sending
 * domains of its organization. `null`: any sender (the user's provider
 * decides). Oldest first: an email without a sender goes out from `hello@`
 * the first one. Also used to warn before a send would be refused.
 */
export interface SenderPolicy {
  verifiedDomains(projectId: number): Promise<string[] | null>;
}

export interface TestSandbox {
  /** The only addresses a sandbox test may go to, from the editor too. */
  recipients(project: Project): Promise<string[]>;
  /**
   * Sends one test, `from` chosen by the sandbox. Throws `SandboxLimitError`
   * when the organization has used its allowance; a refused or failed send
   * is not counted. `remaining` is what is left after this one.
   */
  send(project: Project, mail: Omit<SendMailOptions, "from">): Promise<SendMailResult & { remaining: number }>;
}

/**
 * Sending the host runs on its own account (managed: "Senlo sending" through
 * the platform's Amazon SES, IHO-77). A provider of type `SENLO` stores no
 * credentials; the host builds its mailer from the provider's organization
 * and config, and refuses there what its plan or review does not allow.
 * Absent (self-hosted), such a provider cannot send.
 */
export interface HostedSending {
  mailer(provider: EmailProvider): IMailer;
  /**
   * Asked by an automation's email step before it queues the send, so the
   * run waits at the step while the limit is full instead of moving on past
   * an email that has not gone out. Absent: never full.
   */
  capacity?: SendCapacity;
}

/**
 * Whether a project's next send of this stream fits the host's sending
 * limit now (managed, IHO-106). `null`: it does. `retryAt`: the limit is full
 * until then. Only a hint for the automation step: the mailer decides at
 * send time and may still return `deferUntil`.
 */
export interface SendCapacity {
  check(input: { projectId: number; stream: SendStream }): Promise<{ retryAt: Date } | null>;
}

export interface IMailer {
  send(options: SendMailOptions): Promise<SendMailResult>;
  /** One cheap call that tells whether the credentials work; never throws. */
  verify?(): Promise<KeyCheck>;
}

/** Phone numbers a project must not text (`phone_suppressions`). */
export interface IPhoneSuppressionRepository {
  find(projectId: number, phone: string): Promise<PhoneSuppression | null>;
  /** Blocks the number; a number already blocked takes the new reason. */
  add(data: Pick<PhoneSuppression, "projectId" | "phone" | "reason"> & { detail?: string | null }): Promise<PhoneSuppression>;
  /** Unblocks the number (only a block of `reason`, when given). True when there was one. */
  remove(projectId: number, phone: string, reason?: PhoneSuppression["reason"]): Promise<boolean>;
  findByProject(projectId: number): Promise<PhoneSuppression[]>;
}

/** One SMS to send. */
export interface SendSmsOptions {
  /** The recipient's phone in E.164. */
  to: string;
  /** The message, with its merge tags already filled. */
  text: string;
  /** Where the provider reports what became of the message, when the host has such a route. */
  statusCallback?: string;
}

export type SendSmsResult =
  | {
      success: true;
      /** The provider's id of the message: what its status reports name. */
      messageId: string;
      /** SENT, or DELIVERED when the provider already knows. */
      status: Extract<MessageLog["status"], "SENT" | "DELIVERED">;
      /** Parts billed, when the provider says. */
      segments?: number | null;
      /** The provider's answer, trimmed, for the log. Never the message text. */
      raw?: Record<string, unknown>;
    }
  | {
      success: false;
      error: string;
      /** A retry cannot change it (a bad number, a refused sender): the step fails at once. */
      permanent: boolean;
      /**
       * The provider refuses this number for good: the recipient opted out,
       * or it is not a number that gets SMS. The number is then blocked in
       * the project and later SMS steps skip it.
       */
      block?: PhoneSuppression["reason"];
      raw?: Record<string, unknown>;
    };

/** Sends SMS through one provider account; the SMS counterpart of `IMailer`. */
export interface ISmsSender {
  /** Never throws: a failure is a result. */
  send(options: SendSmsOptions): Promise<SendSmsResult>;
  /** One cheap call that tells whether the credentials work; never throws. */
  verify?(): Promise<KeyCheck>;
}

export interface ISuppressionRepository {
  create(data: Omit<Suppression, "id" | "createdAt">): Promise<Suppression>;
  findByProjectAndEmail(
    projectId: number,
    email: string,
  ): Promise<Suppression | null>;
  findByProject(projectId: number): Promise<Suppression[]>;
  findById(id: number): Promise<Suppression | null>;
  delete(id: number): Promise<void>;
  /**
   * Why `email` must not be mailed in this project, or null. Either a row of
   * the suppression list (bounce, complaint, unsubscribe of an address that
   * is not a contact) or a contact who unsubscribed: unsubscribing a contact
   * only flags the contact, so the list alone missed them. The send worker's
   * one check before every message.
   */
  findSendBlock(projectId: number, email: string): Promise<{ reason: Suppression["reason"] } | null>;
}

export interface IEmailProviderRepository {
  findById(id: number): Promise<EmailProvider | null>;
  findAll(): Promise<EmailProvider[]>;
  /** Rows owned by the user personally (no organization). */
  listForUser(userId: string): Promise<EmailProvider[]>;
  /** Rows owned by the organization. */
  listForOrganization(organizationId: string): Promise<EmailProvider[]>;
  create(
    data: Omit<EmailProvider, "id" | "createdAt" | "updatedAt">,
  ): Promise<EmailProvider>;
  update(
    id: number,
    data: Partial<Omit<EmailProvider, "id" | "createdAt" | "updatedAt">>,
  ): Promise<EmailProvider | null>;
  delete(id: number): Promise<void>;
}

export interface IUserRepository {
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  create(data: {
    name: string;
    email: string;
    passwordHash: string;
  }): Promise<User>;
}

export interface IProjectRepository {
  create(data: {
    name: string;
    description?: string | null;
    userId?: string | null;
    organizationId?: string | null;
  }): Promise<Project>;

  findById(id: number): Promise<Project | null>;

  findAll(): Promise<Project[]>;

  /** Rows owned by the user personally (no organization). */
  listForUser(userId: string): Promise<Project[]>;
  /** Rows owned by the organization. */
  listForOrganization(organizationId: string): Promise<Project[]>;
  update(
    id: number,
    data: Partial<Omit<Project, "id" | "createdAt" | "updatedAt">>,
  ): Promise<Project | null>;
  delete(id: number): Promise<void>;
}

export interface IEmailTemplateRepository {
  create(input: CreateEmailTemplateInput): Promise<EmailTemplate>;

  findById(id: number): Promise<EmailTemplate | null>;
  findByProject(projectId: number): Promise<EmailTemplate[]>;
  /** Newest first: at most `limit` templates with an id below `beforeId` (all when null). */
  findPageByProject(projectId: number, limit: number, beforeId: number | null): Promise<EmailTemplate[]>;
  /** How many templates the project has. */
  countByProject(projectId: number): Promise<number>;
  update(input: UpdateEmailTemplateInput): Promise<EmailTemplate | null>;
  delete(id: number): Promise<void>;
}

/** A stored `Idempotency-Key`: the request it was first used for and, once done, the answer. */
export interface IdempotencyRecord {
  id: number;
  operation: string;
  requestHash: string;
  /** Null while the first request is still running. */
  statusCode: number | null;
  response: unknown;
  createdAt: Date;
}

/** `Idempotency-Key`s of API v1, per project. */
export interface IApiIdempotencyRepository {
  /**
   * Takes `key` for a new request, after deleting the project's keys created
   * before `expiredBefore`. When the key is already held, returns its record.
   */
  claim(
    data: { projectId: number; key: string; operation: string; requestHash: string },
    expiredBefore: Date,
  ): Promise<{ claimed: true; id: number } | { claimed: false; record: IdempotencyRecord }>;
  /** Stores the answer to replay for retries. */
  complete(id: number, statusCode: number, response: unknown): Promise<void>;
  /** Frees the key (the request failed, so a retry should run again). */
  release(id: number): Promise<void>;
}

/** A template's version history. Versions are only ever added. */
export interface ITemplateVersionRepository {
  /** The newest version, or null when the template has none yet. */
  latest(templateId: number): Promise<EmailTemplateVersion | null>;
  /** Stores the next version (the highest number plus one). */
  append(data: NewEmailTemplateVersion): Promise<EmailTemplateVersion>;
  /** Newest first, at most `limit`. */
  listByTemplate(templateId: number, limit: number): Promise<EmailTemplateVersionSummary[]>;
  findById(id: number): Promise<EmailTemplateVersion | null>;
}

export interface ISavedRowRepository {
  findById(id: number): Promise<SavedRow | null>;
  findByUser(userId: string): Promise<SavedRow[]>;
  create(data: {
    userId: string;
    projectId?: number | null;
    name: string;
    data: unknown;
  }): Promise<SavedRow>;
  delete(id: number): Promise<void>;
}

export interface ContactRepository {
  upsert(data: {
    projectId: number;
    email: string;
    name?: string | null;
  }): Promise<Contact>;

  findByProject(projectId: number): Promise<Contact[]>;
  findById(id: number): Promise<Contact | null>;
  findByEmail(projectId: number, email: string): Promise<Contact | null>;
  /** Like `findByEmail`, whatever the case of the letters; of several such contacts the exact one, then the oldest. */
  findByEmailAnyCase(projectId: number, email: string): Promise<Contact | null>;
  /** Writes these attributes into `meta` and leaves its others as they are, in one statement: two writers do not undo each other. */
  mergeAttributes(id: number, attributes: Record<string, unknown>): Promise<void>;
  /** Top-level attribute keys (`meta`) of the project's latest `sample` contacts, sorted. */
  attributeKeys(projectId: number, sample: number): Promise<string[]>;
  /** Whether any contact of the project has a phone number. Optional: without it nobody warns about SMS steps that reach no one. */
  anyWithPhone?(projectId: number): Promise<boolean>;
  /** Marks the contact unsubscribed, with the time. */
  unsubscribe(id: number): Promise<void>;
  update(
    id: number,
    data: Partial<Omit<Contact, "id" | "projectId" | "createdAt">>,
  ): Promise<Contact | null>;
}

/** Contacts to look at: the Contacts page and a contact's timeline. Nothing here is used to send. */
export interface IContactDirectoryRepository {
  /** Newest first. */
  list(projectId: number, filter: ContactListFilter): Promise<ContactListItem[]>;
  count(projectId: number, filter?: Pick<ContactListFilter, "search" | "segmentId">): Promise<number>;
  /**
   * The contact's events, messages and automation runs in one list, newest
   * first. As far back as the logs go: retention deletes events and messages.
   */
  timeline(
    contact: Pick<Contact, "id" | "projectId" | "email">,
    options: { limit: number; after?: ContactTimelineCursor },
  ): Promise<{ entries: ContactTimelineEntry[]; last: ContactTimelineCursor | null }>;
}

/** Segments, who is in them, and the reads that keep them up to date. */
export interface ISegmentRepository {
  /** Sorted by name. */
  findByProject(projectId: number): Promise<SegmentSummary[]>;
  findById(id: number): Promise<Segment | null>;
  countMembers(id: number): Promise<number>;
  /** The segments a contact is in, by name. */
  ofContact(contactId: number): Promise<Array<Pick<Segment, "id" | "name">>>;
  anyInProject(projectId: number): Promise<boolean>;
  /** Of every project, by id, for the hourly check. */
  listAll(options: { afterId: number; limit: number }): Promise<Segment[]>;
  /** Created `building`. Null when the project has a segment of this name. */
  create(data: Pick<Segment, "projectId" | "name" | "rules">): Promise<Segment | null>;
  /** With `rules` the segment goes back to `building`, one revision up. */
  update(id: number, data: { name?: string; rules?: Segment["rules"] }): Promise<Segment | null>;
  /** With its members. */
  delete(id: number): Promise<void>;
  /** The build of this revision goes on. False when it is no longer wanted. */
  touchBuild(id: number, revision: number): Promise<boolean>;
  /** `ready`, with time counted up to `checkedAt`. */
  finishBuild(id: number, revision: number, checkedAt: Date): Promise<void>;
  markChecked(id: number, revision: number, checkedAt: Date): Promise<void>;
  /** By id, starting after `afterId`. */
  contactIds(projectId: number, options: { afterId: number; limit: number }): Promise<number[]>;
  /** Contacts (of `contactIds`, when given) with what each did of `events`; newest first, starting before `beforeId`. */
  contactsWithHistory(
    projectId: number,
    options: { events: readonly string[]; contactIds?: readonly number[]; beforeId?: number; limit: number },
  ): Promise<Array<{ contact: Contact; history: ContactHistory }>>;
  /** Contacts whose last `event` was at `from` or later and before `before`; by id, starting after `afterId`. */
  lastDidBetween(
    projectId: number,
    options: { event: string; from: Date; before: Date; afterId: number; limit: number },
  ): Promise<Array<{ contactId: number; lastAt: Date }>>;
  /**
   * Puts the contacts into the project's segments (or only `segmentIds`)
   * that `matches` says they belong in, and takes them out of the others.
   * Contacts are locked and read afresh meanwhile, so of two at once for one
   * contact the later one sees what the first did. Returns what changed;
   * a change that is not silent is noted down with it, until `forgetChange`.
   */
  evaluate(
    options: { projectId: number; contactIds: readonly number[]; segmentIds?: readonly number[]; silent?: boolean },
    matches: (segment: Segment, contact: Contact, history: ContactHistory) => boolean,
  ): Promise<SegmentChange[]>;
  /** Noted changes from before `before` that nobody was told of: their process stopped in between. Oldest first. */
  untoldChanges(before: Date, limit: number): Promise<Array<SegmentChange & { projectId: number; id: number }>>;
  forgetChange(id: number): Promise<void>;
}

/** Told that a contact's fields or attributes changed, or that they did something. Never throws. */
export type ContactChangeListener = (projectId: number, contactId: number) => Promise<void>;

/**
 * Told when a contact may no longer get mail: they unsubscribed, or a
 * bounce or spam report put the address on the suppression list. Automations
 * end the contact's lifecycle runs. A listener that throws is logged by the
 * caller and never stops the unsubscribe or the webhook.
 */
export type ContactBlockedListener = (event: {
  projectId: number;
  email: string;
  reason: "UNSUBSCRIBE" | "BOUNCE" | "SPAM";
}) => Promise<void>;

/**
 * The event log (`contact_events`): every event a contact did, kept for the
 * project's log retention. Automations read it ("did this contact do X").
 */
export interface IContactEventRepository {
  /**
   * Stores the event. When the project already has an event with this
   * idempotency key, stores nothing and returns null: the caller must not
   * dispatch it again.
   */
  record(data: {
    projectId: number;
    contactId: number;
    name: string;
    payload: Record<string, unknown>;
    idempotencyKey?: string | null;
  }): Promise<ContactEvent | null>;
  /** The event stored with this key in the project, if any. */
  findByIdempotencyKey(projectId: number, idempotencyKey: string): Promise<ContactEvent | null>;
  /** Removes a stored event that started nothing, so that its idempotency key can be used again and it is not counted twice. */
  forget(id: number): Promise<void>;
  /** Whether the contact did `name` at or after `since`; also when retention has deleted the event since. */
  existsSince(contactId: number, name: string, since: Date): Promise<boolean>;
  /** The contact's `name` events at or after `since`, newest first, at most `limit`. */
  listSince(contactId: number, name: string, since: Date, limit: number): Promise<ContactEvent[]>;
  /** Top-level payload keys of the project's latest `sample` events named `name`, sorted. */
  payloadKeys(projectId: number, name: string, sample: number): Promise<string[]>;
  /** The same keys with every type their values had, one row per pair, sorted by key. `date`: text that is an ISO date. */
  payloadFieldTypes(projectId: number, name: string, sample: number): Promise<PayloadFieldType[]>;
  /**
   * How many events of each name the project has in the log and when the
   * last one came, most recent first, at most `limit`. With `names`, only
   * those (a name the log does not have is left out).
   */
  eventStats(projectId: number, options: { names?: string[]; limit: number }): Promise<EventStat[]>;
  /**
   * Like `eventStats`, with how many came in the 7 and 30 days before `now`
   * instead of the whole log. The log may hold less than 30 days: the caller
   * knows the retention.
   */
  eventActivity(projectId: number, options: { names?: string[]; limit: number; now: Date }): Promise<EventActivity[]>;
}

/** What a payment brought to an automation, or a refund took back. */
export interface RevenueEntry {
  projectId: number;
  contactId: number;
  /** ISO 4217, uppercase. */
  currency: string;
  /** In the currency's smallest unit, above 0. */
  amountMinor: number;
  /** Names the event in the project: the same one twice counts once. */
  eventKey: string;
}

/**
 * Automation revenue (`workflow_revenue`). Payments and refunds are rows of
 * their own; neither is touched by the log retention.
 */
export interface IRevenueRepository {
  /**
   * Gives the payment to the automation email the contact clicked last, if
   * that was between `clickedSince` and `paidAt`, both included. False when
   * there was no such click, or the event is counted already.
   */
  recordPayment(
    payment: RevenueEntry & {
      paidAt: Date;
      clickedSince: Date;
      /** The connected service it came from; null for the user's own app. */
      provider: IntegrationProvider | null;
      /** The service's id of the payment, for its refunds. */
      paymentId: string | null;
      testMode: boolean;
    },
  ): Promise<boolean>;
  /**
   * Takes a refund off the payment it is for, never more than is left of it,
   * on the payment's own date. With `of`, that is the counted payment with
   * one of the ids; without, the contact's last own-app payment up to
   * `refundedAt` in this currency with something left. False when no counted
   * payment fits, or the event is counted already.
   */
  recordRefund(
    refund: RevenueEntry & {
      refundedAt: Date;
      of: { provider: IntegrationProvider; paymentIds: readonly string[] } | null;
    },
  ): Promise<boolean>;
  /**
   * The revenue of an automation, or of all of a project's, by email step,
   * variant and currency: what was paid at or after `since` (ever, without
   * it). Payments in test mode only from `testProviders`.
   */
  sums(
    of: { workflowId: number } | { projectId: number },
    options: { since?: Date; testProviders: readonly IntegrationProvider[] },
  ): Promise<RevenueSum[]>;
}

export interface RevenueSum extends RevenueAmount {
  nodeId: string;
  /** Empty for a step that is not an A/B test. */
  variant: string;
  /** Of `payments`, those in test mode. */
  testPayments: number;
}

export interface PayloadFieldType {
  key: string;
  type: EventFieldType | "null";
}

/** One event name's recent activity in a project's event log. */
export interface EventActivity {
  name: string;
  last7Days: number;
  last30Days: number;
  lastSeenAt: Date;
}

/** One event name in a project's event log (within its retention). */
export interface EventStat {
  name: string;
  count: number;
  lastSeenAt: Date;
}

/** The events a project described (`event_definitions`), by name. */
export interface IEventDefinitionRepository {
  /** Sorted by name. */
  findByProject(projectId: number): Promise<EventDefinition[]>;
  findByName(projectId: number, name: string): Promise<EventDefinition | null>;
  /** Null when the project already has a definition with this name; that one is left as it is. */
  create(
    data: Pick<EventDefinition, "projectId" | "name" | "source"> &
      Partial<Pick<EventDefinition, "description" | "fields" | "lastSeenAt">>,
  ): Promise<EventDefinition | null>;
  /** Changes the given parts; null when there is no such definition. */
  update(
    projectId: number,
    name: string,
    data: Partial<Pick<EventDefinition, "source" | "description" | "fields">>,
  ): Promise<EventDefinition | null>;
  /** Whether there was one to delete. The events in the log stay. */
  delete(projectId: number, name: string): Promise<boolean>;
  /**
   * Notes that the event came at `at`. Writes only when the stored time is
   * more than `minIntervalMs` older, so a busy event does not rewrite its row
   * on every request. An event nobody described is left alone.
   */
  markSeen(projectId: number, name: string, at: Date, minIntervalMs: number): Promise<void>;
}

/** The services connected to a project (`integrations`) and the log of their webhooks. */
export interface IIntegrationRepository {
  findById(id: number): Promise<Integration | null>;
  /** Sorted by provider. */
  findByProject(projectId: number): Promise<Integration[]>;
  /** Null when the project already has this provider connected; that one is left as it is. */
  create(
    data: Pick<Integration, "projectId" | "provider"> & Partial<Pick<Integration, "config" | "status">>,
  ): Promise<Integration | null>;
  /** Changes the given parts (`config` as a whole); null when there is no such integration. */
  update(
    id: number,
    data: Partial<Pick<Integration, "config" | "status" | "lastEventAt" | "lastError" | "customerImport">>,
  ): Promise<Integration | null>;
  /** Whether there was one to delete. Its webhook log goes with it. */
  delete(id: number): Promise<boolean>;
  /** Adds to the webhook log and drops what is past the latest `keep` (default `INTEGRATION_WEBHOOKS_KEPT`). */
  recordWebhook(
    data: Pick<IntegrationWebhook, "integrationId" | "externalId" | "type" | "outcome"> &
      Partial<Pick<IntegrationWebhook, "event" | "detail">>,
    keep?: number,
  ): Promise<IntegrationWebhook>;
  /** Newest first. */
  listWebhooks(integrationId: number, limit: number): Promise<IntegrationWebhook[]>;
  findSubscription(integrationId: number, externalId: string): Promise<IntegrationSubscription | null>;
  /** Remembers the subscription as it is now, unless a later state of it is known already. */
  saveSubscription(integrationId: number, subscription: IntegrationSubscription): Promise<void>;
}

export interface IApiKeyRepository {
  /** The key whose stored hash matches (`hashApiKey`). */
  findByHash(keyHash: string): Promise<ApiKey | null>;
  /**
   * A key still stored in the clear, from before hashing. Rows are moved to
   * hashes by `db:hash-api-keys`; until then this keeps them authenticating.
   */
  findLegacyByKey(key: string): Promise<ApiKey | null>;
  findByProject(projectId: number): Promise<ApiKey[]>;
  findById(id: number): Promise<ApiKey | null>;
  create(data: {
    projectId: number;
    name: string;
    keyHash: string;
    prefix: string;
    permissions: ApiPermission[];
  }): Promise<ApiKey>;
  updateLastUsed(id: number): Promise<void>;
  delete(id: number): Promise<void>;
}

export interface ICampaignRepository {
  create(
    data: Omit<Campaign, "id" | "createdAt" | "updatedAt">,
  ): Promise<Campaign>;
  findById(id: number): Promise<Campaign | null>;
  findByProject(projectId: number): Promise<Campaign[]>;
  /** The trigger that uses the template, if any. */
  findByTemplateId(templateId: number): Promise<Campaign | null>;
  /** The project's triggers (TRIGGERED campaigns), newest first, below `beforeId` when given. */
  findTriggeredPage(projectId: number, limit: number, beforeId: number | null): Promise<Campaign[]>;
  /** How many triggers (TRIGGERED campaigns) the project has. */
  countTriggered(projectId: number): Promise<number>;
  update(
    id: number,
    data: Partial<
      Omit<Campaign, "id" | "projectId" | "createdAt" | "updatedAt">
    >,
  ): Promise<Campaign | null>;
  delete(id: number): Promise<void>;

  logEvent(
    data: Omit<CampaignEvent, "id" | "occurredAt">,
  ): Promise<CampaignEvent>;
  getEventsByCampaign(campaignId: number): Promise<CampaignEvent[]>;
  getPaginatedEventsByCampaign(
    campaignId: number,
    options: {
      page: number;
      pageSize: number;
      type?: string;
      search?: string;
    },
  ): Promise<{ events: CampaignEvent[]; total: number }>;
  getEventStatsByCampaign(campaignId: number): Promise<{
    opens: { unique: number; total: number };
    clicks: { unique: number; total: number };
  }>;
  getLinkStatsByCampaign(campaignId: number): Promise<LinkStat[]>;
  getTimeSeriesStatsByCampaign(
    campaignId: number,
    options: {
      interval: "hour" | "day";
      days?: number;
    },
  ): Promise<TimeSeriesData[]>;
}

export interface ITriggeredSendLogRepository {
  create(
    data: Omit<TriggeredSendLog, "id" | "sentAt">,
  ): Promise<TriggeredSendLog>;
  /**
   * Like `create`, once per `dedupeKey`: a second call with the key returns
   * the first row (`created: false`) and counts nothing.
   */
  createOnce(
    data: Omit<TriggeredSendLog, "id" | "sentAt">,
    dedupeKey: string,
  ): Promise<{ log: TriggeredSendLog; created: boolean }>;
  findByDedupeKey(dedupeKey: string): Promise<TriggeredSendLog | null>;
  /**
   * Whether the email of this log row was opened (`OPEN`) or clicked
   * (`CLICK`): an event of its campaign, for its address, at or after its
   * send. Events do not carry the log id, so a later send of the same
   * trigger to the same address counts too.
   */
  hasEngagement(logId: number, type: "OPEN" | "CLICK"): Promise<boolean>;
  /**
   * Automation emails (rows with a `workflowExecutionId`) of the project's
   * triggers sent to `email` at or after `since`: the frequency cap's count.
   */
  countAutomationSends(projectId: number, email: string, since: Date): Promise<number>;
  findById(id: number): Promise<TriggeredSendLog | null>;
  update(
    id: number,
    data: Partial<Omit<TriggeredSendLog, "id" | "sentAt">>,
  ): Promise<TriggeredSendLog | null>;
  findByProviderMessageId(
    providerMessageId: string,
  ): Promise<TriggeredSendLog | null>;
  findLatestByCampaignAndEmail(
    campaignId: number,
    email: string,
  ): Promise<TriggeredSendLog | null>;
  getStatsByCampaign(campaignId: number): Promise<{
    sent: number;
    delivered: number;
    errors: number;
  }>;
}

/** Dashboard figures over a set of projects the caller was already allowed to see. */
export interface IDashboardRepository {
  getGlobalStats(projectIds: number[]): Promise<DashboardStats>;
  getActivityStats(projectIds: number[], days: number): Promise<DashboardActivity[]>;
  getRecentEvents(projectIds: number[], limit: number): Promise<DashboardEvent[]>;
}

export interface IWorkflowRepository {
  create(
    data: Omit<Workflow, "id" | "createdAt" | "updatedAt">,
  ): Promise<Workflow>;
  /**
   * A draft with its graph, all or nothing, as an item of the project's
   * lifecycle plan. Null when the project has that item already.
   */
  createPlanItem(
    data: Pick<Workflow, "projectId" | "name" | "description" | "settings"> & { planItem: string },
    nodes: Omit<WorkflowNode, "workflowId">[],
    edges: Omit<WorkflowEdge, "workflowId">[],
  ): Promise<Workflow | null>;
  findById(id: number): Promise<Workflow | null>;
  findByProject(projectId: number): Promise<Workflow[]>;
  /** Newest first: at most `limit` workflows with an id below `beforeId` (all when null). */
  findPageByProject(projectId: number, limit: number, beforeId: number | null): Promise<Workflow[]>;
  /** How many workflows the project has. */
  countByProject(projectId: number): Promise<number>;
  update(
    id: number,
    data: Partial<
      Omit<Workflow, "id" | "projectId" | "createdAt" | "updatedAt">
    >,
  ): Promise<Workflow | null>;
  delete(id: number): Promise<void>;

  // Graph data
  getNodes(workflowId: number): Promise<WorkflowNode[]>;
  getEdges(workflowId: number): Promise<WorkflowEdge[]>;
  saveGraph(
    workflowId: number,
    nodes: Omit<WorkflowNode, "workflowId">[],
    edges: Omit<WorkflowEdge, "workflowId">[],
  ): Promise<void>;

  // Versions
  /**
   * Stores `graph` as the workflow's next version and makes it the active
   * one (`activeVersionId`, `triggerEvent` from its trigger node), in one
   * transaction.
   */
  publishVersion(
    workflowId: number,
    graph: WorkflowGraphSnapshot,
    settings?: WorkflowSettings,
  ): Promise<WorkflowVersion>;
  getVersion(id: number): Promise<WorkflowVersion | null>;
  /**
   * Stores `graph` as a test version (numbered -1, -2, … per workflow): a
   * snapshot of the draft a test run executes. Never active.
   */
  createTestVersion(
    workflowId: number,
    graph: WorkflowGraphSnapshot,
    settings?: WorkflowSettings,
  ): Promise<WorkflowVersion>;
  /**
   * Secrets inside step data (HTTP request header values): sealed with the
   * repositories' `SecretCipher` before the graph is stored, opened by the
   * engine when the step runs. `openSecret` is null when the token cannot be
   * opened (another key, altered).
   */
  sealSecret(value: string): Promise<string>;
  openSecret(token: string): Promise<string | null>;
  /** ACTIVE workflows of the project whose active version's trigger listens for `eventName`. */
  findActiveByTrigger(projectId: number, eventName: string): Promise<Workflow[]>;
  /**
   * Automations of the project that would start on `eventName` but are not
   * live: drafts and paused ones whose saved trigger listens for it. For the
   * events API to say why nothing started. At most 5, oldest first.
   */
  findIdleByTrigger(projectId: number, eventName: string): Promise<Array<Pick<Workflow, "id" | "name" | "status">>>;
  /**
   * Steps and settings of every automation of the project that is not
   * archived, oldest first: to find what they refer to without reading them
   * one by one.
   */
  findStepsByProject(projectId: number): Promise<WorkflowSteps[]>;
  /** ACTIVE workflows of every project whose trigger is "event stopped", by id. */
  findLiveStopped(options: { afterId: number; limit: number }): Promise<Array<{ id: number; projectId: number; activeVersionId: number; checkedAt: Date | null }>>;
  /** Up to when it was looked who stopped. */
  markStoppedChecked(id: number, at: Date): Promise<void>;
}

/** An automation's steps, without its edges. */
export interface WorkflowSteps extends Pick<Workflow, "id" | "name" | "status"> {
  draft: { nodes: WorkflowGraphSnapshot["nodes"]; settings: WorkflowSettings };
  /** What its runs follow: the active version of a live or paused automation, which a later draft may differ from. */
  live: { nodes: WorkflowGraphSnapshot["nodes"]; settings: WorkflowSettings } | null;
}

/** A new run: always RUNNING, at its trigger step. */
export interface NewWorkflowExecution {
  workflowId: number;
  contactId: number;
  versionId: number;
  context: ExecutionContext;
  /** The trigger step. */
  currentNodeId: string;
  /** The version's goal event, if it has one. */
  goalEvent?: string | null;
  /** A test run: no unique RUNNING slot, not counted, not in stats. */
  isTest?: boolean;
}

/** Filters of the runs list. */
export interface WorkflowRunFilter {
  status?: WorkflowExecution["status"];
  contactId?: number;
  /** Include test runs (default: only real ones). */
  includeTests?: boolean;
  limit: number;
  /** Runs with an id below this (the previous page's last id). */
  beforeId?: number;
}

/** A page of an automation's send log. */
export interface WorkflowSentFilter {
  channel?: "email" | "sms";
  limit: number;
  /** The previous page's last message: the page starts after it. */
  after?: { sentAt: Date; channel: "email" | "sms"; id: number };
}

/** The step row to close (COMPLETED by default) in the same transaction as a cursor move or an end. */
export interface CompleteStep {
  id: number;
  status?: "COMPLETED" | "SKIPPED";
  result?: Record<string, unknown> | null;
}

/**
 * Runs and their steps. Every change of a run's state is guarded by the
 * state it expects (`RUNNING`, the cursor at `from`): whoever gets `true`
 * back owns the transition, a stale caller gets `false` and does nothing.
 */
export interface IWorkflowExecutionRepository {
  /**
   * Inserts a RUNNING run; null when the contact already has one in this
   * workflow (the unique index decides; a test run never conflicts).
   */
  create(data: NewWorkflowExecution): Promise<WorkflowExecution | null>;
  findById(id: number): Promise<WorkflowExecution | null>;
  /** The contact's RUNNING run of the workflow (not a test run). */
  findRunningByContact(
    workflowId: number,
    contactId: number,
  ): Promise<WorkflowExecution | null>;

  /** Moves a RUNNING run's cursor from `from` to `to`, due at `wakeAt`; completes `completeStep` in the same transaction. */
  moveCursor(
    id: number,
    move: { from: string; to: string; wakeAt: Date; completeStep?: CompleteStep },
  ): Promise<boolean>;
  /**
   * Ends a RUNNING run (only while its cursor is at `from`, when given);
   * completes `completeStep` in the same transaction.
   */
  finish(
    id: number,
    end: {
      status: Exclude<WorkflowExecution["status"], "RUNNING">;
      exitReason: ExecutionExitReason;
      from?: string;
      completeStep?: CompleteStep;
    },
  ): Promise<boolean>;

  /**
   * RUNNING runs whose cursor step was due before `before`: their job may be
   * lost (Redis restart, a crash between the cursor move and the queue add).
   * Oldest first, at most `limit`.
   */
  findDue(before: Date, limit: number): Promise<Array<{ id: number; currentNodeId: string; generation: number }>>;
  /** The contact's RUNNING runs waiting for `eventName` (a Wait for event step). */
  findWaiting(contactId: number, eventName: string): Promise<WorkflowExecution[]>;
  /** The contact's RUNNING runs whose goal is `eventName`. */
  findByGoal(contactId: number, eventName: string): Promise<WorkflowExecution[]>;
  /**
   * The run at `nodeId` starts waiting for `event` until `wakeAt` (the
   * timeout). False when it is not RUNNING at that step or already waits.
   */
  startWait(id: number, wait: { nodeId: string; event: string; wakeAt: Date }): Promise<boolean>;
  /**
   * Ends the wait: whoever gets true (the event or the timeout) picks the
   * branch. False when the run no longer waits for `event` at `nodeId`.
   */
  resolveWait(id: number, wait: { nodeId: string; event: string }): Promise<boolean>;
  /**
   * `restart` entry (D4): moves a RUNNING run back to its trigger step on
   * `versionId`, with a fresh `context`, the next generation and a new
   * start time; any wait ends. Null when it is no longer RUNNING; else the
   * updated run.
   */
  restart(
    id: number,
    data: { versionId: number; context: ExecutionContext; currentNodeId: string; goalEvent: string | null },
  ): Promise<WorkflowExecution | null>;
  /** Stores a step's output in the run's context (`context.steps[nodeId]`). */
  setStepOutput(id: number, nodeId: string, output: unknown): Promise<void>;
  /**
   * Cancels the contact's RUNNING runs (of one workflow, when given; only
   * runs of lifecycle versions, with `lifecycleOnly`); their ids.
   */
  cancelRunning(
    contactId: number,
    options: { workflowId?: number; exitReason: ExecutionExitReason; lifecycleOnly?: boolean },
  ): Promise<number[]>;
  /** Cancels one RUNNING run; false when it already ended. */
  cancel(id: number, exitReason: ExecutionExitReason): Promise<boolean>;
  /** When the contact's latest real (not test) run of the workflow started; null when never. */
  lastStartedAt(workflowId: number, contactId: number): Promise<Date | null>;
  /** The workflow's real runs by outcome (test runs are left out); only runs started since `since`, when given. */
  getRunStats(workflowId: number, since?: Date): Promise<WorkflowRunStats>;
  /**
   * The workflow's chart over `period` (UTC buckets, empty ones included):
   * runs started, message steps completed (steps whose type in the run's
   * version is one of `messageStepTypes`) and goals reached. No test runs.
   */
  getReportSeries(
    workflowId: number,
    period: import("./domain").WorkflowReportPeriod,
    messageStepTypes: readonly string[],
    /** Email opens and clicks in the daily buckets; off for a channel without them. Default on. */
    options?: { engagement?: boolean },
  ): Promise<import("./domain").WorkflowReportPoint[]>;
  /**
   * Each step's message counters (`workflow_daily_stats`) summed over the
   * UTC days from `sinceDay` (`YYYY-MM-DD`) to today.
   */
  getMessageStats(
    workflowId: number,
    sinceDay: string,
  ): Promise<Array<import("./domain").WorkflowMessageStats & { nodeId: string }>>;
  /** The A/B test step's state; null until the test starts. */
  getAbTest(workflowId: number, nodeId: string): Promise<import("./domain").WorkflowAbTestState | null>;
  /** The workflow's A/B test states, every step's. */
  listAbTests(workflowId: number): Promise<import("./domain").WorkflowAbTestState[]>;
  /** Starts the step's test now, once: a second call keeps the first start. */
  startAbTest(workflowId: number, nodeId: string): Promise<void>;
  /** Sets (or clears, with null) the step's winner; starts the test record if there is none. */
  setAbTestWinner(workflowId: number, nodeId: string, winner: string | null): Promise<import("./domain").WorkflowAbTestState>;
  /**
   * Each A/B variant's results over the whole test, for every step of the
   * workflow: runs per variant and goals (from the step rows), delivery and
   * engagement (from the daily counters). Test runs left out.
   */
  getAbVariantResults(workflowId: number): Promise<Array<import("./domain").WorkflowAbVariantResult & { nodeId: string }>>;
  /** What the workflow's real runs sent (email and SMS logs), newest first; see `WorkflowSentFilter`. */
  listSentMessages(workflowId: number, filter: WorkflowSentFilter): Promise<import("./domain").WorkflowSentMessage[]>;
  /** The workflow's runs, newest first, with the contact's email. */
  listRuns(workflowId: number, filter: WorkflowRunFilter): Promise<WorkflowRunSummary[]>;
  /** The contact's runs in every workflow, newest first, with the workflow's name. */
  listContactRuns(contactId: number, limit: number): Promise<WorkflowRunSummary[]>;

  /**
   * The step's row in the run, created PENDING on first call. A redelivered
   * job gets the existing row back: COMPLETED means the side effect is done.
   */
  claimStep(executionId: number, nodeId: string, generation?: number): Promise<WorkflowStepExecution>;
  updateStepExecution(
    id: number,
    data: Partial<Omit<WorkflowStepExecution, "id" | "startedAt">>,
  ): Promise<void>;
  /** The run's step rows, oldest first; of one generation when given. */
  getStepExecutions(executionId: number, generation?: number): Promise<WorkflowStepExecution[]>;
  /** Steps by status, without test runs; only steps started since `since`, when given (`active` counts every waiting step). */
  getNodeStats(
    workflowId: number,
    since?: Date,
  ): Promise<import("./domain").WorkflowNodeStats[]>;
}

/**
 * What the daily retention job deletes with. Each delete removes at most
 * `limit` rows and returns how many it removed, so the job works in batches
 * and never holds one long transaction over a large table.
 */
/** The send log of channels that are not email (`message_logs`). */
export interface IMessageLogRepository {
  create(data: NewMessageLog): Promise<MessageLog>;
  /**
   * Like `create`, once per `dedupeKey`: a second call with the key returns
   * the first row (`created: false`), so a redelivered job does not send again.
   */
  createOnce(data: NewMessageLog, dedupeKey: string): Promise<{ log: MessageLog; created: boolean }>;
  findById(id: number): Promise<MessageLog | null>;
  findByDedupeKey(dedupeKey: string): Promise<MessageLog | null>;
  /** How a provider's status webhook finds the message it reports on. */
  findByProviderMessageId(providerMessageId: string): Promise<MessageLog | null>;
  update(
    id: number,
    data: Partial<Pick<MessageLog, "status" | "providerId" | "providerMessageId" | "error" | "segments" | "data">>,
  ): Promise<MessageLog | null>;
  /**
   * Writes what a provider said about a message, in whichever order its
   * answers arrive: the status only moves forward (PENDING, then SENT, then
   * DELIVERED or FAILED, which are final), and `error` moves with it; the
   * provider's message id is kept once known; `data` is merged into what is
   * there. So a "sent" that comes after "delivered" changes nothing, and the
   * send's own answer cannot undo a status callback that beat it.
   */
  record(
    id: number,
    data: Partial<Pick<MessageLog, "status" | "providerMessageId" | "error" | "segments">> & {
      data?: Record<string, unknown>;
    },
  ): Promise<MessageLog | null>;
  /** Every message of an automation run, oldest first. */
  listByExecution(workflowExecutionId: number): Promise<MessageLog[]>;
  /**
   * Automation messages of the project to `recipient` at or after `since`,
   * for a frequency cap: test runs and refused sends are not counted. All
   * channels of this log unless `channel` is given.
   */
  countAutomationSends(projectId: number, recipient: string, since: Date, channel?: MessageChannel): Promise<number>;
}

export interface ILogRetentionRepository {
  /** Whether the daily statistics were backfilled (`pnpm db:backfill-stats`); nothing is deleted before. */
  isStatsBackfilled(): Promise<boolean>;
  /** Every project id, the job's work list. */
  listProjectIds(): Promise<number[]>;
  /**
   * Send log rows of the project's campaigns sent before `before`. A PENDING
   * row sent at or after `keepPendingSince` stays: its email may still be
   * on its way through the queue.
   */
  deleteSendLogs(
    projectId: number,
    options: { before: Date; keepPendingSince: Date; limit: number },
  ): Promise<number>;
  /** Raw events of the project's campaigns that occurred before `before`. */
  deleteEvents(projectId: number, options: { before: Date; limit: number }): Promise<number>;
  /** The record of who opened or clicked on a day before `beforeDay` (`YYYY-MM-DD`); only today's matters. */
  deleteDailyUniques(options: { beforeDay: string; limit: number }): Promise<number>;
  /** Events of the project's contacts (`contact_events`) stored before `before`. */
  deleteContactEvents(projectId: number, options: { before: Date; limit: number }): Promise<number>;
  /**
   * Rows of the project's message log (`message_logs`: SMS) sent before
   * `before`; a PENDING row at or after `keepPendingSince` stays, as for
   * email. Optional: a repository from before the message log has none.
   */
  deleteMessageLogs?(
    projectId: number,
    options: { before: Date; keepPendingSince: Date; limit: number },
  ): Promise<number>;
  /** The project's page views (`page_views`) stored before `before`. Optional, as above. */
  deletePageViews?(projectId: number, options: { before: Date; limit: number }): Promise<number>;
}

/** A project's website tracking settings (`site_tracking`), one row per project. */
export interface ISiteTrackingRepository {
  findByProject(projectId: number): Promise<SiteTracking | null>;
  findByKey(key: string): Promise<SiteTracking | null>;
  /** Creates the row with this key; when the project already has one, returns that one unchanged. */
  create(projectId: number, key: string, identitySalt: string): Promise<SiteTracking>;
  setKey(projectId: number, key: string): Promise<SiteTracking | null>;
  setIdentitySalt(projectId: number, identitySalt: string): Promise<SiteTracking | null>;
  setDomains(projectId: number, domains: string[]): Promise<SiteTracking | null>;
  /** Sets `script_seen_at` if it is still empty: the install screen's "script found". */
  markScriptSeen(projectId: number, at: Date): Promise<void>;
  /** Sets `first_view_at` if it is still empty: "first view caught". */
  markFirstView(projectId: number, at: Date): Promise<void>;
}

/** Page views of recognised visitors (`page_views`). */
export interface IPageViewRepository {
  /** Stores the views as given (paths already normalized); the count written. */
  record(views: Array<Pick<PageView, "projectId" | "contactId" | "path" | "createdAt">>): Promise<number>;
  /**
   * Sets the contact's `last_seen_at` to `at` when it is empty or more than
   * `minIntervalMs` older, and never moves it back.
   */
  touchLastSeen(contactId: number, at: Date, minIntervalMs: number): Promise<void>;
}
