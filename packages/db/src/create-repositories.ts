// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { SecretCipher } from "@senlo/core";
import type { Repositories } from "@senlo/core/server";
import type { Database } from "./client";
import { ApiKeyRepository } from "./repositories/apiKeyRepository";
import { CampaignRepository } from "./repositories/campaignRepository";
import { ContactRepository } from "./repositories/contactRepository";
import { ContactDirectoryRepository } from "./repositories/contactDirectoryRepository";
import { ContactEventRepository } from "./repositories/contactEventRepository";
import { EventDefinitionRepository } from "./repositories/eventDefinitionRepository";
import { SiteTrackingRepository } from "./repositories/siteTrackingRepository";
import { PageViewRepository } from "./repositories/pageViewRepository";
import { SegmentRepository } from "./repositories/segmentRepository";
import { IntegrationRepository } from "./repositories/integrationRepository";
import { DashboardRepository } from "./repositories/dashboardRepository";
import { EmailProviderRepository } from "./repositories/emailProviderRepository";
import { EmailTemplateRepository } from "./repositories/emailTemplateRepository";
import { TemplateVersionRepository } from "./repositories/templateVersionRepository";
import { ApiIdempotencyRepository } from "./repositories/apiIdempotencyRepository";
import { LogRetentionRepository } from "./repositories/logRetentionRepository";
import { MessageLogRepository } from "./repositories/messageLogRepository";
import { PhoneSuppressionRepository } from "./repositories/phoneSuppressionRepository";
import { ProjectRepository } from "./repositories/projectRepository";
import { RevenueRepository } from "./repositories/revenueRepository";
import { SavedRowRepository } from "./repositories/savedRowRepository";
import { SuppressionRepository } from "./repositories/suppressionRepository";
import { TriggeredSendLogRepository } from "./repositories/triggeredSendLogRepository";
import { UserRepository } from "./repositories/userRepository";
import { WorkflowExecutionRepository } from "./repositories/workflowExecutionRepository";
import { WorkflowRepository } from "./repositories/workflowRepository";

export interface RepositoryOptions {
  /** Seals provider credentials at rest (`aesGcmCipher(config.secretsKey)` in the apps). */
  secrets: SecretCipher;
}

/**
 * Every repository over one database handle. The concrete classes, so the app
 * keeps their full API; it also satisfies core's `Repositories`, which is
 * what `createServices` and `startWorkers` take.
 */
export function createRepositories(db: Database, { secrets }: RepositoryOptions) {
  const repositories = {
    apiKeys: new ApiKeyRepository(db),
    campaigns: new CampaignRepository(db),
    contacts: new ContactRepository(db),
    contactDirectory: new ContactDirectoryRepository(db),
    contactEvents: new ContactEventRepository(db),
    eventDefinitions: new EventDefinitionRepository(db),
    siteTracking: new SiteTrackingRepository(db),
    pageViews: new PageViewRepository(db),
    segments: new SegmentRepository(db),
    integrations: new IntegrationRepository(db, secrets),
    dashboard: new DashboardRepository(db),
    executions: new WorkflowExecutionRepository(db),
    logRetention: new LogRetentionRepository(db),
    messageLogs: new MessageLogRepository(db),
    phoneSuppressions: new PhoneSuppressionRepository(db),
    projects: new ProjectRepository(db),
    providers: new EmailProviderRepository(db, secrets),
    revenue: new RevenueRepository(db),
    savedRows: new SavedRowRepository(db),
    sendLogs: new TriggeredSendLogRepository(db),
    suppressions: new SuppressionRepository(db),
    templates: new EmailTemplateRepository(db),
    templateVersions: new TemplateVersionRepository(db),
    idempotencyKeys: new ApiIdempotencyRepository(db),
    users: new UserRepository(db),
    workflows: new WorkflowRepository(db, secrets),
  };
  // Checked here, not at every call site: a repository that drifts from the
  // core interface fails this line.
  repositories satisfies Repositories;
  return repositories;
}

export type AppRepositories = ReturnType<typeof createRepositories>;
