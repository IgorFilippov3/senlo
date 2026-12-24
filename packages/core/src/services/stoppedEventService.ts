// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { QuotaExceededError } from "../errors";
import { consoleLogger, logError, type Logger } from "../logger";
import type { ISegmentRepository, IWorkflowExecutionRepository, IWorkflowRepository } from "../ports";
import { daysBefore } from "../segments";
import { stoppedEventOf } from "../workflow-events";
import type { AutomationService } from "./automationService";

/** Contacts read at once. */
export const STOPPED_BATCH = 500;

export interface StoppedEventRepositories {
  workflows: Pick<IWorkflowRepository, "findLiveStopped" | "markStoppedChecked" | "getVersion">;
  executions: Pick<IWorkflowExecutionRepository, "lastStartedAt">;
  segments: Pick<ISegmentRepository, "lastDidBetween">;
}

/**
 * Starts automations on what did not happen: an "event stopped" trigger
 * fires for a contact `days` after they last did the event. Looked at every
 * hour, each time for those whose days ran out since the time before, so a
 * contact is taken once per silence, and those silent before the automation
 * went live are not taken at all.
 */
export class StoppedEventService {
  constructor(
    private readonly repos: StoppedEventRepositories,
    private readonly automation: Pick<AutomationService, "startOnTrigger">,
    private readonly logger: Logger = consoleLogger,
  ) {}

  async run(now: Date = new Date()): Promise<void> {
    let afterId = 0;
    for (;;) {
      const workflows = await this.repos.workflows.findLiveStopped({ afterId, limit: 100 });
      if (workflows.length === 0) return;
      afterId = workflows[workflows.length - 1].id;
      for (const workflow of workflows) {
        try {
          await this.check(workflow, now);
        } catch (error) {
          // The next hour starts from where this one did.
          logError(this.logger, "Could not look for contacts who stopped", error, { workflowId: workflow.id });
        }
      }
    }
  }

  private async check(
    { id, projectId, activeVersionId, checkedAt }: Awaited<ReturnType<IWorkflowRepository["findLiveStopped"]>>[number],
    now: Date,
  ): Promise<void> {
    const version = await this.repos.workflows.getVersion(activeVersionId);
    const watched = stoppedEventOf(version?.graph.nodes.find((n) => n.type === "trigger")?.data);
    if (watched && checkedAt) {
      const { event, days } = watched;
      const span = { event, from: daysBefore(checkedAt, days), before: daysBefore(now, days), limit: STOPPED_BATCH };
      let afterContact = 0;
      for (;;) {
        const people = await this.repos.segments.lastDidBetween(projectId, { ...span, afterId: afterContact });
        for (const { contactId, lastAt } of people) {
          // An hour cut short is gone through again: whom it reached has a run from after their days ran out.
          const started = await this.repos.executions.lastStartedAt(id, contactId);
          if (started && daysBefore(started, days) >= lastAt) continue;
          try {
            await this.automation.startOnTrigger({
              workflowId: id,
              projectId,
              contactId,
              event: { name: "event_stopped", payload: { event, days, last_at: lastAt.toISOString() } },
            });
          } catch (error) {
            if (!(error instanceof QuotaExceededError)) throw error;
            this.logger.warn("Plan limit: contacts who stopped start no automation", { workflowId: id, projectId });
            return this.repos.workflows.markStoppedChecked(id, now);
          }
        }
        if (people.length < STOPPED_BATCH) break;
        afterContact = people[people.length - 1].contactId;
      }
    }
    await this.repos.workflows.markStoppedChecked(id, now);
  }
}
