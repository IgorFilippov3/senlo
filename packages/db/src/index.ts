// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

// Database client
export * from "./client";
export * from "./create-repositories";

// Schema (tables, enums, types)
export * from "./schema";

// Daily campaign statistics: live counters and the one-off backfill
export * from "./campaign-stats";
export * from "./contact-event-stats";
export * from "./workflow-stats";
export * from "./last-click";
export * from "./automations-upgrade";

// Starter data for new accounts
export * from "./user-seed";

// Entry point used by both registration paths
export * from "./seed-new-user";

// Repositories
export * from "./repositories/projectRepository";
export * from "./repositories/emailTemplateRepository";
export * from "./repositories/templateVersionRepository";
export * from "./repositories/apiIdempotencyRepository";
export * from "./repositories/campaignRepository";
export * from "./repositories/contactRepository";
export * from "./repositories/contactDirectoryRepository";
export * from "./repositories/contactEventRepository";
export * from "./repositories/eventDefinitionRepository";
export * from "./repositories/siteTrackingRepository";
export * from "./repositories/pageViewRepository";
export * from "./repositories/integrationRepository";
export * from "./repositories/segmentRepository";
export * from "./repositories/emailProviderRepository";
export * from "./repositories/apiKeyRepository";
export * from "./repositories/triggeredSendLogRepository";
export * from "./repositories/revenueRepository";
export * from "./repositories/savedRowRepository";
export * from "./repositories/suppressionRepository";
export * from "./repositories/dashboardRepository";
export * from "./repositories/workflowRepository";
export * from "./repositories/workflowExecutionRepository";
export * from "./repositories/userRepository";
export * from "./repositories/logRetentionRepository";
