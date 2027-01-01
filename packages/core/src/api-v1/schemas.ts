// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import { API_PERMISSIONS } from "../api-principal";
import { billingMoney } from "../billing-events";
import { emailDesignDocumentSchema } from "../emailDesign";
import { MAX_HTML_TEMPLATE_LENGTH, isHtmlTemplate, type EmailTemplate } from "../emailTemplate";
import type { Campaign, RevenueAmount, Workflow, WorkflowAbTestReport, WorkflowReport, WorkflowRunDetail } from "../domain";
import { EVENT_FIELD_TYPES, EVENT_SOURCES } from "../domain";
import { CreateEventDefinitionSchema } from "../event-definition-schema";
import type { RegistryEvent } from "../event-registry";
import { MAX_SEGMENT_NAME_LENGTH, type SegmentSummary } from "../segments";
import { RULE_OPERATORS } from "../workflow-conditions";

/**
 * Request and response shapes of API v1. The routes answer with these and
 * the OpenAPI spec (`./openapi.ts`) is generated from them, so the two cannot
 * drift. Contract: `senlo-managed/docs/api-v1-contract.md`.
 */

/** `error.code` values of API v1. More are added with the routes that need them. */
export const API_V1_ERROR_CODES = [
  "VALIDATION_ERROR",
  "UNKNOWN_FIELD",
  "UNAUTHORIZED",
  "QUOTA_EXCEEDED",
  "LIMIT_REACHED",
  "PERMISSION_REQUIRED",
  "RECIPIENT_NOT_ALLOWED",
  "SANDBOX_LIMIT_REACHED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "IDEMPOTENCY_KEY_REUSED",
  "IDEMPOTENCY_IN_PROGRESS",
  "NOT_PUBLISHABLE",
  "RATE_LIMITED",
  "PROVIDER_ERROR",
  "INTERNAL_ERROR",
] as const;
export type ApiV1ErrorCode = (typeof API_V1_ERROR_CODES)[number];

export const ApiIssueSchema = z.object({
  path: z.string().describe("Path to the field, e.g. design.rows[2].columns[0].blocks[1].props.href; empty for the whole body."),
  code: z.string().describe("zod issue code: invalid_type, too_small, unrecognized_keys, ..."),
  message: z.string(),
});

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.enum(API_V1_ERROR_CODES),
    message: z.string(),
    hint: z.string().optional().describe("What to do next. Written for coding agents."),
    issues: z.array(ApiIssueSchema).optional().describe("Invalid fields, at most 20."),
    issueCount: z.number().int().optional().describe("All invalid fields, when there are more than in issues."),
    details: z.record(z.unknown()).optional(),
    requestId: z.string().describe("Also in the X-Request-Id header. Quote it when asking for support."),
  }),
});
export type ApiErrorBody = z.infer<typeof ApiErrorSchema>;

/** Every successful v1 response: `{ "data": ... }`. */
export function dataEnvelope<T extends z.ZodTypeAny>(schema: T) {
  return z.object({ data: schema });
}

export const ApiMeSchema = z.object({
  project: z.object({ id: z.number().int(), name: z.string() }),
  permissions: z.array(z.enum(API_PERMISSIONS)),
  auth: z.object({
    source: z.enum(["api_key", "oauth"]),
    apiKey: z
      .object({ id: z.number().int(), name: z.string(), prefix: z.string() })
      .nullable()
      .describe("The key behind the request; null for an OAuth token."),
    client: z.string().nullable().describe("The Senlo-Client header the request was sent with."),
  }),
  instance: z.object({
    edition: z.enum(["cloud", "self-hosted"]),
    apiVersion: z.literal("v1"),
  }),
});
export type ApiMe = z.infer<typeof ApiMeSchema>;

// ---------------------------------------------------------------- templates

/**
 * A design document in the spec. The routes check it with the real schema
 * (`emailDesignDocumentSchema`); the spec names it only, because the full
 * block schema is what `GET /api/v1/guide` documents, with examples.
 */
export const ApiDesignDocSchema = z
  .record(z.unknown())
  .describe("An EmailDesignDocument: { version, rows, settings }. GET /api/v1/guide documents the blocks.");

const templateFields = {
  name: z.string().trim().min(1, "Name is required").max(255),
  subject: z.string().trim().min(1, "Subject is required").max(255),
  preheader: z.string().max(255).nullable(),
  locale: z.string().trim().min(2).max(35),
};

/** `POST /api/v1/templates`. */
export const ApiCreateTemplateSchema = z
  .object({
    name: templateFields.name,
    subject: templateFields.subject,
    preheader: templateFields.preheader.optional(),
    locale: templateFields.locale.optional(),
    design: emailDesignDocumentSchema,
  })
  .strict();

const updateTemplateObject = z
  .object({
    name: templateFields.name.optional(),
    subject: templateFields.subject.optional(),
    preheader: templateFields.preheader.optional(),
    locale: templateFields.locale.optional(),
    design: emailDesignDocumentSchema.optional(),
    html: z
      .string()
      .refine((v) => v.trim().length > 0, "The template has no HTML")
      .refine((v) => v.length <= MAX_HTML_TEMPLATE_LENGTH, "The HTML is too large (at most 1 MB)")
      .optional()
      .describe(
        'The code of an HTML template (format "html"), replacing it whole. Only for an HTML template; a designed one is changed with design. Sending design instead rebuilds an HTML template as a designed one.',
      ),
  })
  .strict();

/** `PATCH /api/v1/templates/{id}`: what is sent changes; `design` replaces the whole document, `html` the code of an HTML template. */
export const ApiUpdateTemplateSchema = updateTemplateObject
  .refine((v) => Object.keys(v).length > 0, {
    message: "Send at least one field to change: name, subject, preheader, locale, design or html.",
  })
  .refine((v) => v.design === undefined || v.html === undefined, {
    message: "Send design or html, not both: design rebuilds the template as a designed one, html changes an HTML template's code.",
    path: ["html"],
  });

/** Merge-tag values for previews and test sends: what a trigger's API call would send. */
const ApiVariablesSchema = z
  .record(z.unknown())
  .describe("Values for the template's {{variables}}, as a trigger send would pass them.");

const previewObject = z
  .object({
    templateId: z.number().int().positive().optional(),
    design: emailDesignDocumentSchema.optional(),
    subject: z.string().max(255).optional(),
    preheader: z.string().max(255).nullable().optional(),
    data: ApiVariablesSchema.optional(),
  })
  .strict();

/** `POST /api/v1/templates/preview`: a saved template, or an unsaved design. */
export const ApiPreviewTemplateSchema = previewObject.refine((v) => (v.templateId === undefined) !== (v.design === undefined), {
  message: "Send either templateId (a saved template) or design (an unsaved one), not both.",
});

/** `POST /api/v1/templates/{id}/test-send`. */
export const ApiTestSendSchema = z
  .object({
    to: z.string().trim().email("Enter a single valid recipient address."),
    from: z.string().trim().email("Enter a single valid sender address.").optional(),
    data: ApiVariablesSchema.optional(),
  })
  .strict();

const isoDate = z.string().describe("ISO 8601 date-time.");

const templateFormat = z
  .enum(["design", "html"])
  .describe(
    '"design": a design document, edited in the visual editor. "html": HTML code (an imported email), edited as code; read and change its html, or rebuild it as a design.',
  );

export const ApiTemplateSummarySchema = z.object({
  id: z.number().int(),
  name: z.string(),
  format: templateFormat,
  subject: z.string(),
  preheader: z.string().nullable(),
  locale: z.string(),
  status: z.string(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type ApiTemplateSummary = z.infer<typeof ApiTemplateSummarySchema>;

export const ApiTemplateSchema = ApiTemplateSummarySchema.extend({
  design: ApiDesignDocSchema.nullable().describe('The design document; null for an HTML template (format "html").'),
  html: z.string().nullable().describe('The code of an HTML template (format "html"); null for a designed one, whose HTML Senlo renders.'),
});
export type ApiTemplate = z.infer<typeof ApiTemplateSchema>;

const warningsField = z
  .array(z.string())
  .describe("Not errors: things that are saved but probably wrong. Fix them, or tell the user.");

/** A template as API v1 answers it on its own (read, create, change): with what is probably wrong in its design. */
export const ApiTemplateWithWarningsSchema = ApiTemplateSchema.extend({ warnings: warningsField });

export const ApiTemplatePreviewSchema = z.object({
  subject: z.string().describe("The subject with variables filled in."),
  html: z.string(),
  text: z.string().describe("The plain-text part sent alongside the HTML."),
});
export type ApiTemplatePreview = z.infer<typeof ApiTemplatePreviewSchema>;

export const ApiTestSendResultSchema = z.object({
  sent: z.literal(true),
  to: z.string(),
  messageId: z.string().nullable().describe("The provider's id for the message, when it gives one."),
  sandbox: z
    .object({
      remaining: z.number().int().describe("Sandbox test emails this organization has left."),
      next: z.string().describe("What to tell the user next: add and verify a sending domain to email anyone else."),
    })
    .optional()
    .describe("Present when the workspace cannot send from its own domain yet and the test went through Senlo's sandbox (Senlo Cloud only)."),
});

export const ApiValidationResultSchema = z.object({
  valid: z.literal(true),
  warnings: z.array(z.string()).describe("Not errors: things that are probably wrong but would save."),
});

// ------------------------------------------------------------------- events

const ApiEventFieldSchema = z.object({
  name: z.string().describe("A top-level key of the payload: {{event.<name>}} reads it."),
  type: z.enum(EVENT_FIELD_TYPES),
  description: z.string().optional(),
});

export const ApiEventSchema = z.object({
  name: z.string().describe("What POST /api/events takes as event, and what a trigger step, wait or goal names."),
  kind: z
    .enum(["described", "discovered", "expected", "system"])
    .describe(
      "described: somebody wrote down what it means; discovered: it came, nobody described it; expected: an automation names it, but it is not described and none has come (maybe a typo); system: one of Senlo's own (contact_added, contact_updated, tag_added).",
    ),
  source: z.enum(EVENT_SOURCES).nullable().describe("Where it comes from: the user's server, their website or a connected service; null for Senlo's own."),
  description: z.string().nullable(),
  fields: z
    .array(ApiEventFieldSchema)
    .describe("The payload's fields as described, or, when nobody described any, as its recent events carried them."),
  lastSeenAt: isoDate
    .nullable()
    .describe("When the last one came. null: none has; for an event that is not described, none within the workspace's log retention."),
  last7Days: z.number().int().nullable().describe("How many came in the last 7 days; null when the log is kept for less."),
  last30Days: z.number().int().nullable().describe("How many came in the last 30 days; null when the log is kept for less."),
  usedBy: z
    .array(
      z.object({
        automationId: z.number().int(),
        name: z.string(),
        status: z.string(),
        roles: z.array(z.enum(["trigger", "stopped", "wait", "goal", "history"])),
      }),
    )
    .describe("The automations that use it, in their draft or live version."),
});
export type ApiEvent = z.infer<typeof ApiEventSchema>;

export function toApiEvent(e: RegistryEvent): ApiEvent {
  return {
    name: e.name,
    kind: e.kind,
    source: e.source,
    description: e.description,
    fields: e.fields,
    lastSeenAt: e.lastSeenAt ? new Date(e.lastSeenAt).toISOString() : null,
    last7Days: e.last7Days,
    last30Days: e.last30Days,
    usedBy: e.usedBy.map(({ workflowId, name, status, roles }) => ({ automationId: workflowId, name, status, roles })),
  };
}

/** Body of `POST /api/v1/events`. No source: what an agent adds is sent by the user's server. */
export const ApiCreateEventSchema = CreateEventDefinitionSchema.omit({ source: true }).strict();

// ----------------------------------------------------------------- segments

const SegmentRuleDocSchema = z.union([
  z.object({
    source: z.literal("contact"),
    path: z.string().describe("email, name, phone, unsubscribed, smsOptedOut, tags, or an attribute such as plan or billing_status."),
    operator: z.enum(RULE_OPERATORS),
    value: z.unknown().optional().describe("Left out for exists and not_exists; a list, or text split on commas, for in."),
  }),
  z.object({
    source: z.literal("history"),
    event: z.string(),
    did: z.boolean().describe("false also matches people who never did it: add a rule with did true to find those who stopped."),
    withinDays: z.number().int().optional().describe("In the last so many days; left out: ever."),
    times: z.number().int().optional().describe("At least so often, ever. Not together with withinDays."),
  }),
  z.object({
    source: z.literal("page"),
    path: z
      .string()
      .describe('A page of the user\'s site as the tracking script reports it: the path only, no query, no trailing slash ("/pricing"). "*" is any page: did false with withinDays 30 is "has not visited the site in 30 days".'),
    did: z.boolean().describe("false also matches people never seen on the site."),
    withinDays: z.number().int().optional().describe("In the last so many days; left out: ever."),
    times: z.number().int().optional().describe("At least so often, ever. Not together with withinDays."),
  }),
]);
/** A segment's rules as the spec shows them; `SegmentRulesSchema` checks them. */
const SegmentRulesDocSchema = z.object({
  op: z.enum(["and", "or"]),
  rules: z
    .array(z.union([SegmentRuleDocSchema, z.object({ op: z.enum(["and", "or"]), rules: z.array(SegmentRuleDocSchema) })]))
    .describe("Rules, and one level of groups of rules; up to 30 rules in all."),
});

export const ApiSegmentSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  status: z.enum(["building", "ready"]).describe("building: who matches is being worked out, for a new segment or new rules; read it again in a moment."),
  contacts: z.number().int().nullable().describe("How many contacts are in it now; null while it is building."),
  rules: SegmentRulesDocSchema,
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type ApiSegment = z.infer<typeof ApiSegmentSchema>;

export const ApiSegmentWithWarningsSchema = ApiSegmentSchema.extend({ warnings: z.array(z.string()) });

export const ApiSegmentCheckSchema = ApiValidationResultSchema.extend({
  matching: z.number().int().describe("How many contacts match the rules now."),
  checked: z.number().int().describe("How many contacts were looked at, the newest first."),
  complete: z.boolean().describe("false: the workspace has more contacts than were looked at."),
});

export const ApiCreateSegmentDocSchema = z.object({ name: z.string().max(MAX_SEGMENT_NAME_LENGTH), rules: SegmentRulesDocSchema }).strict();

export function toApiSegment(s: SegmentSummary): ApiSegment {
  return {
    id: s.id,
    name: s.name,
    status: s.status,
    contacts: s.status === "building" ? null : s.memberCount,
    rules: s.rules as ApiSegment["rules"],
    createdAt: new Date(s.createdAt).toISOString(),
    updatedAt: new Date(s.updatedAt).toISOString(),
  };
}

export type ApiValidationResult = z.infer<typeof ApiValidationResultSchema>;

/** Request bodies as the spec shows them: the same fields, the design named rather than spelled out. */
export const ApiCreateTemplateDocSchema = ApiCreateTemplateSchema.extend({ design: ApiDesignDocSchema });
export const ApiUpdateTemplateDocSchema = updateTemplateObject.extend({ design: ApiDesignDocSchema.optional() });
export const ApiPreviewTemplateDocSchema = previewObject.extend({ design: ApiDesignDocSchema.optional() });

/** A template as API v1 shows it; `design` only where asked (one template, not a list). */
export function toApiTemplateSummary(t: EmailTemplate): ApiTemplateSummary {
  return {
    id: t.id,
    name: t.name,
    format: isHtmlTemplate(t) ? "html" : "design",
    subject: t.subject,
    preheader: t.preheader ?? null,
    locale: t.locale,
    status: t.status,
    createdAt: new Date(t.createdAt).toISOString(),
    updatedAt: new Date(t.updatedAt).toISOString(),
  };
}

export function toApiTemplate(t: EmailTemplate, design: unknown): ApiTemplate {
  if (isHtmlTemplate(t)) return { ...toApiTemplateSummary(t), design: null, html: t.html };
  return { ...toApiTemplateSummary(t), design: design as Record<string, unknown>, html: null };
}

// ----------------------------------------------------------------- triggers

/**
 * A trigger's variables: sample values by name. Each name becomes a merge
 * tag (`{{orderId}}`) in the editor; the values fill the editor's preview.
 */
const ApiVariablesSampleSchema = z
  .record(z.unknown())
  .refine((v) => Object.keys(v).length <= 200, { message: "At most 200 variables." })
  .describe("Sample values by variable name, e.g. { \"userName\": \"Ada\", \"resetLink\": \"https://...\" }. Each name is a {{merge tag}}.");

/** Templates per locale: `{ "de": 12 }` sends template 12 to contacts whose locale is `de`. */
const ApiLocaleTemplatesSchema = z
  .record(z.string().trim().min(2).max(35), z.number().int().positive())
  .describe("A template id per contact locale; others get templateId.");

const triggerFields = {
  name: z.string().trim().min(1, "Name is required").max(255),
  description: z.string().trim().max(1000).nullable(),
  templateId: z.number().int().positive(),
  fromName: z.string().trim().max(255).nullable(),
  fromEmail: z.string().trim().email("Enter a valid sender address.").nullable(),
  variablesSchema: ApiVariablesSampleSchema.nullable(),
  localeTemplates: ApiLocaleTemplatesSchema.nullable(),
};

/** `POST /api/v1/triggers`. */
export const ApiCreateTriggerSchema = z
  .object({
    name: triggerFields.name,
    templateId: triggerFields.templateId,
    description: triggerFields.description.optional(),
    fromName: triggerFields.fromName.optional(),
    fromEmail: triggerFields.fromEmail.optional(),
    variablesSchema: triggerFields.variablesSchema.optional(),
    localeTemplates: triggerFields.localeTemplates.optional(),
  })
  .strict();

const updateTriggerObject = z
  .object({
    name: triggerFields.name.optional(),
    templateId: triggerFields.templateId.optional(),
    description: triggerFields.description.optional(),
    fromName: triggerFields.fromName.optional(),
    fromEmail: triggerFields.fromEmail.optional(),
    variablesSchema: triggerFields.variablesSchema.optional(),
    localeTemplates: triggerFields.localeTemplates.optional(),
  })
  .strict();

/** `PATCH /api/v1/triggers/{id}`: what is sent changes; null clears an optional field. */
export const ApiUpdateTriggerSchema = updateTriggerObject.refine((v) => Object.keys(v).length > 0, {
  message: "Send at least one field to change.",
});
export const ApiUpdateTriggerDocSchema = updateTriggerObject;

export const ApiTriggerSchema = z.object({
  id: z.number().int().describe("What POST /api/triggered takes as id."),
  name: z.string(),
  description: z.string().nullable(),
  templateId: z.number().int(),
  localeTemplates: z.record(z.number().int()).nullable(),
  fromName: z.string().nullable(),
  fromEmail: z.string().nullable(),
  variablesSchema: z.record(z.unknown()).nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type ApiTrigger = z.infer<typeof ApiTriggerSchema>;

export function toApiTrigger(c: Campaign): ApiTrigger {
  return {
    id: c.id,
    name: c.name,
    description: c.description ?? null,
    templateId: c.templateId,
    localeTemplates: c.localeTemplates ?? null,
    fromName: c.fromName ?? null,
    fromEmail: c.fromEmail ?? null,
    variablesSchema: (c.variablesSchema as Record<string, unknown> | null | undefined) ?? null,
    createdAt: new Date(c.createdAt).toISOString(),
    updatedAt: new Date(c.updatedAt).toISOString(),
  };
}

// -------------------------------------------------------------- automations

export const ApiAutomationSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  description: z.string().nullable(),
  status: z.enum(["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"]),
  triggerEvent: z.string().nullable().describe("The event that starts the live version; null until it goes live."),
  activeVersionId: z.number().int().nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type ApiAutomation = z.infer<typeof ApiAutomationSchema>;

/** The export file: what `GET` gives and `POST`/`PUT` take. */
export const ApiAutomationExportSchema = z
  .record(z.unknown())
  .describe("An automation export: { format: \"senlo.workflow\", version: 1, name, description?, settings, nodes, edges }. Email steps name their trigger in data.emailRef.");

export const ApiAutomationWithExportSchema = ApiAutomationSchema.extend({ workflow: ApiAutomationExportSchema });

/** An automation as API v1 answers it on its own (read, create, replace): with what is probably wrong in it. */
export const ApiAutomationWithWarningsSchema = ApiAutomationWithExportSchema.extend({ warnings: warningsField });

/** `POST /api/v1/automations` and `PUT /api/v1/automations/{id}`, as the spec shows them. */
export const ApiImportAutomationDocSchema = z.object({
  workflow: ApiAutomationExportSchema,
  name: z.string().max(255).optional().describe("Overrides the export's name."),
  emails: z
    .record(z.number().int().positive().nullable())
    .optional()
    .describe("Trigger id per emailRef, for emails whose trigger does not have the same name here."),
});

export const ApiTestRunDocSchema = z.object({
  email: z.string().email().describe("A member of the organization (self-hosted: the project owner). The contact is created if needed."),
  payload: z.record(z.unknown()).optional().describe("The sample trigger event's payload ({{event.*}})."),
});

export const ApiAutomationRunSchema = z.object({
  id: z.number().int(),
  automationId: z.number().int(),
  status: z.string().describe("RUNNING, WAITING, COMPLETED, CANCELLED or FAILED."),
  exitReason: z.string().nullable(),
  isTest: z.boolean(),
  contactEmail: z.string().nullable(),
  currentNodeId: z.string().nullable(),
  waitingEvent: z.string().nullable(),
  wakeAt: isoDate.nullable(),
  startedAt: isoDate,
  completedAt: isoDate.nullable(),
  steps: z.array(
    z.object({
      nodeId: z.string(),
      type: z.string().nullable().describe("The step's type in the graph the run follows."),
      status: z.enum(["PENDING", "COMPLETED", "FAILED", "SKIPPED"]),
      result: z.record(z.unknown()).nullable(),
      startedAt: isoDate,
      completedAt: isoDate.nullable(),
    }),
  ),
  messages: z
    .array(
      z.object({
        nodeId: z.string().nullable().describe("The step that sent it."),
        channel: z.string().describe("sms."),
        recipient: z.string().describe("The phone number it went to."),
        status: z
          .enum(["PENDING", "SENT", "DELIVERED", "FAILED"])
          .describe("As the provider last reported it: SENT is accepted, DELIVERED and FAILED are final."),
        error: z.string().nullable().describe("The provider's reason for a FAILED one."),
        segments: z.number().int().nullable().describe("Messages it was billed as, when the provider said."),
        sentAt: isoDate,
      }),
    )
    .describe("What the run sent by SMS. A step's result only says the message was handed over; this says what became of it."),
});
export type ApiAutomationRun = z.infer<typeof ApiAutomationRunSchema>;

const ApiMessageStatsSchema = z.object({
  sent: z.number().int().describe("Accepted by the provider."),
  delivered: z.number().int(),
  bounced: z.number().int(),
  complained: z.number().int().describe("Reported as spam."),
  failed: z.number().int().describe("Refused or failed at the send."),
  opened: z.number().int(),
  clicked: z.number().int(),
  uniqueOpened: z.number().int().describe("Opens counted once per address and day."),
  uniqueClicked: z.number().int().describe("Clicks counted once per address and day."),
  unsubscribed: z.number().int().describe("Unsubscribed through the email's link or the one-click header."),
});

const ApiRevenueAmountsSchema = z.array(
  z.object({
    currency: z.string().describe("ISO 4217, such as USD."),
    amount: z.number().describe("In the currency's main unit: 29.5 is $29.50. Refunds are taken off."),
    payments: z.number().int().describe("How many payments, refunded ones too."),
  }),
);

export const ApiAutomationStatsSchema = z.object({
  automationId: z.number().int(),
  days: z.number().int().describe("The period: the last this many days."),
  interval: z.enum(["hour", "day"]).describe("The chart's buckets (UTC). An hourly chart longer than 7 days is daily."),
  channel: z.string().nullable().describe("The channel sent, messages and the chart were narrowed to; null for all."),
  runs: z
    .object({
      started: z.number().int().describe("Runs that started in the period."),
      running: z.number().int(),
      completed: z.number().int().describe("Ended at the end of a branch or at an Exit step."),
      goal: z.number().int().describe("Ended by the goal event (converted)."),
      failed: z.number().int(),
      cancelled: z.number().int(),
    })
    .describe("Runs that started in the period, by outcome. Test runs are left out."),
  sent: z.number().int().describe("Messages the automation sent in the period (email, SMS and team alerts)."),
  messages: ApiMessageStatsSchema.describe(
    "What became of the email and SMS the automation sent, over the period's days (UTC), all steps together.",
  ),
  steps: z
    .array(
      z.object({
        nodeId: z.string(),
        total: z.number().int(),
        active: z.number().int().describe("Waiting at this step now (whenever they got there)."),
        completed: z.number().int(),
        skipped: z.number().int().describe("Did not apply: a blocked address, the frequency cap, or a failure with onError continue."),
        failed: z.number().int(),
        exited: z
          .number()
          .int()
          .describe("Runs that ended early while at this step: goal reached, cancelled, unsubscribed or suppressed."),
        messages: ApiMessageStatsSchema.extend({ channel: z.enum(["email", "sms"]) })
          .nullable()
          .describe("An email or SMS step: what became of its messages over the period's days. Null for other steps."),
        revenue: ApiRevenueAmountsSchema.describe("What was paid after a click in this step's email. Empty when nothing was, and for other steps."),
      }),
    )
    .describe("Each step's passes that started in the period, by status. Match nodeId with the automation's export."),
  revenue: z
    .object({
      amounts: ApiRevenueAmountsSchema.describe("One per currency, the one with the most payments first. Never add them up."),
      testMode: z.boolean().describe("Some of it was paid with a test key of Stripe or Paddle: not real money."),
      connected: z
        .boolean()
        .describe("Stripe or Paddle is connected. When not, only payment_succeeded events of the user's own app count."),
    })
    .nullable()
    .describe(
      "What contacts paid in the period within 7 days of a click in the automation's emails; a payment goes to the email clicked last. Ordinary renewals are left out. Null when channel is not email.",
    ),
  series: z.array(
    z.object({
      timestamp: isoDate.describe("The bucket's start."),
      entered: z.number().int(),
      sent: z.number().int(),
      converted: z.number().int(),
      opened: z.number().int().describe("Unique email opens; 0 in hourly buckets."),
      clicked: z.number().int().describe("Unique email clicks; 0 in hourly buckets."),
    }),
  ),
});
export type ApiAutomationStats = z.infer<typeof ApiAutomationStatsSchema>;

export const ApiAutomationAbTestsSchema = z.object({
  automationId: z.number().int(),
  items: z.array(
    z.object({
      nodeId: z.string().describe("The A/B test step, as in the automation's export."),
      status: z
        .enum(["not_started", "running", "winner"])
        .describe("not_started: no real run reached the step yet; winner: every contact now gets `winner`."),
      startedAt: isoDate.nullable(),
      winner: z.string().nullable().describe("The variant picked in the app (A–D), or null."),
      winnerAt: isoDate.nullable(),
      variants: z.array(
        z.object({
          id: z.string(),
          entered: z.number().int().describe("Runs the step sent this variant to."),
          converted: z.number().int().describe("Of those, runs that reached the automation's goal."),
          sent: z.number().int(),
          delivered: z.number().int(),
          uniqueOpened: z.number().int(),
          uniqueClicked: z.number().int(),
          unsubscribed: z.number().int(),
          openRate: z.number().describe("uniqueOpened / delivered, 0-1."),
          clickRate: z.number().describe("uniqueClicked / delivered, 0-1."),
          conversionRate: z.number().describe("converted / entered, 0-1."),
        }),
      ),
    }),
  ),
});
export type ApiAutomationAbTests = z.infer<typeof ApiAutomationAbTestsSchema>;

const toApiRevenue = (amounts: readonly RevenueAmount[]) =>
  amounts.map(({ currency, amountMinor, payments }) => ({ currency, amount: billingMoney(amountMinor, currency).amount ?? 0, payments }));

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export function toApiAutomation(w: Workflow): ApiAutomation {
  return {
    id: w.id,
    name: w.name,
    description: w.description ?? null,
    status: w.status,
    triggerEvent: w.triggerEvent ?? null,
    activeVersionId: w.activeVersionId ?? null,
    createdAt: iso(w.createdAt)!,
    updatedAt: iso(w.updatedAt)!,
  };
}

export function toApiAutomationStats(automationId: number, report: WorkflowReport): ApiAutomationStats {
  return {
    automationId,
    days: report.period.days,
    interval: report.period.interval,
    channel: report.period.channel ?? null,
    runs: report.runs,
    sent: report.sent,
    messages: report.messages,
    steps: report.nodes.map((n) => ({
      nodeId: n.nodeId,
      total: n.total,
      active: n.active,
      completed: n.completed,
      skipped: n.skipped,
      failed: n.failed,
      exited: n.exited ?? 0,
      messages: n.messages ?? null,
      revenue: toApiRevenue(n.revenue ?? []),
    })),
    revenue: report.revenue && { ...report.revenue, amounts: toApiRevenue(report.revenue.amounts) },
    series: report.series,
  };
}

export function toApiAutomationAbTests(automationId: number, tests: WorkflowAbTestReport[]): ApiAutomationAbTests {
  const rate = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 10000) / 10000 : 0);
  return {
    automationId,
    items: tests.map((t) => ({
      nodeId: t.nodeId,
      status: t.state?.winner ? "winner" : t.state ? "running" : "not_started",
      startedAt: iso(t.state?.startedAt),
      winner: t.state?.winner ?? null,
      winnerAt: iso(t.state?.winnerAt),
      variants: t.variants.map(({ revenue: _revenue, ...v }) => ({
        ...v,
        openRate: rate(v.uniqueOpened, v.delivered),
        clickRate: rate(v.uniqueClicked, v.delivered),
        conversionRate: rate(v.converted, v.entered),
      })),
    })),
  };
}

export function toApiAutomationRun(detail: WorkflowRunDetail): ApiAutomationRun {
  const { run, steps, graph, messages } = detail;
  const types = new Map((graph?.nodes ?? []).map((n) => [n.id, n.type]));
  return {
    id: run.id,
    automationId: run.workflowId,
    status: run.status,
    exitReason: run.exitReason ?? null,
    isTest: run.isTest,
    contactEmail: run.contactEmail,
    currentNodeId: run.currentNodeId,
    waitingEvent: run.waitingEvent ?? null,
    wakeAt: iso(run.wakeAt),
    startedAt: iso(run.startedAt)!,
    completedAt: iso(run.completedAt),
    steps: steps.map((s) => ({
      nodeId: s.nodeId,
      type: types.get(s.nodeId) ?? null,
      status: s.status,
      result: s.result ?? null,
      startedAt: iso(s.startedAt)!,
      completedAt: iso(s.completedAt),
    })),
    messages: (messages ?? []).map((m) => ({
      nodeId: m.nodeId,
      channel: m.channel,
      recipient: m.recipient,
      status: m.status,
      error: m.error,
      segments: m.segments,
      sentAt: iso(m.sentAt)!,
    })),
  };
}
