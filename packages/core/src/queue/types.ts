import type { SendStream } from "../ports";

export type EmailJobData = {
  projectId: number;
  campaignId: number;
  contactId: number | null;
  logId?: number | null;
  email: string;
  from: string;
  subject: string;
  /**
   * The finished message, sent as is: no merge tags, tracking or unsubscribe
   * link are applied. Only the editor's test send sets it; campaigns and
   * triggered sends always queue `templateId`, imported HTML templates too.
   */
  html?: string;
  /**
   * What to render, instead of the result. A campaign for a hundred thousand
   * recipients used to put a hundred thousand copies of the same HTML into
   * Redis; now each job carries an id and this recipient's merge tag values.
   */
  templateId?: number;
  renderData?: Record<string, any>;
  baseUrl?: string;
  preheader?: string;
  title?: string;
  unsubscribePageUrl?: string;
  /** The provider to send through; absent for a sandbox send. */
  providerId?: number;
  /**
   * An automation test run in a workspace with no provider (IHO-25): sent
   * through the host's `TestSandbox`, from its own sender, counted against
   * its allowance. Its recipient was checked when the job was queued.
   */
  sandbox?: boolean;
  replyTo?: string;
  /**
   * One-click unsubscribe endpoint for this recipient. The List-Unsubscribe
   * headers are built at send time rather than here, so the job stays small.
   */
  unsubscribeOneClickUrl?: string;
  /**
   * Passed to the mailer. A job queued before the field existed has none and
   * is sent as transactional.
   */
  stream?: SendStream;
  /**
   * When the host's sending limit first deferred this send (ISO time,
   * IHO-106). Set by the worker; after `MAX_SEND_WAIT_MS` from it the send fails.
   */
  firstDeferredAt?: string;
};

export type AutomationJobData = {
  executionId: number;
  nodeId: string;
  /** The run's generation when the job was queued; a job of an earlier pass (before a restart) is dropped. */
  generation?: number;
};

/**
 * `contact`: check one contact against its project's segments. `build`:
 * check all contacts against one segment. `check`: the hourly look at rules
 * with a span of time.
 */
export type SegmentJobData =
  | { type: "contact"; projectId: number; contactId: number }
  | { type: "build"; segmentId: number; revision: number }
  | { type: "check" };

/** The import of a connected service's customers; `startedAt` tells it from a later import of the same integration. */
export type IntegrationJobData = {
  integrationId: number;
  startedAt: string;
};
