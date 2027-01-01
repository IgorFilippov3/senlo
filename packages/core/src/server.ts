// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * `@senlo/core/server` - the services, for server code only.
 *
 * The root entry (`@senlo/core`) is imported by client components too, so it
 * stays free of anything Node-only. Services and mail adapters live here;
 * queues, workers and the Redis connection live in `@senlo/core/queue`.
 */
export * from "./services/audienceService";
export * from "./services/contactService";
export * from "./services/segmentService";
export * from "./services/siteTrackingService";
export * from "./services/siteCollectService";
export * from "./site-tokens";
export * from "./services/stoppedEventService";
export * from "./services/authService";
export * from "./services/automationService";
export * from "./services/automationRunsService";
export * from "./services/campaignService";
export * from "./services/dashboardService";
export * from "./services/emailProviderService";
export * from "./services/emailTemplateService";
export * from "./services/templateImportService";
export * from "./import/mandrill";
export * from "./services/eventIngestionService";
export * from "./services/eventRegistryService";
export * from "./services/logRetentionService";
export * from "./services/projectService";
export * from "./services/revenueService";
export * from "./services/savedRowService";
export * from "./services/settingsService";
export * from "./services/storage";
export * from "./services/trackingService";
export * from "./services/triggerService";
export * from "./services/unsubscribeService";
export * from "./services/userService";
export * from "./services/mail";
export * from "./services/sms";
export * from "./outbound-public";
export * from "./services/webhook";
export * from "./services/integrations";
export * from "./services/workflowService";
export * from "./services/lifecyclePlanService";
export { generateApiKey, hashApiKey, apiKeyPrefix, API_KEY_PREFIX_LENGTH } from "./api-key";
export * from "./composition";
export * from "./openapi";
export * from "./api-idempotency";
export * from "./api-v1/schemas";
export * from "./api-v1/openapi";
export * from "./api-v1/pagination";
export * from "./api-v1/guide";
