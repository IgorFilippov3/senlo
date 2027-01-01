// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  pgTable,
  serial,
  bigint,
  bigserial,
  integer,
  text,
  timestamp,
  jsonb,
  boolean,
  pgEnum,
  primaryKey,
  unique,
  uniqueIndex,
  index,
  date,
  doublePrecision,
} from "drizzle-orm/pg-core";

// --- Auth Tables (NextAuth) ---

export const users = pgTable("user", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text("name"),
  email: text("email").notNull().unique(),
  emailVerified: timestamp("emailVerified", { mode: "date" }),
  image: text("image"),
  password: text("password"), // For credentials provider
  role: text("role").default("user"),
});

export const accounts = pgTable(
  "account",
  {
    userId: text("userId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("providerAccountId").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (account) => ({
    compoundKey: primaryKey({
      columns: [account.provider, account.providerAccountId],
    }),
  }),
);

export const sessions = pgTable("session", {
  sessionToken: text("sessionToken").primaryKey(),
  userId: text("userId")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { mode: "date" }).notNull(),
});

export const verificationTokens = pgTable(
  "verificationToken",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { mode: "date" }).notNull(),
  },
  (vt) => ({
    compoundKey: primaryKey({ columns: [vt.identifier, vt.token] }),
  }),
);

// --- Core Domain Enums ---

export const campaignStatusEnum = pgEnum("campaign_status", [
  "DRAFT",
  "SCHEDULED",
  "SENDING",
  "COMPLETED",
  "CANCELLED",
  "ARCHIVED",
]);

export const campaignTypeEnum = pgEnum("campaign_type", [
  "STANDARD",
  "TRIGGERED",
]);

export const campaignEventTypeEnum = pgEnum("campaign_event_type", [
  "SENT",
  "DELIVERED",
  "OPEN",
  "CLICK",
  "BOUNCE",
  "SPAM_REPORT",
  "UNSUBSCRIBE",
  "FAILED",
]);

export const emailProviderTypeEnum = pgEnum("email_provider_type", [
  "RESEND",
  "MAILGUN",
  "SES",
  "POSTMARK",
  "SMTP",
  // Appended, not inserted: Postgres adds enum values at the end.
  "SENDGRID",
  "MAILJET",
  "CLOUDFLARE",
  "GROUNDMAIL",
  "MAILTRAP",
  // The first type of another channel: SMS. The enum's name is from when email was the only one.
  "TWILIO",
  "TENEO",
  // Sending the host runs on its own account (Senlo Cloud, IHO-77): no credentials of its own.
  "SENLO",
]);

/**
 * AI providers were removed from the app (agents use the MCP server instead).
 * The enum, `ai_providers` and `projects.ai_provider_id` stay until a later
 * migration drops them; nothing reads or writes them any more.
 */
export const aiProviderTypeEnum = pgEnum("ai_provider_type", [
  "OPENAI",
  "ANTHROPIC",
]);

export const workflowStatusEnum = pgEnum("workflow_status", [
  "DRAFT",
  "ACTIVE",
  "PAUSED",
  "ARCHIVED",
]);

export const projects = pgTable(
  "projects",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    /**
     * Owning organization in a managed install; null means the row belongs to
     * `user_id` alone (always, in self-hosted). No foreign key: organizations
     * live outside this schema.
     */
    organizationId: text("organization_id"),
    name: text("name").notNull(),
    description: text("description"),
    /** The email provider. */
    providerId: integer("provider_id").references(() => emailProviders.id, {
      onDelete: "set null",
    }),
    /** The SMS provider (a row of `email_providers` with `channel = 'sms'`): one provider per channel. */
    smsProviderId: integer("sms_provider_id").references(() => emailProviders.id, {
      onDelete: "set null",
    }),
    /** Unused; see `aiProviderTypeEnum`. */
    aiProviderId: integer("ai_provider_id").references(() => aiProviders.id, {
      onDelete: "set null",
    }),
    /** `ProjectAutomationSettings`: the frequency cap of automation emails. */
    automationSettings: jsonb("automation_settings").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    organizationIdx: index("projects_organization_id_idx").on(t.organizationId),
  }),
);

export const emailTemplates = pgTable("email_templates", {
  id: serial("id").primaryKey(),
  projectId: integer("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  subject: text("subject").notNull(),
  // Hidden preview text an inbox shows next to the subject line.
  preheader: text("preheader"),
  html: text("html").notNull(),
  designJson: jsonb("design_json"),
  status: text("status").notNull().default("draft"),
  locale: text("locale").notNull().default("en"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const contacts = pgTable(
  "contacts",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    name: text("name"),
    /** E.164 (`+14155552671`), for channels that go to a number. The contact is still identified by its email. */
    phone: text("phone"),
    locale: text("locale").default("en"),
    meta: jsonb("meta"),
    unsubscribed: boolean("unsubscribed").notNull().default(false),
    unsubscribedAt: timestamp("unsubscribed_at", { withTimezone: true }),
    /**
     * The contact does not want SMS. Its own flag: `unsubscribed` is about
     * email, and neither implies the other.
     */
    smsOptedOut: boolean("sms_opted_out").notNull().default(false),
    smsOptedOutAt: timestamp("sms_opted_out_at", { withTimezone: true }),
    /** Last page view on the user's site (website tracking), rewritten at most hourly. */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    unq: unique().on(table.projectId, table.email),
  }),
);

export const recipientLists = pgTable("recipient_lists", {
  id: serial("id").primaryKey(),
  projectId: integer("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const recipientListContacts = pgTable(
  "recipient_list_contacts",
  {
    listId: integer("list_id")
      .notNull()
      .references(() => recipientLists.id, { onDelete: "cascade" }),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.listId, table.contactId] }),
  }),
);

export const campaigns = pgTable("campaigns", {
  id: serial("id").primaryKey(),
  projectId: integer("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  type: campaignTypeEnum("type").notNull().default("STANDARD"),
  status: campaignStatusEnum("status").notNull().default("DRAFT"),

  // Sender info
  fromName: text("from_name"),
  fromEmail: text("from_email"),
  replyTo: text("reply_to"),

  // Email content override
  subject: text("subject"), // Optional override for template subject
  preheader: text("preheader"),

  templateId: integer("template_id")
    .notNull()
    .references(() => emailTemplates.id, { onDelete: "cascade" }),
  localeTemplates: jsonb("locale_templates"),
  listId: integer("list_id").references(() => recipientLists.id, {
    onDelete: "cascade",
  }),
  variablesSchema: jsonb("variables_schema"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const campaignEvents = pgTable(
  "campaign_events",
  {
    id: serial("id").primaryKey(),
    campaignId: integer("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    contactId: integer("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    email: text("email").notNull(),
    type: campaignEventTypeEnum("type").notNull(),
    linkUrl: text("link_url"),
    metadata: jsonb("metadata"),
    /** The send it is about, from the tracking token (no FK: the log may be deleted by retention first). */
    sendLogId: integer("send_log_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // A campaign's event feed (newest first), its hourly chart, and the
    // retention delete and the campaign delete cascade, all by campaign.
    campaignOccurredIdx: index("campaign_events_campaign_occurred_idx").on(
      t.campaignId,
      t.occurredAt.desc(),
    ),
    // The same with a type: the feed's type filter, link stats (CLICK), the
    // dashboard's recent bounces, spam reports and failures.
    campaignTypeOccurredIdx: index("campaign_events_campaign_type_occurred_idx").on(
      t.campaignId,
      t.type,
      t.occurredAt.desc(),
    ),
    // `contact_id` is a foreign key with ON DELETE SET NULL: without this,
    // deleting one contact scans every event.
    contactIdx: index("campaign_events_contact_id_idx").on(t.contactId),
    // Whether one email was opened or clicked (a contact's timeline).
    sendLogIdx: index("campaign_events_send_log_id_idx")
      .on(t.sendLogId)
      .where(sql`${t.sendLogId} IS NOT NULL`),
    // No index on `metadata`: nothing looks events up by a message id, the
    // webhook finds the email through `triggered_send_logs`.
  }),
);

export const emailProviders = pgTable(
  "email_providers",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    /** See `projects.organizationId`. */
    organizationId: text("organization_id"),
    name: text("name").notNull(),
    /**
     * `ProviderChannel`: `email` or `sms`. The table keeps its name from when
     * email was the only channel; every row from before the column is `email`.
     */
    channel: text("channel").notNull().default("email"),
    type: emailProviderTypeEnum("type").notNull(),
    config: jsonb("config").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    organizationIdx: index("email_providers_organization_id_idx").on(t.organizationId),
  }),
);

/** Unused; see `aiProviderTypeEnum`. Still re-sealed by `reseal-secrets`, as it holds keys. */
export const aiProviders = pgTable(
  "ai_providers",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    /** See `projects.organizationId`. */
    organizationId: text("organization_id"),
    name: text("name").notNull(),
    type: aiProviderTypeEnum("type").notNull(),
    config: jsonb("config").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    organizationIdx: index("ai_providers_organization_id_idx").on(t.organizationId),
  }),
);

export const apiKeys = pgTable("api_keys", {
  id: serial("id").primaryKey(),
  projectId: integer("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  /**
   * The key in the clear: only on rows from before hashing, until
   * `pnpm db:hash-api-keys` moves them. New rows leave it null.
   */
  key: text("key").unique(),
  /** SHA-256 of the key (`hashApiKey`); what bearer auth looks up. */
  keyHash: text("key_hash").unique(),
  /** The first characters of the key, shown in the list. */
  prefix: text("prefix"),
  /**
   * `send` and/or `manage` (`ApiPermission`). The default fills the rows of
   * keys issued before permissions existed: they keep sending and lose
   * nothing they used except the workflow import, which now needs `manage`.
   */
  permissions: text("permissions").array().notNull().default(sql`ARRAY['send']::text[]`),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Every saved state of a template's content (design, subject, preheader),
 * numbered per template. Only ever appended to; a restore is a new version.
 */
export const emailTemplateVersions = pgTable(
  "email_template_versions",
  {
    id: serial("id").primaryKey(),
    templateId: integer("template_id")
      .notNull()
      .references(() => emailTemplates.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    design: jsonb("design").notNull(),
    /**
     * The code of an HTML template's version (IHO-7); `design` is then the
     * empty document. Null for a designed template, whose HTML is rendered.
     */
    html: text("html"),
    subject: text("subject").notNull(),
    preheader: text("preheader"),
    /** `TemplateVersionSource`: editor, api, mcp, baseline. */
    source: text("source").notNull(),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdByApiKeyId: integer("created_by_api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    templateVersionUnq: unique("email_template_versions_template_version_unq").on(t.templateId, t.version),
  }),
);

/**
 * `Idempotency-Key`s of API v1: the request a key was first used for and its
 * answer. Kept a day; each claim deletes the project's expired keys.
 */
export const apiIdempotencyKeys = pgTable(
  "api_idempotency_keys",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    /** `POST /api/v1/templates`: the same key on another route is another request. */
    operation: text("operation").notNull(),
    /** SHA-256 of the request body, keys sorted. */
    requestHash: text("request_hash").notNull(),
    /** Null while the first request runs. */
    statusCode: integer("status_code"),
    response: jsonb("response"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectKeyUnq: unique("api_idempotency_keys_project_key_unq").on(t.projectId, t.key),
    projectCreatedIdx: index("api_idempotency_keys_project_created_idx").on(t.projectId, t.createdAt),
  }),
);

export const triggeredSendLogs = pgTable(
  "triggered_send_logs",
  {
    id: serial("id").primaryKey(),
    campaignId: integer("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    /** `TriggeredSendLog["status"]`: PENDING, SUCCESS, DELIVERED, BOUNCED, COMPLAINED, FAILED. */
    status: text("status").notNull(),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    /** The trigger's merge data; a delivery webhook adds its raw event under `<provider>_event`. */
    data: jsonb("data"),
    /**
     * Set by a sender that may retry (an automation step: `wf-<run>-<step>`):
     * a second send with the key reuses this row instead of sending again.
     */
    dedupeKey: text("dedupe_key").unique("triggered_send_logs_dedupe_key_unq"),
    /** The automation run that sent it, for the frequency cap; null for an API send. */
    workflowExecutionId: integer("workflow_execution_id"),
    /** The step of that run that sent it, for the step's statistics. */
    nodeId: text("node_id"),
    /** The A/B test variant it is (`A`…`D`), for an A/B test step's send. */
    variant: text("variant"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // How a delivery webhook finds the email it reports on.
    providerMessageIdx: index("triggered_send_logs_provider_message_id_idx").on(
      t.providerMessageId,
    ),
    // A trigger's send log (newest first), the retention delete and the
    // campaign delete cascade.
    campaignSentIdx: index("triggered_send_logs_campaign_sent_at_idx").on(
      t.campaignId,
      t.sentAt.desc(),
    ),
    // The webhook's fallback when the message id matches nothing: the latest
    // send of that campaign to that address.
    campaignEmailSentIdx: index("triggered_send_logs_campaign_email_sent_at_idx").on(
      t.campaignId,
      t.email,
      t.sentAt.desc(),
    ),
    // A contact's timeline: all emails to its address, newest first. The
    // frequency cap reads the automations' ones of them.
    emailSentIdx: index("triggered_send_logs_email_sent_at_idx").on(t.email, t.sentAt.desc()),
    // An automation's send log: the emails of its runs.
    executionIdx: index("triggered_send_logs_workflow_execution_id_idx")
      .on(t.workflowExecutionId)
      .where(sql`${t.workflowExecutionId} IS NOT NULL`),
  }),
);

/**
 * A campaign's counters for one UTC day: what every statistics screen reads,
 * so statistics outlive the delivery log and the raw events (which a
 * retention policy may delete). Written in the same transaction as the row
 * they count:
 * - sent ... suppressed by a send log's status change, on the day the email
 *   was sent (`triggered_send_logs.sent_at`), so a delivery webhook arriving
 *   after midnight still counts on the send's day and a repeated webhook
 *   changes nothing;
 * - opened, clicked and their unique counts by `logEvent`, on the day of the
 *   open or click. Unique is per day: one address opening on three days counts
 *   three times.
 * Rows from before this table existed come from `pnpm db:backfill-stats`.
 */
/**
 * The send log of messages that are not email: one row per SMS (later, any
 * other channel to the contact). Email stays in `triggered_send_logs`, with
 * its campaign and the daily statistics; nothing here feeds them.
 */
export const messageLogs = pgTable(
  "message_logs",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** `MessageChannel`: `sms` today. */
    channel: text("channel").notNull(),
    /** Null once the contact is deleted; the row stays for the log. */
    contactId: integer("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    /** Where it went: the phone number in E.164, as it was at the send. */
    recipient: text("recipient").notNull(),
    /** `MessageLog["status"]`: PENDING, SENT, DELIVERED, FAILED. */
    status: text("status").notNull(),
    /** The provider it went through; null once that provider is deleted. */
    providerId: integer("provider_id").references(() => emailProviders.id, { onDelete: "set null" }),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    /** How many SMS parts the provider billed, when it says. */
    segments: integer("segments"),
    /** The provider's raw answers (`<provider>_response`, `<provider>_event`); never the message text. */
    data: jsonb("data"),
    /** `wf-<run>-<step>`: a redelivered job reuses the row instead of sending again. */
    dedupeKey: text("dedupe_key").unique("message_logs_dedupe_key_unq"),
    /** The automation run that sent it, and the step in it. */
    workflowExecutionId: integer("workflow_execution_id"),
    nodeId: text("node_id"),
    /** Sent by a test run: kept out of the frequency cap. */
    isTest: boolean("is_test").notNull().default(false),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // How a status webhook finds the message it reports on.
    providerMessageIdx: index("message_logs_provider_message_id_idx").on(t.providerMessageId),
    // A project's log (newest first) and the retention delete.
    projectSentIdx: index("message_logs_project_sent_at_idx").on(t.projectId, t.sentAt.desc()),
    // The messages of a run, for its timeline.
    executionIdx: index("message_logs_workflow_execution_id_idx").on(t.workflowExecutionId),
    // The frequency cap: automation messages to a recipient lately.
    recipientSentIdx: index("message_logs_recipient_sent_at_auto_idx")
      .on(t.projectId, t.recipient, t.sentAt)
      .where(sql`${t.workflowExecutionId} IS NOT NULL`),
    // A contact's timeline; also the foreign key when a contact is deleted.
    contactSentIdx: index("message_logs_contact_sent_at_idx").on(t.contactId, t.sentAt.desc()),
  }),
);

export const campaignDailyStats = pgTable(
  "campaign_daily_stats",
  {
    campaignId: integer("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    /** The campaign's project, copied so the dashboard reads by project without a join. */
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** UTC calendar day. */
    day: date("day", { mode: "string" }).notNull(),
    /** Accepted by the provider: logs in SUCCESS, DELIVERED, BOUNCED or COMPLAINED. */
    sent: integer("sent").notNull().default(0),
    delivered: integer("delivered").notNull().default(0),
    bounced: integer("bounced").notNull().default(0),
    complained: integer("complained").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    /** The part of `failed` refused because the recipient is suppressed. */
    suppressed: integer("suppressed").notNull().default(0),
    opened: integer("opened").notNull().default(0),
    clicked: integer("clicked").notNull().default(0),
    uniqueOpened: integer("unique_opened").notNull().default(0),
    uniqueClicked: integer("unique_clicked").notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.campaignId, t.day] }),
    projectDayIdx: index("campaign_daily_stats_project_day_idx").on(t.projectId, t.day),
  }),
);

/**
 * Who has opened or clicked a campaign on a day: what makes a daily unique
 * count exact under concurrent opens (an insert that conflicts is not a new
 * unique). Only today's rows matter; older ones are deleted daily.
 */
export const campaignDailyUniques = pgTable(
  "campaign_daily_uniques",
  {
    campaignId: integer("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    /** The event type: `OPEN` or `CLICK`. */
    kind: text("kind").notNull(),
    email: text("email").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.campaignId, t.day, t.kind, t.email] }),
  }),
);

/**
 * An automation step's message counters for one UTC day: what its report
 * reads, so the numbers outlive the delivery log and the raw events. Written
 * in the same transaction as the send log row or the open or click they
 * count (`workflow-stats.ts`); test runs are never counted. `channel` is the
 * step's: email or sms.
 */
export const workflowDailyStats = pgTable(
  "workflow_daily_stats",
  {
    workflowId: integer("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    /** The A/B test variant (`A`…`D`); empty for a step that is not an A/B test. */
    variant: text("variant").notNull().default(""),
    /** UTC calendar day: of the send for delivery counters, of the open or click for those. */
    day: date("day", { mode: "string" }).notNull(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    sent: integer("sent").notNull().default(0),
    delivered: integer("delivered").notNull().default(0),
    bounced: integer("bounced").notNull().default(0),
    complained: integer("complained").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    suppressed: integer("suppressed").notNull().default(0),
    opened: integer("opened").notNull().default(0),
    clicked: integer("clicked").notNull().default(0),
    uniqueOpened: integer("unique_opened").notNull().default(0),
    uniqueClicked: integer("unique_clicked").notNull().default(0),
    /** Unsubscribed through the step's email, on the day of the unsubscribe. */
    unsubscribed: integer("unsubscribed").notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.workflowId, t.nodeId, t.variant, t.day] }),
    workflowDayIdx: index("workflow_daily_stats_workflow_day_idx").on(t.workflowId, t.day),
  }),
);

/** Who opened or clicked a step's email on a day: makes its daily unique counts exact. Old days are deleted daily. */
export const workflowDailyUniques = pgTable(
  "workflow_daily_uniques",
  {
    workflowId: integer("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    variant: text("variant").notNull().default(""),
    day: date("day", { mode: "string" }).notNull(),
    kind: text("kind").notNull(),
    email: text("email").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.workflowId, t.nodeId, t.variant, t.day, t.kind, t.email] }),
  }),
);

/**
 * An A/B test step's state, outside the graph: choosing a winner publishes
 * no version. Started by the first real run that reaches the step.
 */
export const workflowAbTests = pgTable(
  "workflow_ab_tests",
  {
    workflowId: integer("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    /** The variant every contact gets from now on; null while the test splits. */
    winner: text("winner"),
    winnerAt: timestamp("winner_at", { withTimezone: true }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.workflowId, t.nodeId] }),
  }),
);

/** One-off facts about this database, such as a data backfill having run. */
export const systemState = pgTable("system_state", {
  key: text("key").primaryKey(),
  value: jsonb("value"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const savedRows = pgTable("saved_rows", {
  id: serial("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, {
      onDelete: "cascade",
    }),
  projectId: integer("project_id").references(() => projects.id, {
    onDelete: "cascade",
  }),
  name: text("name").notNull(),
  data: jsonb("data").notNull(), // The RowBlock JSON
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const suppressions = pgTable(
  "suppressions",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    reason: text("reason").notNull(), // 'SPAM', 'BOUNCE'
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    unq: unique().on(table.projectId, table.email),
  }),
);

/**
 * The automation event log: every event of a contact (system or custom),
 * with its payload. Kept for the project's log retention (deleted by the
 * daily retention job); runs copy what they need into their own context.
 */
/**
 * Phone numbers a project must not text: the provider said the recipient
 * opted out (STOP) or that the number cannot get SMS. The SMS counterpart of
 * `suppressions`, by number instead of address.
 */
export const phoneSuppressions = pgTable(
  "phone_suppressions",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** E.164. */
    phone: text("phone").notNull(),
    /** `PhoneSuppression["reason"]`: OPT_OUT, INVALID. */
    reason: text("reason").notNull(),
    /** What the provider said, for whoever looks at the row. */
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    unq: unique("phone_suppressions_project_phone_unq").on(table.projectId, table.phone),
  }),
);

export const contactEvents = pgTable(
  "contact_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    payload: jsonb("payload").notNull().default({}),
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    contactNameCreatedIdx: index("contact_events_contact_name_created_idx").on(
      t.contactId,
      t.name,
      t.createdAt.desc(),
    ),
    projectCreatedIdx: index("contact_events_project_created_idx").on(t.projectId, t.createdAt),
    // NULL keys are distinct in Postgres, so only events sent with a key are unique.
    projectIdempotencyUnq: unique("contact_events_project_idempotency_key_unq").on(
      t.projectId,
      t.idempotencyKey,
    ),
  }),
);

/**
 * What each contact did, in short: per event name, the first time, the last
 * time and how often. Retention deletes `contact_events` but not this, so
 * "did not log in for 14 days" can be answered on a plan that keeps events
 * for 7. No payloads. Written with the event, in its transaction.
 */
export const contactEventStats = pgTable(
  "contact_event_stats",
  {
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    count: integer("count").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.contactId, t.name] }),
    // Whose last `name` was in some span of time.
    projectNameLastIdx: index("contact_event_stats_project_name_last_idx").on(t.projectId, t.name, t.lastAt),
  }),
);

/** Groups of contacts by rules; see `Segment` in core. */
export const segments = pgTable(
  "segments",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** `ConditionGroup`. */
    rules: jsonb("rules").notNull(),
    /** `building` or `ready`. */
    status: text("status").notNull().default("building"),
    revision: integer("revision").notNull().default(1),
    buildProgressAt: timestamp("build_progress_at", { withTimezone: true }).notNull().defaultNow(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectNameUnq: unique("segments_project_name_unq").on(t.projectId, t.name),
  }),
);

/**
 * Website tracking settings (IHO-85), one row per project, made the first
 * time the install screen is opened. The key is public (it ships in the
 * snippet), so it is stored in the clear and looked up as is.
 */
export const siteTracking = pgTable(
  "site_tracking",
  {
    projectId: integer("project_id")
      .primaryKey()
      .references(() => projects.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    /**
     * Random, not a secret by itself: the identity secret for `identify()` is
     * derived from it and the server's signing secret, so a database dump
     * alone does not give it away. A new salt is a new identity secret.
     */
    identitySalt: text("identity_salt").notNull(),
    /** Normalized hostnames, `*.example.com` for subdomains. */
    domains: jsonb("domains").notNull().default([]),
    scriptSeenAt: timestamp("script_seen_at", { withTimezone: true }),
    firstViewAt: timestamp("first_view_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    keyUnq: unique("site_tracking_key_unq").on(t.key),
  }),
);

/**
 * Page views of recognised visitors, from the website tracking script
 * (IHO-85). Kept apart from `contact_events`: there are many more of them,
 * they start no automation by themselves, and they have their own 90-day
 * window. The path has no query or fragment.
 */
export const pageViews = pgTable(
  "page_views",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    // The contact's timeline and "viewed X times in N days" for one contact.
    contactCreatedIdx: index("page_views_contact_created_idx").on(t.contactId, t.createdAt.desc()),
    // Segment builds over a project, and the retention delete.
    projectCreatedIdx: index("page_views_project_created_idx").on(t.projectId, t.createdAt),
  }),
);

/** Who is in a segment now, and since when. */
export const segmentMembers = pgTable(
  "segment_members",
  {
    segmentId: integer("segment_id")
      .notNull()
      .references(() => segments.id, { onDelete: "cascade" }),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    enteredAt: timestamp("entered_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.segmentId, t.contactId] }),
    contactIdx: index("segment_members_contact_idx").on(t.contactId),
  }),
);

/** Who entered or left a segment, until automations were told: usually for a moment. */
export const segmentChanges = pgTable(
  "segment_changes",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    segmentId: integer("segment_id")
      .notNull()
      .references(() => segments.id, { onDelete: "cascade" }),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    entered: boolean("entered").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    createdAtIdx: index("segment_changes_created_at_idx").on(t.createdAt),
  }),
);

/**
 * The events a project described: what they mean, where they come from, their
 * payload fields. An event may come without a row here; Senlo's system events
 * never have one.
 */
export const eventDefinitions = pgTable(
  "event_definitions",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** `EventSource`: server, browser, integration. */
    source: text("source").notNull(),
    description: text("description"),
    /** `EventField[]`. */
    fields: jsonb("fields").notNull().default([]),
    /** Kept here because `contact_events` is trimmed by the retention job. Written at most once per interval (`markSeen`). */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectNameUnq: unique("event_definitions_project_name_unq").on(t.projectId, t.name),
  }),
);

/**
 * Services connected to a project (Stripe, Paddle): their webhooks become
 * events of the project's contacts.
 */
export const integrations = pgTable(
  "integrations",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** `IntegrationProvider`: stripe, paddle. */
    provider: text("provider").notNull(),
    /** Sealed (`SecretCipher`): holds the API key and the webhook secret. */
    config: jsonb("config").notNull(),
    /** `IntegrationStatus`: pending, active, error. */
    status: text("status").notNull().default("pending"),
    lastEventAt: timestamp("last_event_at", { withTimezone: true }),
    lastError: text("last_error"),
    /** `IntegrationImport`, dates as ISO strings. */
    customerImport: jsonb("customer_import"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectProviderUnq: unique("integrations_project_provider_unq").on(t.projectId, t.provider),
  }),
);

/**
 * The latest webhooks accepted from each integration. Trimmed by count on
 * every insert, not by the retention job: no bodies, no customer data here.
 */
export const integrationWebhooks = pgTable(
  "integration_webhooks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    integrationId: integer("integration_id")
      .notNull()
      .references(() => integrations.id, { onDelete: "cascade" }),
    /** The service's id of its event. Not unique: a failed one comes again. */
    externalId: text("external_id").notNull(),
    type: text("type").notNull(),
    /** `IntegrationWebhookOutcome`: processed, ignored, failed. */
    outcome: text("outcome").notNull(),
    /** The Senlo event it became. */
    event: text("event"),
    detail: text("detail"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    integrationIdx: index("integration_webhooks_integration_id_idx").on(t.integrationId, t.id.desc()),
  }),
);

/**
 * What each subscription of a connected service was when Senlo last heard of
 * it: Paddle's webhooks do not say what a change was from. No customer data.
 */
export const integrationSubscriptions = pgTable(
  "integration_subscriptions",
  {
    integrationId: integer("integration_id")
      .notNull()
      .references(() => integrations.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    /** Its prices and quantities, to compare. */
    items: text("items").notNull(),
    plan: text("plan"),
    amountMinor: doublePrecision("amount_minor"),
    currency: text("currency").notNull(),
    /** The service's time of the change, not ours. */
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.integrationId, t.externalId] }),
  }),
);

export const workflows = pgTable(
  "workflows",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    status: workflowStatusEnum("status").notNull().default("DRAFT"),
    /** The version new runs start on (`workflow_versions.id`); no FK, the versions reference the workflow. */
    activeVersionId: integer("active_version_id"),
    /** The active version's trigger event name, copied for the trigger lookup. */
    triggerEvent: text("trigger_event"),
    /** `WorkflowSettings` of the draft (goal, entry rules, kind); published with the graph. */
    settings: jsonb("settings").notNull().default({}),
    /** `LifecyclePlanItemId`: the item of the lifecycle plan it was added as; null for every other automation. */
    planItem: text("plan_item"),
    /** For an "event stopped" trigger: up to when it was looked who stopped. */
    stoppedCheckedAt: timestamp("stopped_checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    activeTriggerIdx: index("workflows_project_trigger_event_active_idx")
      .on(t.projectId, t.triggerEvent)
      .where(sql`${t.status} = 'ACTIVE'`),
    // Each item once per project, whoever adds it at the same moment. An index, not a constraint: `db:push` adds it without asking.
    planItemUnq: uniqueIndex("workflows_project_plan_item_unq").on(t.projectId, t.planItem),
  }),
);

/** One published graph of a workflow. Immutable: runs read the version they started on. */
export const workflowVersions = pgTable(
  "workflow_versions",
  {
    id: serial("id").primaryKey(),
    workflowId: integer("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    /** `{ nodes, edges }` as saved. */
    graph: jsonb("graph").notNull(),
    settings: jsonb("settings").notNull().default({}),
    /** A snapshot of the draft for a test run (numbered below zero); never active. */
    isTest: boolean("is_test").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    workflowVersionUnq: unique("workflow_versions_workflow_version_unq").on(t.workflowId, t.version),
  }),
);

export const workflowNodes = pgTable("workflow_nodes", {
  id: text("id").primaryKey(),
  workflowId: integer("workflow_id")
    .notNull()
    .references(() => workflows.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  data: jsonb("data").notNull(),
});

export const workflowEdges = pgTable("workflow_edges", {
  id: text("id").primaryKey(),
  workflowId: integer("workflow_id")
    .notNull()
    .references(() => workflows.id, { onDelete: "cascade" }),
  sourceNodeId: text("source_node_id").notNull(),
  targetNodeId: text("target_node_id").notNull(),
  sourceHandle: text("source_handle"),
});

export const workflowExecutions = pgTable(
  "workflow_executions",
  {
    id: serial("id").primaryKey(),
    workflowId: integer("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("RUNNING"),
    /** The version the run executes (`workflow_versions.id`). Null only on rows from before versions. */
    versionId: integer("version_id").references(() => workflowVersions.id, { onDelete: "set null" }),
    /** `ExecutionContext`: the trigger event and step outputs. */
    context: jsonb("context").notNull().default({}),
    /** The cursor: the step the run is at (the graph is single-path). */
    currentNodeId: text("current_node_id"),
    /** When the cursor step is due; the sweeper re-queues runs past it. */
    wakeAt: timestamp("wake_at", { withTimezone: true }),
    /** The event a Wait for event step waits for; null when not waiting. */
    waitingEvent: text("waiting_event"),
    /** The goal event of the run's version; the run ends when the contact does it. */
    goalEvent: text("goal_event"),
    /** A test run from the editor: not counted by the plan, not in stats, no delays. */
    isTest: boolean("is_test").notNull().default(false),
    /** Passes through the graph: a `restart` entry starts the run over with the next one. */
    generation: integer("generation").notNull().default(0),
    /** `ExecutionExitReason`: why the run ended. */
    exitReason: text("exit_reason"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => ({
    // One run per contact per workflow at a time, decided by the database:
    // two events in a row can no longer both start one.
    // Renamed with phase 5 (test runs left out), so `db:push` replaces the old one.
    runningUnq: uniqueIndex("workflow_executions_running_real_contact_unq")
      .on(t.workflowId, t.contactId)
      .where(sql`${t.status} = 'RUNNING' AND ${t.isTest} = false`),
    statusWakeIdx: index("workflow_executions_status_wake_at_idx").on(t.status, t.wakeAt),
    // An automation's report: its runs started in a period.
    workflowStartedIdx: index("workflow_executions_workflow_started_at_idx").on(t.workflowId, t.startedAt),
    // A contact's timeline; also the foreign key when a contact is deleted.
    contactStartedIdx: index("workflow_executions_contact_started_at_idx").on(t.contactId, t.startedAt.desc()),
    // An event finds the runs waiting for it and the runs it completes.
    waitingIdx: index("workflow_executions_contact_waiting_idx")
      .on(t.contactId, t.waitingEvent)
      .where(sql`${t.status} = 'RUNNING'`),
    goalIdx: index("workflow_executions_contact_goal_idx")
      .on(t.contactId, t.goalEvent)
      .where(sql`${t.status} = 'RUNNING'`),
  }),
);

export const workflowStepExecutions = pgTable(
  "workflow_step_executions",
  {
    id: serial("id").primaryKey(),
    executionId: integer("execution_id")
      .notNull()
      .references(() => workflowExecutions.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    /** The run's pass through the graph this row belongs to (see `workflow_executions.generation`). */
    generation: integer("generation").notNull().default(0),
    status: text("status").notNull(),
    result: jsonb("result"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => ({
    // Each step runs at most once per run: a redelivered job finds its row.
    executionNodeUnq: unique("workflow_step_executions_execution_node_generation_unq").on(
      t.executionId,
      t.nodeId,
      t.generation,
    ),
  }),
);

/**
 * The automation email each contact clicked last: a payment within 7 days of
 * it counts for that email. Kept apart from the send log and the raw clicks,
 * which retention may delete in between. Written with the click, never for a
 * test run (`last-click.ts`).
 */
export const workflowLastClicks = pgTable(
  "workflow_last_clicks",
  {
    contactId: integer("contact_id")
      .primaryKey()
      .references(() => contacts.id, { onDelete: "cascade" }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workflowId: integer("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    /** The A/B test variant (`A`…`D`); empty for a step that is not an A/B test. */
    variant: text("variant").notNull().default(""),
    executionId: integer("execution_id").notNull(),
    clickedAt: timestamp("clicked_at", { withTimezone: true }).notNull(),
  },
  (t) => ({
    // The foreign key when an automation is deleted.
    workflowIdx: index("workflow_last_clicks_workflow_id_idx").on(t.workflowId),
  }),
);

/**
 * What automations earned: a row per payment, and one with a minus per
 * refund. Sums of `amount_minor` are the revenue. Retention leaves it alone.
 */
export const workflowRevenue = pgTable(
  "workflow_revenue",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workflowId: integer("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    /** The email step, and its A/B test variant (empty when it has none). */
    nodeId: text("node_id").notNull(),
    variant: text("variant").notNull().default(""),
    /** Null once the contact is deleted; the money stays in the report. */
    contactId: integer("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    /** ISO 4217, uppercase. */
    currency: text("currency").notNull(),
    /** In the currency's smallest unit; below 0 for a refund. */
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    /** When it was paid. A refund has the date of its payment, so a period adds up. */
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull(),
    /** A hash of what names the event: the user's own key may hold an email address. */
    eventKey: text("event_key").notNull(),
    /** `IntegrationProvider`; null for the user's own app. */
    provider: text("provider"),
    /** The service's id of the payment, by which its refunds find it. */
    paymentId: text("payment_id"),
    /** Paid with the service's test key. */
    testMode: boolean("test_mode").notNull().default(false),
    /** The payment a refund is taken off. */
    refundOf: bigint("refund_of", { mode: "number" }).references((): AnyPgColumn => workflowRevenue.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectEventUnq: unique("workflow_revenue_project_event_key_unq").on(t.projectId, t.eventKey),
    // An automation's report, and the workspace's dashboard.
    workflowPaidIdx: index("workflow_revenue_workflow_paid_at_idx").on(t.workflowId, t.paidAt),
    projectPaidIdx: index("workflow_revenue_project_paid_at_idx").on(t.projectId, t.paidAt),
    // The payment a refund is for.
    projectPaymentIdx: index("workflow_revenue_project_payment_id_idx").on(t.projectId, t.paymentId),
    // An own-app refund's payment; also the foreign key when a contact is deleted.
    contactIdx: index("workflow_revenue_contact_id_idx").on(t.contactId),
    refundOfIdx: index("workflow_revenue_refund_of_idx").on(t.refundOf),
  }),
);
