// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Queue } from "bullmq";
import { AccessGuard, ownerAccessPolicy, type AccessPolicy } from "./access";
import type { MailSettings } from "./config";
import { ServiceHooks, type AuditLog, type QuotaPolicy, type RetentionPolicy, type UsageMeter } from "./hooks";
import type { BearerTokenVerifier } from "./api-principal";
import { allowAllOutbound, type OutboundPolicy } from "./outbound";
import { fixedBaseUrl, type ResolveBaseUrl } from "./base-url";
import { consoleLogger, type Logger } from "./logger";
import type {
  ContactRepository,
  IContactDirectoryRepository,
  IContactEventRepository,
  ISegmentRepository,
  IEventDefinitionRepository,
  ISiteTrackingRepository,
  IPageViewRepository,
  IIntegrationRepository,
  IDashboardRepository,
  IApiKeyRepository,
  ICampaignRepository,
  IEmailProviderRepository,
  IEmailTemplateRepository,
  ITemplateVersionRepository,
  IApiIdempotencyRepository,
  IProjectRepository,
  IRevenueRepository,
  ISavedRowRepository,
  IUserRepository,
  ISuppressionRepository,
  ITriggeredSendLogRepository,
  IWorkflowExecutionRepository,
  IWorkflowRepository,
  ILogRetentionRepository,
  IMessageLogRepository,
  IPhoneSuppressionRepository,
  TestSandbox,
  HostedSending,
  SenderPolicy,
} from "./ports";
import type { AutomationJobData, EmailJobData, IntegrationJobData, SegmentJobData } from "./queue/types";
import { AudienceService } from "./services/audienceService";
import { ContactService } from "./services/contactService";
import { SegmentService } from "./services/segmentService";
import { SiteTrackingService } from "./services/siteTrackingService";
import { SiteCollectService } from "./services/siteCollectService";
import { StoppedEventService } from "./services/stoppedEventService";
import { AuthService } from "./services/authService";
import { ApiIdempotency } from "./api-idempotency";
import { AutomationRunsService } from "./services/automationRunsService";
import { AutomationService } from "./services/automationService";
import { CampaignService } from "./services/campaignService";
import { DashboardService } from "./services/dashboardService";
import { EmailProviderService, type CheckProviderKey } from "./services/emailProviderService";
import { MailerFactory } from "./services/mail";
import { TemplateService } from "./services/emailTemplateService";
import { TemplateImportService } from "./services/templateImportService";
import { EventIngestionService } from "./services/eventIngestionService";
import { EventRegistryService } from "./services/eventRegistryService";
import { ProjectService } from "./services/projectService";
import { RevenueService } from "./services/revenueService";
import { SavedRowService } from "./services/savedRowService";
import { SettingsService } from "./services/settingsService";
import { UploadService, type StoragePort } from "./services/storage";
import { TrackingService } from "./services/trackingService";
import { TriggerService } from "./services/triggerService";
import { UnsubscribeService } from "./services/unsubscribeService";
import { UserService, type UserServiceOptions } from "./services/userService";
import { WebhookService } from "./services/webhook";
import { IntegrationService, IntegrationWebhookService } from "./services/integrations";
import { WorkflowService } from "./services/workflowService";
import { LifecyclePlanService } from "./services/lifecyclePlanService";
import { providerChannelOf } from "./provider-channels";
import { SmsSenderFactory, SmsStatusService, twilioStatusCallbackUrl } from "./services/sms";

/**
 * The repositories the services are built from, as interfaces. `@senlo/db`
 * provides them (`createRepositories(db)`); core cannot, because db depends
 * on core and not the other way round.
 */
export interface Repositories {
  apiKeys: IApiKeyRepository;
  campaigns: ICampaignRepository;
  contacts: ContactRepository;
  contactDirectory: IContactDirectoryRepository;
  contactEvents: IContactEventRepository;
  segments: ISegmentRepository;
  eventDefinitions: IEventDefinitionRepository;
  /** Website tracking settings (IHO-85). */
  siteTracking: ISiteTrackingRepository;
  /** Page views the tracking script reported (IHO-85). */
  pageViews: IPageViewRepository;
  integrations: IIntegrationRepository;
  revenue: IRevenueRepository;
  dashboard: IDashboardRepository;
  executions: IWorkflowExecutionRepository;
  projects: IProjectRepository;
  providers: IEmailProviderRepository;
  savedRows: ISavedRowRepository;
  sendLogs: ITriggeredSendLogRepository;
  suppressions: ISuppressionRepository;
  templates: IEmailTemplateRepository;
  templateVersions: ITemplateVersionRepository;
  idempotencyKeys: IApiIdempotencyRepository;
  users: IUserRepository;
  workflows: IWorkflowRepository;
  /**
   * What the retention job deletes with. Optional so a host that builds its
   * repositories by hand keeps working; without it the worker schedules no
   * retention job. `createRepositories` from `@senlo/db` provides it.
   */
  logRetention?: ILogRetentionRepository;
  /**
   * The send log of channels that are not email (SMS). Optional for the same
   * reason; without it nothing can be sent on those channels and a run's
   * timeline lists no messages. `createRepositories` provides it.
   */
  messageLogs?: IMessageLogRepository;
  /** Numbers not to text (opted out, invalid). Optional likewise; without it no number is ever blocked. */
  phoneSuppressions?: IPhoneSuppressionRepository;
}

export interface ServiceQueues {
  email: Queue<EmailJobData>;
  automation: Queue<AutomationJobData>;
  /** Imports of connected services' customers. Optional for a host that builds its queues by hand; without it nothing can be imported. */
  integration?: Queue<IntegrationJobData>;
  /** Keeping segments up to date. Optional likewise; without it no segment can be made. */
  segment?: Queue<SegmentJobData>;
}

export interface Services {
  audience: AudienceService;
  auth: AuthService;
  automation: AutomationService;
  /** The run timeline, cancelling runs, test runs. */
  automationRuns: AutomationRunsService;
  campaign: CampaignService;
  /** Contacts as the app shows them: the list, a contact, its timeline. */
  contact: ContactService;
  /** Groups of contacts by rules, and who is in them. */
  segment: SegmentService;
  /** Starts automations for contacts who stopped doing something. */
  stoppedEvents: StoppedEventService;
  /** The website tracking key and allowed domains (IHO-85). */
  siteTracking: SiteTrackingService;
  /** What the tracking script sends, and the link token in emails (IHO-85). */
  siteCollect: SiteCollectService;
  dashboard: DashboardService;
  emailProvider: EmailProviderService;
  events: EventIngestionService;
  /** The project's events as the Events page lists and describes them. */
  eventRegistry: EventRegistryService;
  project: ProjectService;
  savedRow: SavedRowService;
  settings: SettingsService;
  template: TemplateService;
  /** Templates brought in from other services (Mandrill) as HTML templates. */
  templateImport: TemplateImportService;
  tracking: TrackingService;
  trigger: TriggerService;
  upload: UploadService;
  unsubscribe: UnsubscribeService;
  user: UserService;
  webhook: WebhookService;
  /** The services a workspace connected (Stripe, Paddle): connecting, their state, their latest webhooks. */
  integrations: IntegrationService;
  /** Webhooks of connected services (Stripe, Paddle), turned into events. */
  integrationWebhooks: IntegrationWebhookService;
  /** Status reports of SMS providers (Twilio's status callbacks). */
  smsStatus: SmsStatusService;
  workflow: WorkflowService;
  /** The ready-made automations for Stripe and Paddle: which the workspace has, adding them. */
  lifecyclePlan: LifecyclePlanService;
  /** `Idempotency-Key` handling for API v1. */
  idempotency: ApiIdempotency;
}

const noStorage: StoragePort = {
  async put() {
    throw new Error("No storage configured: pass `storage` to createServices");
  },
};

/**
 * Every service, wired once. The graph - trigger, then automation, then
 * audience - used to be assembled by hand in each file that needed it; an
 * app now calls this and a second app gets exactly the same wiring.
 */
export function createServices({
  repositories: r,
  queues,
  settings,
  storage,
  logger = consoleLogger,
  onUserCreated,
  access = ownerAccessPolicy,
  usage,
  quota,
  audit,
  retention,
  resolveBaseUrl = fixedBaseUrl(settings.appUrl),
  outbound = allowAllOutbound,
  tokenVerifiers = [],
  sandbox,
  hostedSending,
  customProviders = true,
  senders,
}: {
  repositories: Repositories;
  queues: ServiceQueues;
  settings: MailSettings;
  /** Where uploads go; `LocalDiskStorage` for self-hosted. A process that never takes uploads (the worker) can leave it out. */
  storage?: StoragePort;
  logger?: Logger;
  /** See `UserServiceOptions.onUserCreated`. */
  onUserCreated?: UserServiceOptions["onUserCreated"];
  /**
   * Who may access which project and provider. Defaults to `ownerAccessPolicy`
   * (a record belongs to the user in its `userId`); managed passes a
   * membership-based policy.
   */
  access?: AccessPolicy;
  /** Counts sends, new contacts and new projects (and feeds billing). Default: records nothing. */
  usage?: UsageMeter;
  /** Plan limits on sends, contacts and projects. Default: allows everything. */
  quota?: QuotaPolicy;
  /** Receives every change to projects, providers, API keys, workflows and templates. Default: drops it. */
  audit?: AuditLog;
  /** How long each project's delivery log and raw events are kept (shown in its settings). Default: forever. */
  retention?: RetentionPolicy;
  /** Where a project's links point (tracking, unsubscribe, editor). Default: `settings.appUrl` for every project. */
  resolveBaseUrl?: ResolveBaseUrl;
  /** Where user-entered addresses (API condition URL, SMTP host) may go. Default: anywhere, as self-hosted. */
  outbound?: OutboundPolicy;
  /** Bearer tokens API v1 accepts besides API keys (the managed host's OAuth tokens). Default: keys only. */
  tokenVerifiers?: readonly BearerTokenVerifier[];
  /** Test emails for a workspace with no provider (managed). Default: none, such a test is refused. */
  sandbox?: TestSandbox;
  /** Mailers of `SENLO` providers, the host's own sending (managed). Default: none, such a provider cannot send. */
  hostedSending?: HostedSending;
  /**
   * Whether users add their own providers. False where the host sends all
   * email through `hostedSending` (Senlo Cloud): providers cannot be added,
   * and a new workspace uses the host's `SENLO` provider. Default: true.
   */
  customProviders?: boolean;
  /**
   * Domains a workspace may send from (managed: verified Senlo sending
   * domains): an email without a sender goes out from the first one, and
   * triggers warn about any other sender. Give it to the worker too, which
   * sends automations' emails. Default: none, any sender.
   */
  senders?: SenderPolicy;
}): Services {
  const guard = new AccessGuard(r.projects, access, r.users);
  const hooks = new ServiceHooks({ usage, quota, audit, retention }, logger);

  // Segments tell automations who came in, automations ask segments who is in.
  const segment = new SegmentService(r, queues.segment, guard, hooks, logger, (event) => automation.handleEvent(event));
  const trigger = new TriggerService(
    r.campaigns,
    r.templates,
    r.providers,
    r.projects,
    r.sendLogs,
    queues.email,
    settings,
    hooks,
    resolveBaseUrl,
    sandbox,
    customProviders,
    senders,
  );
  const revenue = new RevenueService(r.revenue, r.integrations);
  const automation: AutomationService = new AutomationService(
    r.workflows,
    r.executions,
    r.contacts,
    r.contactEvents,
    queues.automation,
    trigger,
    logger,
    hooks,
    outbound,
    r.sendLogs,
    r.suppressions,
    { projects: r.projects, sendCounts: r.sendLogs, messageCounts: r.messageLogs, sendCapacity: hostedSending?.capacity },
    r.messageLogs
      ? {
          projects: r.projects,
          providers: r.providers,
          messageLogs: r.messageLogs,
          suppressions: r.phoneSuppressions,
          senderFor: (provider) => SmsSenderFactory.create(provider),
          statusCallbackFor: (provider, appUrl, messageLogId) =>
            provider.type === "TWILIO" ? twilioStatusCallbackUrl(appUrl, messageLogId) : undefined,
        }
      : null,
    r.eventDefinitions,
    segment.contactChanged,
    (segmentId, contactId) => segment.includes(segmentId, contactId),
    revenue,
  );

  const audience = new AudienceService(r.suppressions, r.contacts, r.workflows, automation, r.projects, guard, hooks);
  const campaign = new CampaignService(r, guard, hooks, senders ?? null);
  const workflow = new WorkflowService(r, guard, hooks, senders ?? null);
  const eventRegistry = new EventRegistryService(r, workflow, guard, hooks);

  return {
    trigger,
    automation,
    automationRuns: new AutomationRunsService(r, automation, guard, hooks, sandbox, revenue),
    audience,
    events: new EventIngestionService(r.contacts, r.contactEvents, audience, automation, r.phoneSuppressions, revenue),
    eventRegistry,
    auth: new AuthService(r.apiKeys, r.projects, tokenVerifiers),
    campaign,
    contact: new ContactService(r, guard),
    segment,
    stoppedEvents: new StoppedEventService(r, automation, logger),
    siteTracking: new SiteTrackingService(r, settings, guard, { resolveBaseUrl }),
    siteCollect: new SiteCollectService(r, settings, segment.contactChanged),
    dashboard: new DashboardService(r.dashboard, r.projects, guard, revenue),
    emailProvider: new EmailProviderService(r.providers, guard, hooks, r.projects, checkProviderKey(outbound), {
      customProviders,
    }),
    project: new ProjectService(r, guard, hooks, { customProviders }),
    settings: new SettingsService(r.apiKeys, r.projects, guard, hooks),
    savedRow: new SavedRowService(r.savedRows, r.projects, guard),
    // Triggers through the campaign service: the checks of a trigger made by hand.
    templateImport: new TemplateImportService(r, guard, hooks, campaign),
    template: new TemplateService(
      r,
      (provider) => MailerFactory.create(provider, outbound, hostedSending),
      settings,
      guard,
      hooks,
      resolveBaseUrl,
      sandbox,
      senders,
    ),
    tracking: new TrackingService(r, settings),
    unsubscribe: new UnsubscribeService(r, settings, automation.onContactBlocked, logger),
    upload: new UploadService(storage ?? noStorage),
    user: new UserService(r.users, undefined, { onUserCreated, logger }),
    webhook: new WebhookService(r, logger, undefined, automation.onContactBlocked),
    integrations: new IntegrationService(r, { registry: eventRegistry, audience, queue: queues.integration, segments: segment }, settings.appUrl, guard, hooks, logger),
    integrationWebhooks: new IntegrationWebhookService(r, audience, automation, eventRegistry, logger, undefined, segment.contactChanged, revenue),
    smsStatus: new SmsStatusService(
      { messageLogs: r.messageLogs ?? null, providers: r.providers, suppressions: r.phoneSuppressions },
      settings.appUrl,
      logger,
    ),
    workflow,
    lifecyclePlan: new LifecyclePlanService(r, campaign, guard, hooks),
    idempotency: new ApiIdempotency(r.idempotencyKeys),
  };
}

/** Asks the provider itself, through the same adapter (and outbound policy) that sends. */
function checkProviderKey(outbound: OutboundPolicy): CheckProviderKey {
  return async ({ type, config }) => {
    const provider = {
      id: 0,
      name: "",
      channel: providerChannelOf(type),
      type,
      config,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const checker = provider.channel === "sms" ? SmsSenderFactory.create(provider) : MailerFactory.create(provider, outbound);
    return checker.verify ? checker.verify() : { status: "valid" };
  };
}
