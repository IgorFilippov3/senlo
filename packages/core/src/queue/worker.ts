import { Worker, Job, UnrecoverableError, DelayedError } from "bullmq";
import type { EmailJobData, AutomationJobData, IntegrationJobData, SegmentJobData } from "./types";
import type { IntegrationService } from "../services/integrations/integrationService";
import type { SegmentService } from "../services/segmentService";
import type { StoppedEventService } from "../services/stoppedEventService";
import type { EmailProviderType } from "../domain";
import type { ContactBlockedListener, HostedSending, IProjectRepository, TestSandbox } from "../ports";
import {
  ICampaignRepository,
  IEmailProviderRepository,
  ITriggeredSendLogRepository,
  ISuppressionRepository,
  IEmailTemplateRepository,
} from "../ports";
import { MailerFactory } from "../services/mail/index";
import { NOT_SENT_ERROR } from "../services/webhook/webhookService";
import { buildUnsubscribeHeaders } from "../unsubscribe-token";
import type { MailSettings } from "../config";
import { sealTrackingToken, trackingUrls } from "../tracking-token";
import { htmlToPlainText, EMAIL_CLIPPING_BYTES } from "../renderer/htmlToText";
import {
  personalizeEmail,
  isRecipientIndependent,
} from "../renderer/personalize";
import type { EmailTemplate } from "../emailTemplate";
import { renderEmailDesign } from "../renderer/renderEmailDesign";
import type { EmailDesignDocument } from "../emailDesign";
import { AutomationService } from "../services/automationService";
import { consoleLogger, type Logger } from "../logger";
import { MAX_SEND_WAIT_MS, QuotaExceededError, RetryableStepError, SandboxLimitError, StepDeferredError } from "../errors";
import { allowAllOutbound, type OutboundPolicy } from "../outbound";
import { ServiceHooks } from "../hooks";
import {
  AUTOMATION_QUEUE_NAME,
  EMAIL_QUEUE_NAME,
  INTEGRATION_QUEUE_NAME,
  SEGMENT_QUEUE_NAME,
  type QueueConnection,
} from "./queue";

/**
 * How long a rendered campaign template is reused inside one worker process.
 * Short enough that editing a template mid-send is picked up quickly, long
 * enough that a campaign of any size renders once rather than once per message.
 */
const RENDER_CACHE_TTL_MS = 5 * 60 * 1000;
const RENDER_CACHE_MAX_ENTRIES = 20;

interface CachedRender {
  html: string;
  expiresAt: number;
}

export class EmailWorkerProcessor {
  constructor(
    /** Where links point, how they are signed, the default sender. */
    private readonly settings: MailSettings,
    private readonly campaignRepo: ICampaignRepository,
    private readonly providerRepo: IEmailProviderRepository,
    private readonly templateRepo: IEmailTemplateRepository,
    private readonly logRepo?: ITriggeredSendLogRepository,
    private readonly suppressionRepo?: ISuppressionRepository,
    private readonly logger: Logger = consoleLogger,
    private readonly hooks: ServiceHooks = ServiceHooks.none,
    /** Handed to the SMTP mailer: where a user's SMTP host may be. */
    private readonly outbound: OutboundPolicy = allowAllOutbound,
    /** Told after a permanent bounce at send time suppresses the address. */
    private readonly onContactBlocked?: ContactBlockedListener,
    /** Sends a job marked `sandbox` (a test run with no provider, managed); with `projects` to find its workspace. */
    private readonly sandbox?: { sandbox: TestSandbox; projects: Pick<IProjectRepository, "findById"> },
    /** Builds the mailer of a `SENLO` provider (the host's own sending, managed). */
    private readonly hostedSending?: HostedSending,
  ) {}

  /**
   * Templates rendered without recipient data, keyed by campaign and template.
   * Only documents that render the same way for everyone land here: a condition
   * is evaluated against the recipient and a loop repeats a row from their
   * data, so those are still rendered per message.
   */
  private readonly renderCache = new Map<string, CachedRender>();

  private cachedRender(key: string): string | undefined {
    const entry = this.renderCache.get(key);
    if (!entry) return undefined;

    if (entry.expiresAt < Date.now()) {
      this.renderCache.delete(key);
      return undefined;
    }

    return entry.html;
  }

  private cacheRender(key: string, html: string) {
    if (this.renderCache.size >= RENDER_CACHE_MAX_ENTRIES) {
      const oldest = this.renderCache.keys().next().value;
      if (oldest !== undefined) this.renderCache.delete(oldest);
    }

    this.renderCache.set(key, {
      html,
      expiresAt: Date.now() + RENDER_CACHE_TTL_MS,
    });
  }

  /**
   * The document with merge tags still in place. Rendered once per campaign
   * when the result does not depend on who receives it, and per message when
   * it does.
   */
  private async renderTemplate(
    templateId: number,
    campaignId: number,
    options: {
      baseUrl?: string;
      preheader?: string;
      title?: string;
      /** This recipient's values; used only by a document with conditions or loops. */
      data?: EmailJobData["renderData"];
    },
  ): Promise<{ html: string; recipientIndependent: boolean }> {
    const cacheKey = `${campaignId}:${templateId}`;
    const cached = this.cachedRender(cacheKey);
    if (cached !== undefined) {
      return { html: cached, recipientIndependent: true };
    }

    const template = (await this.templateRepo.findById(
      templateId,
    )) as EmailTemplate | null;
    if (!template) throw new Error(`Template ${templateId} not found`);

    if (!template.designJson) {
      // Nothing to render: an imported template is already HTML. It still goes
      // through personalization like any other, for merge tags, tracking and
      // the unsubscribe link.
      this.cacheRender(cacheKey, template.html);
      return { html: template.html, recipientIndependent: true };
    }

    const design = template.designJson as EmailDesignDocument;
    const recipientIndependent = isRecipientIndependent(design);
    // A condition is evaluated and a loop repeated against the recipient's
    // data, so such a document is rendered with it. Without the data every
    // loop rendered nothing and every condition saw empty values: only the
    // editor's preview, which passes mock data, showed them working.
    const html = renderEmailDesign(design, {
      baseUrl: options.baseUrl,
      preheader: options.preheader,
      title: options.title,
      data: recipientIndependent ? undefined : options.data,
    });

    if (recipientIndependent) {
      this.cacheRender(cacheKey, html);
    }

    return { html, recipientIndependent };
  }

  /**
   * The message for one recipient.
   *
   * Rendering happens here rather than when the job is queued. A campaign used
   * to render the document once per contact and put the result into the job, so
   * Redis held one full copy of the email per recipient; the job now carries an
   * id and this recipient's values, and the shared part of the work is done
   * once. A job with `html` is sent as is: the editor's test send, which
   * renders with sample data itself, and jobs queued before this worker
   * rendered (including imported templates queued before 7.6).
   */
  private async buildMessageHtml(data: EmailJobData): Promise<string> {
    if (data.html) return data.html;

    if (!data.templateId) {
      throw new Error("Job has neither rendered HTML nor a template to render");
    }

    const { html: templateHtml } = await this.renderTemplate(
      data.templateId,
      data.campaignId,
      {
        baseUrl: data.baseUrl,
        preheader: data.preheader,
        title: data.title,
        data: data.renderData,
      },
    );

    const baseUrl = data.baseUrl;

    // One sealed token per recipient: it hides the address and cannot be
    // edited to count opens or clicks against another campaign.
    let tracking: { token: string; secret: string; urls: ReturnType<typeof trackingUrls> } | undefined;
    if (baseUrl) {
      const secret = this.settings.linkSigningSecret;
      const token = await sealTrackingToken(
        { campaignId: data.campaignId, email: data.email, ...(data.logId ? { sendLogId: data.logId } : {}) },
        secret,
      );
      tracking = { token, secret, urls: trackingUrls(baseUrl, token) };
    }

    const message = await personalizeEmail(templateHtml, {
      data: data.renderData,
      clickTracking: tracking
        ? {
            clickUrl: tracking.urls.click,
            token: tracking.token,
            secret: tracking.secret,
          }
        : undefined,
      skipTrackingUrls: data.unsubscribePageUrl
        ? [data.unsubscribePageUrl]
        : undefined,
      trackingPixelUrl: tracking?.urls.open,
    });

    if (message.length > EMAIL_CLIPPING_BYTES) {
      this.logger.warn(
        "Message exceeds the Gmail clipping size; everything after the cut is hidden",
        {
          campaignId: data.campaignId,
          bytes: message.length,
          limit: EMAIL_CLIPPING_BYTES,
        },
      );
    }

    return message;
  }

  async processEmailJob(job: Job<EmailJobData>, token?: string) {
    const {
      projectId,
      campaignId,
      contactId,
      logId,
      email,
      from,
      subject,
      providerId,
      replyTo,
      unsubscribeOneClickUrl,
      stream,
    } = job.data;

    try {
      // 1. Suppressed or unsubscribed recipients are never mailed.
      if (this.suppressionRepo) {
        const isSuppressed = await this.suppressionRepo.findSendBlock(
          projectId,
          email,
        );

        if (isSuppressed) {
          const reason = `Recipient is suppressed (Reason: ${isSuppressed.reason})`;
          this.logger.warn("Skipping a suppressed recipient", {
            campaignId,
            contactId,
            reason: isSuppressed.reason,
          });

          if (logId && this.logRepo) {
            await this.logRepo.update(logId, {
              status: "FAILED",
              error: reason,
            });
          }

          if (campaignId !== 0) {
            await this.campaignRepo.logEvent({
              campaignId,
              contactId: contactId && contactId !== 0 ? contactId : null,
              email,
              type: "FAILED",
              metadata: { error: reason },
            });
          }

          return; // Stop processing
        }
      }

      // A plan limit is final for this message: it is recorded as failed and
      // not retried (a retry would hit the same limit).
      const quota = await this.quotaRefusal(projectId);
      if (quota) {
        this.logger.warn("Skipping a send over quota", { campaignId, contactId, reason: quota });
        if (logId && this.logRepo) {
          await this.logRepo.update(logId, { status: "FAILED", error: quota });
        }
        if (campaignId !== 0) {
          await this.campaignRepo.logEvent({
            campaignId,
            contactId: contactId && contactId !== 0 ? contactId : null,
            email,
            type: "FAILED",
            metadata: { error: quota },
          });
        }
        return;
      }

      if (job.data.sandbox) {
        await this.sendThroughSandbox(job.data);
        return;
      }

      const provider = providerId ? await this.providerRepo.findById(providerId) : null;
      if (!provider) throw new Error(`Provider ${providerId} not found`);

      const html = await this.buildMessageHtml(job.data);

      const mailer = MailerFactory.create(provider, this.outbound, this.hostedSending);

      const result = await mailer.send({
        from,
        to: email,
        subject,
        html,
        // Built here rather than at queue time: deriving it from the HTML in
        // the job keeps the job payload from carrying a second copy of the
        // message body.
        text: htmlToPlainText(html),
        replyTo,
        headers: buildUnsubscribeHeaders(unsubscribeOneClickUrl),
        stream,
        tags: {
          project_id: String(projectId),
          campaign_id: String(campaignId),
          contact_id: contactId ? String(contactId) : "0",
        },
      });

      if (!result.success && result.deferUntil) {
        // The host's sending limit is full (IHO-106): later, not never.
        await this.deferEmailJob(job, token, result.deferUntil, result.error);
      }

      if (!result.success) {
        const reason = result.error || "Failed to send email";
        // A bad key or a refused request fails the same way on every retry:
        // BullMQ stops at once instead of three attempts with backoff.
        throw result.permanent ? new UnrecoverableError(reason) : new Error(reason);
      }

      // Never throws: a failing meter must not make the queue retry a send that went out.
      await this.hooks.recordUsage({
        type: "email.sent",
        projectId,
        campaignId: campaignId !== 0 ? campaignId : null,
        // An email was sent through it, so it is an email provider.
        provider: provider.type as EmailProviderType,
      });

      // Update log with provider message ID if it's a triggered send
      if (logId && this.logRepo) {
        const currentLog = await this.logRepo.findById(logId);
        // Only update to SUCCESS if it's still PENDING to avoid overwriting webhooks
        const newStatus =
          currentLog &&
          (["DELIVERED", "BOUNCED", "COMPLAINED"].includes(currentLog.status) ||
            (currentLog.status === "FAILED" && currentLog.error === NOT_SENT_ERROR))
            ? currentLog.status
            : "SUCCESS";

        await this.logRepo.update(logId, {
          providerMessageId: result.messageId,
          status: newStatus as any,
        });
      }

      if (campaignId !== 0) {
        await this.campaignRepo.logEvent({
          campaignId,
          contactId: contactId && contactId !== 0 ? contactId : null,
          email,
          type: "SENT",
          metadata: { provider: provider.type, messageId: result.messageId },
        });
        // No DELIVERED here: the provider accepting a message is not a
        // delivery. It comes from the provider's webhook, as for triggered sends.
      }

      if (result.permanentBounce) {
        // Never throws: the provider has answered, so a failed write here must
        // not make the queue retry and mail an address it just called dead.
        try {
          await this.recordPermanentBounce(projectId, campaignId, contactId, email, logId, provider.type);
        } catch (error) {
          this.logger.error("Failed to record a permanent bounce", {
            jobId: job.id,
            projectId,
            campaignId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      // Moved to a later time (deferEmailJob): nothing failed, the log stays PENDING.
      if (error instanceof DelayedError) throw error;

      const message = error instanceof Error ? error.message : String(error);
      // The last try: no retry follows, so the outcome is written now.
      const final =
        error instanceof UnrecoverableError || (job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1);
      this.logger.error("Failed to process email job", {
        jobId: job.id,
        campaignId,
        final,
        error: message,
      });

      // Without this a triggered send whose every attempt failed stayed
      // PENDING in the send log, and the error was only in the worker's output.
      if (final && logId && this.logRepo) {
        try {
          const current = await this.logRepo.findById(logId);
          if (!current || current.status === "PENDING") {
            await this.logRepo.update(logId, { status: "FAILED", error: message });
          }
        } catch (logError) {
          this.logger.error("Failed to mark a send log as failed", {
            jobId: job.id,
            logId,
            error: logError instanceof Error ? logError.message : String(logError),
          });
        }
      }

      if (final && campaignId !== 0) {
        await this.campaignRepo.logEvent({
          campaignId,
          contactId: contactId && contactId !== 0 ? contactId : null,
          email,
          type: "FAILED",
          metadata: {
            error: error instanceof Error ? error.message : String(error),
          },
        });
      }

      throw error; // Rethrow to let BullMQ handle retries
    }
  }

  /**
   * Moves the job to `until` without spending an attempt (BullMQ
   * `moveToDelayed` + `DelayedError`). The first deferral is kept in the
   * job, so once it has waited `MAX_SEND_WAIT_MS` the send fails for good
   * instead, with the limit's reason. Without a worker token (a direct call,
   * tests) it cannot move the job and fails the same way.
   */
  private async deferEmailJob(job: Job<EmailJobData>, token: string | undefined, until: Date, reason?: string): Promise<never> {
    const now = Date.now();
    const first = job.data.firstDeferredAt ? Date.parse(job.data.firstDeferredAt) : NaN;
    const since = Number.isNaN(first) ? now : first;
    const why = reason || "The sending limit is full";
    if (!token || now - since >= MAX_SEND_WAIT_MS) {
      throw new UnrecoverableError(
        token ? `Not sent: the sending limit stayed full for ${Math.round(MAX_SEND_WAIT_MS / 86_400_000)} days. ${why}` : why,
      );
    }
    if (Number.isNaN(first)) await job.updateData({ ...job.data, firstDeferredAt: new Date(since).toISOString() });
    const at = Math.min(until.getTime(), since + MAX_SEND_WAIT_MS);
    this.logger.info("Email deferred: the sending limit is full", {
      jobId: job.id,
      campaignId: job.data.campaignId,
      until: new Date(at).toISOString(),
    });
    await job.moveToDelayed(at, token);
    throw new DelayedError();
  }

  /**
   * A bounce the provider reported in its send response rather than by
   * webhook: the same outcome as a bounce webhook (log `BOUNCED`, campaign
   * event, suppression), written here because no webhook will come.
   *
   * The send stays counted in usage: the provider took the request, and
   * Cloudflare counts hard bounces against its own quota too.
   */
  private async recordPermanentBounce(
    projectId: number,
    campaignId: number,
    contactId: number | null | undefined,
    email: string,
    logId: number | null | undefined,
    provider: string,
  ): Promise<void> {
    this.logger.info("Suppressing an address the provider refused at send time", {
      projectId,
      campaignId,
      provider,
    });
    if (logId && this.logRepo) {
      await this.logRepo.update(logId, {
        status: "BOUNCED",
        error: "Permanent bounce reported by the provider at send time",
      });
    }
    if (campaignId !== 0) {
      await this.campaignRepo.logEvent({
        campaignId,
        contactId: contactId && contactId !== 0 ? contactId : null,
        email,
        type: "BOUNCE",
        // Same key as webhook events (`<provider>_event`).
        metadata: { [`${provider.toLowerCase()}_event`]: { permanent_bounce: true, at: "send" } },
      });
    }
    if (this.suppressionRepo) {
      const existing = await this.suppressionRepo.findByProjectAndEmail(projectId, email);
      if (!existing) {
        await this.suppressionRepo.create({ projectId, email, reason: "BOUNCE" });
        await this.onContactBlocked?.({ projectId, email, reason: "BOUNCE" }).catch((error) =>
          this.logger.error("Contact blocked listener failed", {
            projectId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  }

  /**
   * A test run's email in a workspace with no provider (IHO-25): through the
   * host's sandbox, which picks the sender and counts it. An allowance used
   * up is final (no retry, the send log says why); a refusal is final when
   * the provider says so. Recorded as a test, so it is not the workspace's
   * first real send.
   */
  private async sendThroughSandbox(data: EmailJobData): Promise<void> {
    if (!this.sandbox) throw new UnrecoverableError("No sandbox to send a test without an email provider");
    const project = await this.sandbox.projects.findById(data.projectId);
    if (!project) throw new UnrecoverableError(`Workspace ${data.projectId} not found`);

    const html = await this.buildMessageHtml(data);
    let result;
    try {
      result = await this.sandbox.sandbox.send(project, {
        to: data.email,
        subject: data.subject,
        html,
        text: htmlToPlainText(html),
        replyTo: data.replyTo,
        headers: buildUnsubscribeHeaders(data.unsubscribeOneClickUrl),
        stream: data.stream,
        tags: {
          project_id: String(data.projectId),
          campaign_id: String(data.campaignId),
          contact_id: data.contactId ? String(data.contactId) : "0",
        },
      });
    } catch (error) {
      if (error instanceof SandboxLimitError) throw new UnrecoverableError(error.message);
      throw error;
    }
    if (!result.success) {
      const reason = result.error || "Failed to send email";
      throw result.permanent ? new UnrecoverableError(reason) : new Error(reason);
    }

    await this.hooks.recordUsage({
      type: "email.sent",
      projectId: data.projectId,
      campaignId: data.campaignId !== 0 ? data.campaignId : null,
      provider: "sandbox",
      test: true,
    });
    if (data.logId && this.logRepo) {
      await this.logRepo.update(data.logId, { providerMessageId: result.messageId, status: "SUCCESS" });
    }
    if (data.campaignId !== 0) {
      await this.campaignRepo.logEvent({
        campaignId: data.campaignId,
        contactId: data.contactId && data.contactId !== 0 ? data.contactId : null,
        email: data.email,
        type: "SENT",
        metadata: { provider: "sandbox", messageId: result.messageId },
      });
    }
  }

  /** The reason a plan forbids this project's send, or null. */
  private async quotaRefusal(projectId: number): Promise<string | null> {
    try {
      await this.hooks.requireQuota({ type: "email.send", projectId });
      return null;
    } catch (error) {
      if (error instanceof QuotaExceededError) return error.message;
      throw error;
    }
  }
}

export function createEmailWorker(
  processor: EmailWorkerProcessor,
  { connection, prefix }: QueueConnection,
) {
  return new Worker(
    EMAIL_QUEUE_NAME,
    async (job: Job<EmailJobData>, token?: string) => {
      await processor.processEmailJob(job, token);
    },
    // Cast: BullMQ bundles its own ioredis types, which differ from ours.
    { connection: connection as any, prefix },
  );
}

export class AutomationWorkerProcessor {
  constructor(
    private readonly automationService: AutomationService,
    private readonly settings: Pick<MailSettings, "appUrl">,
  ) {}

  /**
   * One step of a run. A retryable step error comes back out, so BullMQ
   * retries the job with backoff. When the last attempt fails on an error the
   * step could not handle itself (the database unreachable), the run is
   * ended FAILED rather than left RUNNING until the sweeper finds it.
   */
  async processAutomationJob(job: Job<AutomationJobData>, token?: string) {
    const { executionId, nodeId, generation } = job.data;
    const attempt = { attemptsMade: job.attemptsMade, attempts: job.opts.attempts ?? 1 };
    try {
      await this.automationService.processStep(executionId, nodeId, this.settings.appUrl, attempt, generation ?? 0);
    } catch (error) {
      // The step waits at its place (the sending limit, IHO-106): the same
      // job runs again at `until`, no attempt spent. The sweeper leaves a
      // delayed job alone. Without a token (a direct call) it is retried as usual.
      if (error instanceof StepDeferredError && token) {
        await job.moveToDelayed(error.until.getTime(), token);
        throw new DelayedError();
      }
      if (attempt.attemptsMade + 1 >= attempt.attempts && !(error instanceof RetryableStepError)) {
        await this.automationService
          .failExhaustedRun(executionId, nodeId, error instanceof Error ? error.message : String(error))
          .catch(() => {});
      }
      throw error;
    }
  }
}

export function createAutomationWorker(
  processor: AutomationWorkerProcessor,
  { connection, prefix }: QueueConnection,
) {
  return new Worker(
    AUTOMATION_QUEUE_NAME,
    async (job: Job<AutomationJobData>, token?: string) => {
      await processor.processAutomationJob(job, token);
    },
    { connection: connection as any, prefix },
  );
}

/** Imports of connected services' customers; two at a time, each a stream of API pages. */
export function createIntegrationWorker(
  integrations: Pick<IntegrationService, "runImport">,
  { connection, prefix }: QueueConnection,
) {
  return new Worker(
    INTEGRATION_QUEUE_NAME,
    async (job: Job<IntegrationJobData>) => {
      await integrations.runImport(job.data);
    },
    { connection: connection as any, prefix, concurrency: 2 },
  );
}

/** Keeps segments up to date. A build takes one of the places, contacts go on in the others. */
export function createSegmentWorker(
  segments: Pick<SegmentService, "run">,
  stoppedEvents: Pick<StoppedEventService, "run">,
  { connection, prefix }: QueueConnection,
) {
  return new Worker(
    SEGMENT_QUEUE_NAME,
    async (job: Job<SegmentJobData>) => {
      await segments.run(job.data);
      // The other thing that only time brings.
      if (job.data.type === "check") await stoppedEvents.run();
    },
    { connection: connection as any, prefix, concurrency: 5 },
  );
}
