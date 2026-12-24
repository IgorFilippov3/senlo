// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Worker } from "bullmq";
import type { AccessPolicy } from "../access";
import type { MailSettings } from "../config";
import {
  ServiceHooks,
  type AuditLog,
  type QuotaPolicy,
  type RetentionPolicy,
  type UsageMeter,
} from "../hooks";
import { fixedBaseUrl, type ResolveBaseUrl } from "../base-url";
import { createServices, type Repositories } from "../composition";
import { consoleLogger, type Logger } from "../logger";
import { allowAllOutbound, type OutboundPolicy } from "../outbound";
import type { HostedSending, SenderPolicy, TestSandbox } from "../ports";
import { LogRetentionService } from "../services/logRetentionService";
import {
  createMaintenanceQueue,
  createMaintenanceWorker,
  scheduleAutomationSweep,
  scheduleLogRetention,
} from "./maintenance";
import { createQueues, scheduleSegmentCheck, type QueueConnection } from "./queue";
import {
  AutomationWorkerProcessor,
  EmailWorkerProcessor,
  createAutomationWorker,
  createEmailWorker,
  createIntegrationWorker,
  createSegmentWorker,
} from "./worker";

export interface RunningWorkers {
  /** Stops taking jobs and waits for the running ones. */
  close(): Promise<void>;
}

/**
 * Starts the email and automation workers, and the maintenance worker with
 * the automation sweeper and the daily log retention run. Everything an app's worker process used to
 * assemble by hand - queues, services, processors, logging - so a second
 * app runs the same workers with one call.
 */
export function startWorkers({
  repositories,
  connection,
  settings,
  logger = consoleLogger,
  access,
  usage,
  quota,
  audit,
  retention,
  resolveBaseUrl = fixedBaseUrl(settings.appUrl),
  outbound = allowAllOutbound,
  sandbox,
  hostedSending,
  senders,
}: {
  repositories: Repositories;
  connection: QueueConnection;
  settings: MailSettings;
  logger?: Logger;
  /** Passed to `createServices`; see its `access`. */
  access?: AccessPolicy;
  /** See `createServices`; the email worker records each send and checks the plan before it. */
  usage?: UsageMeter;
  quota?: QuotaPolicy;
  audit?: AuditLog;
  /**
   * How long each project's delivery log and raw events are kept. Default:
   * forever, nothing is deleted. `runSenloWorker` passes `LOG_RETENTION_DAYS`.
   */
  retention?: RetentionPolicy;
  /** See `createServices`; triggered sends build their links with it. */
  resolveBaseUrl?: ResolveBaseUrl;
  /** See `createServices`; the API condition node and SMTP sends go through it. */
  outbound?: OutboundPolicy;
  /** See `createServices`; the email worker sends automation test runs of workspaces with no provider through it. */
  sandbox?: TestSandbox;
  /** See `createServices`; the email worker sends through `SENLO` providers with it. */
  hostedSending?: HostedSending;
  /** See `createServices`; automations' emails without a sender go out from the workspace's own domain. */
  senders?: SenderPolicy;
}): RunningWorkers {
  const queues = createQueues(connection);
  const services = createServices({
    repositories,
    queues,
    settings,
    logger,
    access,
    usage,
    quota,
    audit,
    retention,
    resolveBaseUrl,
    outbound,
    sandbox,
    hostedSending,
    senders,
  });

  const emailProcessor = new EmailWorkerProcessor(
    settings,
    repositories.campaigns,
    repositories.providers,
    repositories.templates,
    repositories.sendLogs,
    repositories.suppressions,
    logger,
    new ServiceHooks({ usage, quota }, logger),
    outbound,
    services.automation.onContactBlocked,
    sandbox ? { sandbox, projects: repositories.projects } : undefined,
    hostedSending,
  );
  const automationProcessor = new AutomationWorkerProcessor(
    services.automation,
    settings,
  );

  const workers: Array<[string, Worker]> = [
    ["email", createEmailWorker(emailProcessor, connection)],
    ["automation", createAutomationWorker(automationProcessor, connection)],
    ["integration", createIntegrationWorker(services.integrations, connection)],
    ["segment", createSegmentWorker(services.segment, services.stoppedEvents, connection)],
  ];

  // The maintenance worker runs the automation sweeper every five minutes
  // and, with a retention repository, the daily cleanup. The retention job
  // runs even with nothing to delete (self-hosted without
  // LOG_RETENTION_DAYS): it also prunes the record of yesterday's unique
  // openers.
  const maintenanceQueue = createMaintenanceQueue(connection);
  const logRetention = repositories.logRetention
    ? new LogRetentionService(repositories.logRetention, new ServiceHooks({ retention }, logger), logger)
    : undefined;
  workers.push([
    "maintenance",
    createMaintenanceWorker({ retention: logRetention, automation: services.automation }, connection),
  ]);
  const scheduleFailed = (what: string) => (error: unknown) =>
    logger.error(`Failed to schedule ${what}`, { error: error instanceof Error ? error.message : String(error) });
  scheduleAutomationSweep(maintenanceQueue).catch(scheduleFailed("the automation sweeper"));
  scheduleSegmentCheck(queues.segment).catch(scheduleFailed("the segment check"));
  if (logRetention) scheduleLogRetention(maintenanceQueue).catch(scheduleFailed("log retention"));

  for (const [name, worker] of workers) {
    worker.on("completed", (job) =>
      logger.info(`[${name}] job completed`, { jobId: job.id }),
    );
    worker.on("failed", (job, error) =>
      logger.error(`[${name}] job failed`, {
        jobId: job?.id,
        error: error.message,
      }),
    );
  }
  logger.info("Workers started", { workers: workers.map(([name]) => name) });

  return {
    async close() {
      await Promise.all(workers.map(([, worker]) => worker.close()));
      await Promise.all(Object.values(queues).map((queue) => queue.close()));
      await maintenanceQueue.close();
    },
  };
}
