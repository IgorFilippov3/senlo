// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { OpenAPIRegistry, OpenApiGeneratorV3, extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import {
  ApiAutomationRunSchema,
  ApiAutomationStatsSchema,
  ApiAutomationAbTestsSchema,
  ApiAutomationSchema,
  ApiAutomationWithExportSchema,
  ApiAutomationWithWarningsSchema,
  ApiCreateEventSchema,
  ApiCreateSegmentDocSchema,
  ApiSegmentCheckSchema,
  ApiSegmentSchema,
  ApiSegmentWithWarningsSchema,
  ApiEventSchema,
  ApiTemplateWithWarningsSchema,
  ApiImportAutomationDocSchema,
  ApiTestRunDocSchema,
  ApiCreateTemplateDocSchema,
  ApiCreateTriggerSchema,
  ApiTriggerSchema,
  ApiUpdateTriggerDocSchema,
  ApiErrorSchema,
  ApiMeSchema,
  ApiPreviewTemplateDocSchema,
  ApiTemplatePreviewSchema,
  ApiTemplateSchema,
  ApiTemplateSummarySchema,
  ApiTestSendResultSchema,
  ApiTestSendSchema,
  ApiUpdateTemplateDocSchema,
  ApiValidationResultSchema,
  dataEnvelope,
} from "./schemas";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "./pagination";

// Adds `.openapi()` to zod's prototype; the registry needs it on every schema it names.
extendZodWithOpenApi(z);

/** Every API v1 operation as `METHOD /path`; a test checks each one is in the spec and has a route. */
export const API_V1_OPERATIONS = [
  "GET /api/v1/me",
  "GET /api/v1/openapi.json",
  "GET /api/v1/templates",
  "POST /api/v1/templates",
  "GET /api/v1/templates/{id}",
  "PATCH /api/v1/templates/{id}",
  "POST /api/v1/templates/preview",
  "POST /api/v1/templates/{id}/test-send",
  "GET /api/v1/triggers",
  "POST /api/v1/triggers",
  "GET /api/v1/triggers/{id}",
  "PATCH /api/v1/triggers/{id}",
  "GET /api/v1/automations",
  "POST /api/v1/automations",
  "GET /api/v1/automations/{id}",
  "PUT /api/v1/automations/{id}",
  "POST /api/v1/automations/{id}/publish",
  "POST /api/v1/automations/{id}/pause",
  "POST /api/v1/automations/{id}/test-runs",
  "GET /api/v1/automation-runs/{id}",
  "GET /api/v1/events",
  "POST /api/v1/events",
  "GET /api/v1/segments",
  "POST /api/v1/segments",
  "GET /api/v1/segments/{id}",
  "GET /api/v1/guide",
] as const;

function buildRegistry(): OpenAPIRegistry {
  const registry = new OpenAPIRegistry();
  const bearerAuth = registry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
    description: "An API key with the manage permission: `Authorization: Bearer snl_...`.",
  });
  // Only the schema `register` returns becomes a $ref; the original would be inlined.
  const apiError = registry.register("ApiError", ApiErrorSchema);
  const me = registry.register("Me", ApiMeSchema);

  const errorResponse = (description: string) => ({
    description,
    content: { "application/json": { schema: apiError } },
  });
  /** Answers every authenticated operation can give, whatever it does. */
  const commonErrors = {
    401: errorResponse("Missing, malformed or unknown API key."),
    403: errorResponse("The key lacks the permission this operation needs (PERMISSION_REQUIRED)."),
    429: errorResponse("Too many requests; retry after the Retry-After header."),
    500: errorResponse("Something failed on Senlo's side; retry with backoff."),
  };

  registry.registerPath({
    method: "get",
    path: "/api/v1/me",
    operationId: "getMe",
    summary: "Who is calling",
    description: "The project, permissions and instance behind the API key. Use it to check a connection.",
    security: [{ [bearerAuth.name]: [] }],
    responses: {
      200: { description: "The caller.", content: { "application/json": { schema: dataEnvelope(me) } } },
      ...commonErrors,
    },
  });

  const json = <T extends z.ZodTypeAny>(schema: T) => ({ content: { "application/json": { schema } } });
  const security = [{ [bearerAuth.name]: [] }];
  const idParam = z.object({ id: z.coerce.number().int().positive().openapi({ param: { name: "id", in: "path" } }) });
  const dryRunQuery = z.object({
    dryRun: z
      .enum(["true", "false"])
      .optional()
      .openapi({ description: "true: check the request and store nothing; answers { valid, warnings }." }),
  });
  const idempotencyHeader = z.object({
    "Idempotency-Key": z
      .string()
      .max(255)
      .optional()
      .openapi({ description: "Retrying with the same key and body within a day answers as the first time and creates nothing twice." }),
  });
  const template = registry.register("Template", ApiTemplateSchema);
  const templateWithWarnings = registry.register("TemplateWithWarnings", ApiTemplateWithWarningsSchema);
  const templateSummary = registry.register("TemplateSummary", ApiTemplateSummarySchema);
  const validation = registry.register("ValidationResult", ApiValidationResultSchema);
  const invalid = { 400: errorResponse("The request is invalid; `issues` lists the fields, with their paths.") };
  const notFound = { 404: errorResponse("No such record in the key's project.") };

  registry.registerPath({
    method: "get",
    path: "/api/v1/templates",
    operationId: "listTemplates",
    summary: "List templates",
    description: "The project's templates, newest first, without their designs.",
    security,
    request: {
      query: z.object({
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(MAX_PAGE_SIZE)
          .optional()
          .openapi({ description: `Page size, default ${DEFAULT_PAGE_SIZE}.` }),
        cursor: z.string().optional().openapi({ description: "nextCursor of the previous page." }),
      }),
    },
    responses: {
      200: {
        description: "A page of templates.",
        ...json(dataEnvelope(z.object({ items: z.array(templateSummary), nextCursor: z.string().nullable() }))),
      },
      ...invalid,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/templates",
    operationId: "createTemplate",
    summary: "Create a template",
    description:
      "From a design document (blocks, not HTML): the server renders the HTML, and the template opens in the visual editor. Its first version is kept.",
    security,
    request: { query: dryRunQuery, headers: idempotencyHeader, body: json(ApiCreateTemplateDocSchema) },
    responses: {
      201: { description: "The template, with warnings about its design.", ...json(dataEnvelope(templateWithWarnings)) },
      200: { description: "dryRun: the request is valid.", ...json(dataEnvelope(validation)) },
      ...invalid,
      409: errorResponse("Idempotency-Key reused for another request, or the first one is still running."),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/templates/{id}",
    operationId: "getTemplate",
    summary: "Get a template",
    description: "One template with its design document.",
    security,
    request: { params: idParam },
    responses: { 200: { description: "The template, with warnings about its design.", ...json(dataEnvelope(templateWithWarnings)) }, ...notFound, ...commonErrors },
  });

  registry.registerPath({
    method: "patch",
    path: "/api/v1/templates/{id}",
    operationId: "updateTemplate",
    summary: "Change a template",
    description:
      "Changes the fields sent; design replaces the whole document. Each change is kept as a version that can be restored in the editor.",
    security,
    request: { params: idParam, query: dryRunQuery, body: json(ApiUpdateTemplateDocSchema) },
    responses: {
      200: { description: "The template as changed, with warnings about its design, or (dryRun) { valid, warnings }.", ...json(dataEnvelope(templateWithWarnings)) },
      ...invalid,
      ...notFound,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/templates/preview",
    operationId: "previewTemplate",
    summary: "Preview a template",
    description:
      "Renders a saved template (templateId) or an unsaved design, with data for its variables. Stores and sends nothing.",
    security,
    request: { body: json(ApiPreviewTemplateDocSchema) },
    responses: {
      200: { description: "The rendered email.", ...json(dataEnvelope(registry.register("TemplatePreview", ApiTemplatePreviewSchema))) },
      ...invalid,
      ...notFound,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/templates/{id}/test-send",
    operationId: "sendTestTemplate",
    summary: "Send a test",
    description:
      "Sends the saved template now, through the project's sending (Senlo Cloud: from its verified domain; self-hosted: its provider), to a member of the project's organization (self-hosted: the project owner). Any other address is refused with RECIPIENT_NOT_ALLOWED and the allowed ones in details.allowed. Senlo Cloud, sending not on yet (domain not verified or still in review): the test goes through Senlo's sandbox (Senlo's sender, members with a confirmed address only, 30 per organization) and the answer has `sandbox`; the used-up allowance is SANDBOX_LIMIT_REACHED.",
    security,
    request: { params: idParam, headers: idempotencyHeader, body: json(ApiTestSendSchema) },
    responses: {
      200: { description: "Accepted for delivery.", ...json(dataEnvelope(ApiTestSendResultSchema)) },
      ...invalid,
      ...notFound,
      502: errorResponse("The provider refused the email or did not answer (PROVIDER_ERROR)."),
      ...commonErrors,
      403: errorResponse(
        "The key lacks the permission (PERMISSION_REQUIRED), the address may not get tests (RECIPIENT_NOT_ALLOWED), or the sandbox allowance is used up (SANDBOX_LIMIT_REACHED).",
      ),
    },
  });

  const trigger = registry.register("Trigger", ApiTriggerSchema);
  const pageQuery = z.object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_PAGE_SIZE)
      .optional()
      .openapi({ description: `Page size, default ${DEFAULT_PAGE_SIZE}.` }),
    cursor: z.string().optional().openapi({ description: "nextCursor of the previous page." }),
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/triggers",
    operationId: "listTriggers",
    summary: "List triggers",
    description: "The project's triggers, newest first. A trigger's id is what POST /api/triggered takes.",
    security,
    request: { query: pageQuery },
    responses: {
      200: {
        description: "A page of triggers.",
        ...json(dataEnvelope(z.object({ items: z.array(trigger), nextCursor: z.string().nullable() }))),
      },
      ...invalid,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/triggers",
    operationId: "createTrigger",
    summary: "Create a trigger",
    description:
      "A trigger sends one template from your code: POST /api/triggered with its id, a recipient and data for its variables. variablesSchema holds sample values by name; each name is a {{merge tag}} in the editor.",
    security,
    request: { query: dryRunQuery, headers: idempotencyHeader, body: json(ApiCreateTriggerSchema) },
    responses: {
      201: { description: "The trigger.", ...json(dataEnvelope(trigger)) },
      200: { description: "dryRun: the request is valid.", ...json(dataEnvelope(validation)) },
      ...invalid,
      409: errorResponse("Idempotency-Key reused for another request, or the first one is still running."),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/triggers/{id}",
    operationId: "getTrigger",
    summary: "Get a trigger",
    security,
    request: { params: idParam },
    responses: { 200: { description: "The trigger.", ...json(dataEnvelope(trigger)) }, ...notFound, ...commonErrors },
  });

  registry.registerPath({
    method: "patch",
    path: "/api/v1/triggers/{id}",
    operationId: "updateTrigger",
    summary: "Change a trigger",
    description: "Changes the fields sent, the template included; null clears an optional field.",
    security,
    request: { params: idParam, query: dryRunQuery, body: json(ApiUpdateTriggerDocSchema) },
    responses: {
      200: { description: "The trigger as changed, or (dryRun) { valid, warnings }.", ...json(dataEnvelope(trigger)) },
      ...invalid,
      ...notFound,
      ...commonErrors,
    },
  });

  const automation = registry.register("Automation", ApiAutomationSchema);
  const automationWithExport = registry.register("AutomationWithExport", ApiAutomationWithExportSchema);
  const automationWithWarnings = registry.register("AutomationWithWarnings", ApiAutomationWithWarningsSchema);
  const event = registry.register("Event", ApiEventSchema);
  const notPublishable = {
    409: errorResponse("NOT_PUBLISHABLE: the automation cannot run as it is; details.reasons lists every problem."),
  };

  registry.registerPath({
    method: "get",
    path: "/api/v1/automations",
    operationId: "listAutomations",
    summary: "List automations",
    description: "The project's automations, newest first, without their graphs.",
    security,
    request: { query: pageQuery },
    responses: {
      200: {
        description: "A page of automations.",
        ...json(dataEnvelope(z.object({ items: z.array(automation), nextCursor: z.string().nullable() }))),
      },
      ...invalid,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/automations",
    operationId: "createAutomation",
    summary: "Create an automation",
    description:
      "A new draft from an export (the format GET returns). Every email step must resolve to a trigger of the project: by the id in emails, or by a trigger with the emailRef's name. The draft does not run until published.",
    security,
    request: { query: dryRunQuery, headers: idempotencyHeader, body: json(ApiImportAutomationDocSchema) },
    responses: {
      201: { description: "The draft, with its export and warnings.", ...json(dataEnvelope(automationWithWarnings)) },
      200: { description: "dryRun: the request is valid.", ...json(dataEnvelope(validation)) },
      ...invalid,
      409: errorResponse("Idempotency-Key reused for another request, or the first one is still running."),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/automations/{id}",
    operationId: "getAutomation",
    summary: "Get an automation",
    description: "The automation and its draft as an export: graph and settings.",
    security,
    request: { params: idParam },
    responses: {
      200: { description: "The automation, with warnings.", ...json(dataEnvelope(automationWithWarnings)) },
      ...notFound,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "put",
    path: "/api/v1/automations/{id}",
    operationId: "replaceAutomation",
    summary: "Replace an automation's draft",
    description:
      "Replaces the graph, settings and name with an export. Steps and edges keep their ids where the automation has them (statistics and stored header secrets stay). On a live automation this publishes at once, as a save in the builder does, so the new graph must be complete; pause first to keep an incomplete draft.",
    security,
    request: { params: idParam, query: dryRunQuery, body: json(ApiImportAutomationDocSchema) },
    responses: {
      200: { description: "The automation as replaced, with warnings, or (dryRun) { valid, warnings }.", ...json(dataEnvelope(automationWithWarnings)) },
      ...invalid,
      ...notFound,
      ...notPublishable,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/automations/{id}/publish",
    operationId: "publishAutomation",
    summary: "Publish",
    description: "Goes live with the builder's checks: the saved draft becomes the version new runs start on.",
    security,
    request: { params: idParam },
    responses: {
      200: { description: "The automation, ACTIVE.", ...json(dataEnvelope(automation)) },
      ...notFound,
      ...notPublishable,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/automations/{id}/pause",
    operationId: "pauseAutomation",
    summary: "Pause",
    description: "No new runs start; runs in flight finish on their version. Only a live automation can be paused.",
    security,
    request: { params: idParam },
    responses: {
      200: { description: "The automation, PAUSED.", ...json(dataEnvelope(automation)) },
      ...invalid,
      ...notFound,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/automations/{id}/test-runs",
    operationId: "testAutomation",
    summary: "Start a test run",
    description:
      "Runs the saved draft for one contact, with a sample event payload: delays are skipped, a wait for an event lasts at most 60 seconds, emails are real sends. The address must belong to a member of the organization (self-hosted: the project owner); the contact is created if needed. Senlo Cloud, sending not on yet (domain not verified or still in review): the emails go through Senlo's sandbox, to members with a confirmed address only, counted against the organization's 30 sandbox tests. Poll GET /api/v1/automation-runs/{runId} for the outcome.",
    security,
    request: { params: idParam, headers: idempotencyHeader, body: json(ApiTestRunDocSchema) },
    responses: {
      201: { description: "Started.", ...json(dataEnvelope(z.object({ runId: z.number().int() }))) },
      ...invalid,
      ...notFound,
      ...notPublishable,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/automations/{id}/stats",
    operationId: "getAutomationStats",
    summary: "Get statistics",
    description:
      "How the automation did over the last days: runs that started, by outcome (goal = converted), messages sent, each step's passes by status, what contacts paid after a click in its emails and a chart. Test runs are left out. Use it to find the step where contacts drop out.",
    security,
    request: {
      params: idParam,
      query: z.object({
        days: z.coerce.number().int().min(1).max(365).optional().openapi({ description: "The period in days, default 30." }),
        interval: z
          .enum(["hour", "day"])
          .optional()
          .openapi({ description: "The chart's buckets, default day. Hourly only up to 7 days." }),
        channel: z
          .enum(["email", "sms", "slack", "discord", "teams", "telegram"])
          .optional()
          .openapi({ description: "Only messages on this channel in sent, messages and the chart; runs and steps are not filtered." }),
      }),
    },
    responses: {
      200: { description: "The statistics.", ...json(dataEnvelope(registry.register("AutomationStats", ApiAutomationStatsSchema))) },
      ...invalid,
      ...notFound,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/automations/{id}/ab-tests",
    operationId: "getAutomationAbTests",
    summary: "Get A/B test results",
    description:
      "Every A/B test step of the automation's draft: whether it runs or has a winner (picked by the user in the app), and each variant's results since the test started: runs, goals, delivered, unique opens and clicks, unsubscribes, and their rates. Test runs are left out. Compare by conversion when the automation has a goal, by clicks otherwise; with fewer than 100 delivered per variant the difference is noise.",
    security,
    request: { params: idParam },
    responses: {
      200: { description: "The A/B tests.", ...json(dataEnvelope(registry.register("AutomationAbTests", ApiAutomationAbTestsSchema))) },
      ...notFound,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/automation-runs/{id}",
    operationId: "getAutomationRun",
    summary: "Get a run",
    description: "A run and its steps (current pass): what each step did, and the error of one that failed.",
    security,
    request: { params: idParam },
    responses: {
      200: { description: "The run.", ...json(dataEnvelope(registry.register("AutomationRun", ApiAutomationRunSchema))) },
      ...notFound,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/events",
    operationId: "listEvents",
    summary: "List events",
    description:
      "The events of this workspace, to name them in automations: the described ones, those that came without a description (the latest 50), those an automation names but that never came, and Senlo's own. Each with what it means, its payload fields with their types, when the last one came, how many came lately and which automations use it. The latest to come first, those that never came after them, Senlo's own last. An event nobody described is listed only while the workspace's log retention has it.",
    security,
    responses: {
      200: { description: "The events.", ...json(dataEnvelope(z.object({ items: z.array(event) }))) },
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/events",
    operationId: "createEvent",
    summary: "Describe an event",
    description:
      "Writes down an event the user's server sends, or will send: what it means and what its payload carries, so people and agents know it before the first one comes. It does not send the event and starts nothing; the code does, with POST /api/events. The name cannot be changed later. An event that is already described answers 409 CONFLICT; the user edits descriptions in the app.",
    security,
    request: { query: dryRunQuery, headers: idempotencyHeader, body: json(ApiCreateEventSchema) },
    responses: {
      201: { description: "The event.", ...json(dataEnvelope(event)) },
      200: { description: "dryRun: the request is valid.", ...json(dataEnvelope(validation)) },
      ...invalid,
      409: errorResponse(
        "CONFLICT: the event is already described. LIMIT_REACHED: the workspace has 500 described events. Or Idempotency-Key reused for another request, or the first one is still running.",
      ),
      ...commonErrors,
    },
  });

  const segment = registry.register("Segment", ApiSegmentSchema);

  registry.registerPath({
    method: "get",
    path: "/api/v1/segments",
    operationId: "listSegments",
    summary: "List segments",
    description:
      "The segments of this workspace, by name: groups of contacts by rules on their fields and on what they did, kept up to date by themselves. Each with its rules and how many contacts are in it. An automation can start when someone enters or leaves one, and a condition can ask whether they are in one. Who is in a segment is shown in the app, not here.",
    security,
    responses: {
      200: { description: "The segments.", ...json(dataEnvelope(z.object({ items: z.array(segment) }))) },
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/segments",
    operationId: "createSegment",
    summary: "Create a segment",
    description:
      "Creates a segment. It sends nothing and starts no automation: whoever matches at first counts as having been in it. Check the rules with dryRun, which answers how many contacts match. The user changes and deletes segments in the app.",
    security,
    request: { query: dryRunQuery, headers: idempotencyHeader, body: json(ApiCreateSegmentDocSchema) },
    responses: {
      201: { description: "The segment, building.", ...json(dataEnvelope(registry.register("SegmentWithWarnings", ApiSegmentWithWarningsSchema))) },
      200: { description: "dryRun: the rules are valid, and how many contacts match.", ...json(dataEnvelope(registry.register("SegmentCheck", ApiSegmentCheckSchema))) },
      ...invalid,
      409: errorResponse(
        "DUPLICATE_ENTRY: the workspace has a segment of this name. Or Idempotency-Key reused for another request, or the first one is still running.",
      ),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/segments/{id}",
    operationId: "getSegment",
    summary: "Get a segment",
    description: "One segment: its rules and how many contacts are in it.",
    security,
    request: { params: idParam },
    responses: {
      200: { description: "The segment.", ...json(dataEnvelope(segment)) },
      ...notFound,
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/guide",
    operationId: "getGuide",
    summary: "The format guide",
    description:
      "Public: no API key needed. Everything a coding agent needs to write Senlo content: the rules (guide, Markdown), JSON Schemas of the design document and the automation export, every block type with a valid starting value, every automation step type, and examples that pass the API's checks. Read it before the first template or automation.",
    responses: {
      200: {
        description: "The guide.",
        ...json(
          dataEnvelope(
            z.object({
              version: z.number().int(),
              designVersion: z.number().int(),
              guide: z.string().describe("The rules, in Markdown."),
              schemas: z.object({ emailDesignDocument: z.record(z.unknown()), automationExport: z.record(z.unknown()) }),
              blocks: z.array(z.object({ type: z.string(), label: z.string(), example: z.record(z.unknown()) })),
              stepTypes: z.array(z.object({ type: z.string(), summary: z.string(), data: z.string() })),
              examples: z.record(z.unknown()),
            }),
          ),
        ),
      },
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/openapi.json",
    operationId: "getOpenApiSpec",
    summary: "This specification",
    description: "Public: no API key needed.",
    responses: {
      200: { description: "OpenAPI 3.0 document.", content: { "application/json": { schema: z.object({}).passthrough() } } },
    },
  });

  return registry;
}

let cached: ReturnType<OpenApiGeneratorV3["generateDocument"]> | undefined;

/** The API v1 OpenAPI document, generated once from the zod schemas. */
export function apiV1OpenApiDocument() {
  cached ??= new OpenApiGeneratorV3(buildRegistry().definitions).generateDocument({
    openapi: "3.0.3",
    info: {
      title: "Senlo API v1",
      version: "1.0.0",
      description: [
        "Manage templates, triggers and automations of one project.",
        "",
        "Every response is JSON. Success: `{ \"data\": ... }`. Failure: `{ \"error\": { code, message, hint, issues?, requestId } }`.",
        "Every response carries `X-Request-Id`.",
      ].join("\n"),
    },
    servers: [{ url: "/" }],
  });
  return cached;
}
