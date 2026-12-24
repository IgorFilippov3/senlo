// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { EmailJobData, AutomationJobData, IntegrationJobData, SegmentJobData } from "./types";

export const EMAIL_QUEUE_NAME = "email-queue";
export const AUTOMATION_QUEUE_NAME = "automation-queue";
export const INTEGRATION_QUEUE_NAME = "integration-queue";
export const SEGMENT_QUEUE_NAME = "segment-queue";

const SEGMENT_CHECK_JOB = "segment-check";

/** Every hour, off the round one. */
const SEGMENT_CHECK_SCHEDULE = { pattern: "7 * * * *", tz: "UTC" };

/** Where queues and workers keep their state. */
export interface QueueConnection {
  connection: Redis;
  /** Key prefix, `SenloConfig.queuePrefix`. */
  prefix: string;
}

export interface SenloQueues {
  email: Queue<EmailJobData>;
  automation: Queue<AutomationJobData>;
  integration: Queue<IntegrationJobData>;
  segment: Queue<SegmentJobData>;
}

/**
 * The queues, created on demand rather than on import, so the prefix
 * and the connection come from the app's config.
 */
export function createQueues({ connection, prefix }: QueueConnection): SenloQueues {
  // Cast: BullMQ bundles its own ioredis types, which differ from ours.
  const options = { connection: connection as any, prefix };

  return {
    email: new Queue<EmailJobData>(EMAIL_QUEUE_NAME, {
      ...options,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 5000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    }),
    automation: new Queue<AutomationJobData>(AUTOMATION_QUEUE_NAME, {
      ...options,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    }),
    integration: new Queue<IntegrationJobData>(INTEGRATION_QUEUE_NAME, {
      ...options,
      defaultJobOptions: {
        // A failed import says why on the page; the user starts it again.
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: 50,
      },
    }),
    segment: new Queue<SegmentJobData>(SEGMENT_QUEUE_NAME, {
      ...options,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: true,
        removeOnFail: 50,
      },
    }),
  };
}

/** Registers the hourly look at segments with a span of time; an upsert, so any number of workers makes one job an hour. */
export async function scheduleSegmentCheck(queue: Queue<SegmentJobData>): Promise<void> {
  await queue.upsertJobScheduler(SEGMENT_CHECK_JOB, SEGMENT_CHECK_SCHEDULE, { name: "check", data: { type: "check" } });
}
