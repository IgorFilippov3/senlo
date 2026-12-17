// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import { AccessGuard, listInScope, type AccessAction } from "../access";
import { ServiceHooks } from "../hooks";
import type { EmailProvider, ProviderChannel, ProviderType, PublicEmailProvider } from "../domain";
import { ForbiddenError, FormValidationError, NotFoundError, ValidationError } from "../errors";
import { parseInput } from "../validation";
import { CLOUDFLARE_ACCOUNT_ID } from "./mail/cloudflareMailer";
import type { IEmailProviderRepository, IProjectRepository, KeyCheck } from "../ports";
import { normalizePhone } from "../phone";
// Still exported from here: it lived in this file before channels.
export { EMAIL_PROVIDER_TYPES } from "../provider-channels";
import { channelOfProvider, PROVIDER_TYPES, providerChannelOf, workspaceProviderField, workspaceProviderId } from "../provider-channels";

/**
 * Everything a provider form can send. Which fields matter depends on
 * `type`; `buildProviderConfig` enforces that per type.
 */
export const EmailProviderInputSchema = z.object({
  name: z.string().min(1).max(255).trim(),
  type: z.enum(PROVIDER_TYPES),
  apiKey: z.string().trim().optional(),
  /** Twilio Account SID; not a secret. */
  accountSid: z.string().trim().optional(),
  /** Twilio Auth Token. */
  authToken: z.string().trim().optional(),
  /** Twilio sender: a number, a Messaging Service SID or an alphanumeric sender id. Not a secret. */
  from: z.string().trim().optional(),
  /** Mailjet's Secret Key, the second half of its API key pair. */
  apiSecret: z.string().trim().optional(),
  webhookSecret: z.string().trim().optional(),
  /** Cloudflare account id; not a secret. */
  accountId: z.string().trim().optional(),
  domain: z.string().trim().optional(),
  region: z.string().trim().optional(),
  accessKeyId: z.string().trim().optional(),
  secretAccessKey: z.string().trim().optional(),
  /** SES configuration set; not a secret. Empty on edit clears it. */
  configurationSet: z.string().trim().optional(),
  serverToken: z.string().trim().optional(),
  host: z.string().trim().optional(),
  // An empty field (a form for another type, or a cleared input) is "not set".
  port: z.preprocess(
    (v) => (v === "" || v === null ? undefined : v),
    z.coerce.number().int().min(1).max(65535).optional(),
  ),
  encryption: z.enum(["ssl", "starttls", "none"]).optional(),
  username: z.string().trim().optional(),
  // Not trimmed: leading or trailing whitespace can be part of a password.
  password: z.string().optional(),
});

export const EmailProviderUpdateSchema = EmailProviderInputSchema.partial().extend({
  /** A checkbox: the stored webhook secret is never sent to the form, so clearing it is explicit. */
  clearWebhookSecret: z.preprocess(
    (v) => v === true || v === "on" || v === "true",
    z.boolean(),
  ).optional(),
});

/**
 * The workspaces a provider form ticked under "Use in workspaces". Absent:
 * no workspace is touched (API callers, older forms). On edit the list is
 * the whole set: a workspace that used the provider and is not in it stops
 * using it.
 */
export const ProviderWorkspacesSchema = z.object({
  workspaceIds: z.array(z.coerce.number().int().positive()).optional(),
});

/** Deleting a provider: what the workspaces that use it switch to; null or absent leaves them without one. */
export const DeleteProviderSchema = z.object({
  replacementId: z.coerce.number().int().positive().nullish(),
});

export type EmailProviderInput = z.infer<typeof EmailProviderInputSchema>;
export type EmailProviderUpdate = z.infer<typeof EmailProviderUpdateSchema>;

export type EmailProviderField = keyof EmailProviderUpdate | "general";

/** Config keys that hold credentials: stored, used to send, never sent to a browser. */
export const EMAIL_PROVIDER_SECRET_KEYS = [
  "apiKey",
  "apiSecret",
  "webhook_secret",
  "secretAccessKey",
  "serverToken",
  "password",
  "authToken",
] as const;

/** The provider without its credentials, for anything a browser receives. */
export function toPublicEmailProvider(provider: EmailProvider): PublicEmailProvider {
  const config: Record<string, string | number> = {};
  const secretsSet: string[] = [];
  for (const [key, value] of Object.entries(provider.config ?? {})) {
    if ((EMAIL_PROVIDER_SECRET_KEYS as readonly string[]).includes(key)) {
      if (value) secretsSet.push(key);
    } else if (typeof value === "string" || typeof value === "number") {
      config[key] = value;
    }
  }
  return { ...provider, config, secretsSet };
}
export type EmailProviderFieldErrors = Partial<Record<EmailProviderField, string[]>>;

export type ProviderConfig = Record<string, string | number>;

type ConfigOutcome =
  | { config: ProviderConfig }
  | { fieldErrors: EmailProviderFieldErrors };

function missing(fields: Partial<Record<EmailProviderField, string>>): ConfigOutcome {
  const fieldErrors: EmailProviderFieldErrors = {};
  for (const [field, message] of Object.entries(fields)) {
    if (message) fieldErrors[field as EmailProviderField] = [message];
  }
  return { fieldErrors };
}

/**
 * Mailjet's API hosts: the default one, and the one for accounts on its US
 * infrastructure. An unknown value is refused rather than mapped to the
 * default, which would only fail later, at send time, as an auth error.
 */
const MAILJET_REGIONS: readonly string[] = ["GLOBAL", "US"];

/**
 * Mailjet's webhook secret goes into the callback URL as the basic auth
 * password, so it has to be safe there unencoded: `@ : / ? #` would break
 * the URL, and how Mailjet handles percent-encoding is not documented.
 */
const URL_SAFE_SECRET = /^[A-Za-z0-9_-]+$/;
/**
 * Teneo's signing secret is `whsec_` and the base64 of 32 bytes. A pasted
 * secret that is cut short or has a stray character would refuse every
 * event later with nothing to show for it, so the form refuses it now.
 */
const TENEO_SECRET = /^(whsec_)?[A-Za-z0-9+/]{32,}={0,2}$/;
const TENEO_SECRET_ERROR = "Paste the whole secret Teneo shows for the webhook endpoint: it starts with whsec_";

const MAILJET_SECRET_ERROR = "Use letters, digits, - and _ only: the secret goes into the webhook URL";

/** An AWS region code, e.g. `eu-west-1`, `us-gov-west-1`. */
const AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d+$/;
/** SES configuration set names: letters, digits, `_` and `-`, at most 64 characters. */
const SES_CONFIGURATION_SET = /^[A-Za-z0-9_-]{1,64}$/;
/**
 * A standard SNS topic ARN. SES's "secret" is the topic its configuration
 * set publishes events to; the webhook accepts messages from that topic only.
 */
export const SNS_TOPIC_ARN = /^arn:aws(-cn|-us-gov)?:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/;

/** Format problems in the SES fields that were given. */
function sesFieldErrors(input: EmailProviderUpdate): Partial<Record<EmailProviderField, string>> {
  const errors: Partial<Record<EmailProviderField, string>> = {};
  if (input.region && !AWS_REGION.test(input.region)) {
    errors.region = "Use the AWS region code, e.g. eu-west-1";
  }
  if (input.configurationSet && !SES_CONFIGURATION_SET.test(input.configurationSet)) {
    errors.configurationSet = "Configuration set names use letters, digits, - and _ only (up to 64)";
  }
  if (input.webhookSecret && !input.clearWebhookSecret && !SNS_TOPIC_ARN.test(input.webhookSecret)) {
    errors.webhookSecret = "Enter the SNS topic ARN: arn:aws:sns:<region>:<account id>:<topic name>";
  }
  return errors;
}

const CLOUDFLARE_ACCOUNT_ID_ERROR =
  "Account ID is 32 hex characters (Cloudflare dashboard → Account home → Account ID)";

/** A Twilio Account SID: `AC` and 32 hex characters. */
export const TWILIO_ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;
/** A Twilio Messaging Service SID: `MG` and 32 hex characters. */
export const TWILIO_MESSAGING_SERVICE_SID = /^MG[0-9a-fA-F]{32}$/;
/**
 * A Twilio alphanumeric sender id: up to 11 characters of ASCII letters,
 * digits, space, `+ - _ &`, with at least one letter (Twilio's AlphaSender
 * resource; checked 2026-12-08).
 */
const TWILIO_ALPHA_SENDER = /^(?=.*[A-Za-z])[A-Za-z0-9 +\-_&]{1,11}$/;

const TWILIO_ACCOUNT_SID_ERROR = "Account SID starts with AC and has 34 characters (Twilio Console → Account Info)";
const TWILIO_FROM_ERROR =
  "Enter a phone number with + and the country code (+14155552671), a Messaging Service SID (MG...) or a sender name of up to 11 letters and digits";

/** What Twilio's `From` takes, each in the form Twilio expects. */
export type TwilioFrom =
  | { kind: "number"; value: string }
  | { kind: "messaging_service"; value: string }
  | { kind: "alphanumeric"; value: string };

/**
 * A Twilio sender as typed in the form: a phone number (stored in E.164),
 * a Messaging Service SID, or an alphanumeric sender id; null when it is
 * none of them. One field for all three, as Twilio's own `From` is.
 */
export function parseTwilioSender(input: string): TwilioFrom | null {
  const value = input.trim();
  if (TWILIO_MESSAGING_SERVICE_SID.test(value)) return { kind: "messaging_service", value };
  const phone = normalizePhone(value);
  if (phone) return { kind: "number", value: phone };
  // Something that starts like a number or a SID but is not one is a typo, not a sender name.
  if (/^\+?[\d\s().-]+$/.test(value) || /^MG[0-9a-f]{20,}/i.test(value)) return null;
  return TWILIO_ALPHA_SENDER.test(value) ? { kind: "alphanumeric", value } : null;
}

/** The stored config for a new provider, or which fields the type needs. */
export function buildProviderConfig(input: EmailProviderInput): ConfigOutcome {
  switch (input.type) {
    case "RESEND":
      if (!input.apiKey) return missing({ apiKey: "Resend API key is required" });
      return { config: { apiKey: input.apiKey, webhook_secret: input.webhookSecret || "" } };

    case "MAILGUN":
      if (!input.apiKey || !input.domain) {
        return missing({
          apiKey: input.apiKey ? undefined : "Mailgun API key is required",
          domain: input.domain ? undefined : "Mailgun domain is required",
        });
      }
      return {
        config: { apiKey: input.apiKey, domain: input.domain, region: input.region || "US" },
      };

    case "SES":
      if (!input.accessKeyId || !input.secretAccessKey || !input.region) {
        return missing({
          accessKeyId: input.accessKeyId ? undefined : "Access Key ID is required",
          secretAccessKey: input.secretAccessKey ? undefined : "Secret Access Key is required",
          region: input.region ? undefined : "Region is required",
        });
      }
      {
        const invalid = sesFieldErrors(input);
        if (Object.keys(invalid).length) return missing(invalid);
      }
      return {
        config: {
          accessKeyId: input.accessKeyId,
          secretAccessKey: input.secretAccessKey,
          region: input.region,
          configurationSet: input.configurationSet || "",
          webhook_secret: input.webhookSecret || "",
        },
      };

    case "POSTMARK":
      if (!input.serverToken) {
        return missing({ serverToken: "Postmark server token is required" });
      }
      return {
        config: { serverToken: input.serverToken, webhook_secret: input.webhookSecret || "" },
      };

    case "SENDGRID":
      if (!input.apiKey) return missing({ apiKey: "SendGrid API key is required" });
      return {
        config: {
          apiKey: input.apiKey,
          region: input.region === "EU" ? "EU" : "US",
          webhook_secret: input.webhookSecret || "",
        },
      };

    case "MAILJET": {
      if (!input.apiKey || !input.apiSecret) {
        return missing({
          apiKey: input.apiKey ? undefined : "Mailjet API key is required",
          apiSecret: input.apiSecret ? undefined : "Mailjet secret key is required",
        });
      }
      const region = input.region || "GLOBAL";
      if (!MAILJET_REGIONS.includes(region)) {
        return missing({ region: "Region must be GLOBAL or US" });
      }
      if (input.webhookSecret && !URL_SAFE_SECRET.test(input.webhookSecret)) {
        return missing({ webhookSecret: MAILJET_SECRET_ERROR });
      }
      return {
        config: {
          apiKey: input.apiKey,
          apiSecret: input.apiSecret,
          region,
          webhook_secret: input.webhookSecret || "",
        },
      };
    }

    case "CLOUDFLARE":
      if (!input.accountId || !input.apiKey) {
        return missing({
          accountId: input.accountId ? undefined : "Cloudflare account ID is required",
          apiKey: input.apiKey ? undefined : "Cloudflare API token is required",
        });
      }
      if (!CLOUDFLARE_ACCOUNT_ID.test(input.accountId)) {
        return missing({ accountId: CLOUDFLARE_ACCOUNT_ID_ERROR });
      }
      // No webhook secret: Cloudflare has no delivery webhook.
      return { config: { accountId: input.accountId, apiKey: input.apiKey } };

    case "GROUNDMAIL":
      if (!input.apiKey) return missing({ apiKey: "Groundmail API key is required" });
      return { config: { apiKey: input.apiKey, webhook_secret: input.webhookSecret || "" } };

    case "MAILTRAP":
      if (!input.apiKey) return missing({ apiKey: "Mailtrap API token is required" });
      // No webhook secret yet: delivery webhooks are a separate step.
      return { config: { apiKey: input.apiKey } };

    case "TENEO":
      if (!input.username || !input.password) {
        return missing({
          username: input.username ? undefined : "Teneo username is required",
          password: input.password ? undefined : "Teneo password is required",
        });
      }
      if (input.webhookSecret && !TENEO_SECRET.test(input.webhookSecret)) {
        return missing({ webhookSecret: TENEO_SECRET_ERROR });
      }
      // Host, port and encryption are fixed in the mailer.
      return {
        config: { username: input.username, password: input.password, webhook_secret: input.webhookSecret || "" },
      };

    case "TWILIO": {
      if (!input.accountSid || !input.authToken || !input.from) {
        return missing({
          accountSid: input.accountSid ? undefined : "Twilio Account SID is required",
          authToken: input.authToken ? undefined : "Twilio Auth Token is required",
          from: input.from ? undefined : "A sender is required",
        });
      }
      if (!TWILIO_ACCOUNT_SID.test(input.accountSid)) {
        return missing({ accountSid: TWILIO_ACCOUNT_SID_ERROR });
      }
      const sender = parseTwilioSender(input.from);
      if (!sender) return missing({ from: TWILIO_FROM_ERROR });
      return { config: { accountSid: input.accountSid, authToken: input.authToken, from: sender.value } };
    }

    case "SMTP": {
      if (!input.host || !input.port) {
        return missing({
          host: input.host ? undefined : "SMTP host is required",
          port: input.port ? undefined : "SMTP port is required",
        });
      }
      // Username and password are both optional: an internal relay on a
      // private network commonly accepts mail from known hosts
      // unauthenticated. A username without a password is a mistake worth
      // catching, though.
      if (input.username && !input.password) {
        return missing({ password: "Password is required when a username is set" });
      }
      return {
        config: {
          host: input.host,
          port: input.port,
          encryption: input.encryption || "starttls",
          username: input.username || "",
          password: input.password || "",
        },
      };
    }
  }
}

function applyWebhookSecret(config: ProviderConfig, input: EmailProviderUpdate) {
  if (input.clearWebhookSecret) config.webhook_secret = "";
  else if (input.webhookSecret) config.webhook_secret = input.webhookSecret;
}

/**
 * Applies an edit to a stored config. Only the fields the (new or current)
 * type uses are touched; an empty secret means "keep the stored one", so
 * editing the host does not silently wipe a credential. The form never sees
 * stored secrets, so removing the webhook secret takes `clearWebhookSecret`.
 */
export function mergeProviderConfig(
  provider: EmailProvider,
  input: EmailProviderUpdate,
): ProviderConfig {
  const config: ProviderConfig = { ...provider.config };
  const type = input.type ?? provider.type;

  switch (type) {
    case "RESEND":
      if (input.apiKey) config.apiKey = input.apiKey;
      applyWebhookSecret(config, input);
      break;
    case "MAILGUN":
      if (input.apiKey) config.apiKey = input.apiKey;
      if (input.domain) config.domain = input.domain;
      if (input.region) config.region = input.region;
      break;
    case "SES": {
      const invalid = sesFieldErrors(input);
      if (Object.keys(invalid).length) {
        throw new FormValidationError(
          Object.fromEntries(Object.entries(invalid).map(([field, message]) => [field, [message!]])),
        );
      }
      if (input.accessKeyId) config.accessKeyId = input.accessKeyId;
      if (input.secretAccessKey) config.secretAccessKey = input.secretAccessKey;
      if (input.region) config.region = input.region;
      // Not a secret, so the form shows it: an empty field clears it.
      if (input.configurationSet !== undefined) config.configurationSet = input.configurationSet;
      applyWebhookSecret(config, input);
      break;
    }
    case "POSTMARK":
      if (input.serverToken) config.serverToken = input.serverToken;
      applyWebhookSecret(config, input);
      break;
    case "SENDGRID":
      if (input.apiKey) config.apiKey = input.apiKey;
      if (input.region) config.region = input.region === "EU" ? "EU" : "US";
      applyWebhookSecret(config, input);
      break;
    case "MAILJET":
      if (input.apiKey) config.apiKey = input.apiKey;
      if (input.apiSecret) config.apiSecret = input.apiSecret;
      if (input.region) {
        if (!MAILJET_REGIONS.includes(input.region)) {
          throw new FormValidationError({ region: ["Region must be GLOBAL or US"] });
        }
        config.region = input.region;
      }
      if (input.webhookSecret && !input.clearWebhookSecret && !URL_SAFE_SECRET.test(input.webhookSecret)) {
        throw new FormValidationError({ webhookSecret: [MAILJET_SECRET_ERROR] });
      }
      applyWebhookSecret(config, input);
      break;
    case "CLOUDFLARE":
      if (input.accountId) {
        if (!CLOUDFLARE_ACCOUNT_ID.test(input.accountId)) {
          throw new FormValidationError({ accountId: [CLOUDFLARE_ACCOUNT_ID_ERROR] });
        }
        config.accountId = input.accountId;
      }
      if (input.apiKey) config.apiKey = input.apiKey;
      break;
    case "GROUNDMAIL":
      if (input.apiKey) config.apiKey = input.apiKey;
      applyWebhookSecret(config, input);
      break;
    case "MAILTRAP":
      if (input.apiKey) config.apiKey = input.apiKey;
      break;
    case "TENEO":
      if (input.username) config.username = input.username;
      if (input.password) config.password = input.password;
      if (input.webhookSecret && !input.clearWebhookSecret && !TENEO_SECRET.test(input.webhookSecret)) {
        throw new FormValidationError({ webhookSecret: [TENEO_SECRET_ERROR] });
      }
      // A secret stored for another type is not Teneo's: changing the type to Teneo drops it.
      if (provider.type !== "TENEO") config.webhook_secret = "";
      applyWebhookSecret(config, input);
      break;
    case "TWILIO":
      if (input.accountSid) {
        if (!TWILIO_ACCOUNT_SID.test(input.accountSid)) {
          throw new FormValidationError({ accountSid: [TWILIO_ACCOUNT_SID_ERROR] });
        }
        config.accountSid = input.accountSid;
      }
      if (input.authToken) config.authToken = input.authToken;
      if (input.from) {
        const sender = parseTwilioSender(input.from);
        if (!sender) throw new FormValidationError({ from: [TWILIO_FROM_ERROR] });
        config.from = sender.value;
      }
      break;
    case "SMTP":
      if (input.host) config.host = input.host;
      if (input.port) config.port = input.port;
      if (input.encryption) config.encryption = input.encryption;
      if (input.username !== undefined) config.username = input.username;
      if (input.password) config.password = input.password;
      break;
  }
  return config;
}

/**
 * A provider whose stored config cannot be decrypted has nothing to keep, so
 * an edit has to supply every field its type needs, as a new provider would.
 */
function replaceUnreadableConfig(provider: EmailProvider, input: EmailProviderUpdate): ProviderConfig {
  // Senlo sending holds no credentials, so its config is never sealed: nothing to re-enter.
  if (provider.type === "SENLO") return provider.config as ProviderConfig;
  const outcome = buildProviderConfig({
    ...input,
    name: input.name || provider.name,
    type: input.type ?? provider.type,
  });
  if ("fieldErrors" in outcome) throw new FormValidationError(outcome.fieldErrors);
  return outcome.config;
}

/** Asks the provider whether credentials work (`IMailer.verify`, or `ISmsSender.verify` for an SMS provider). */
export type CheckProviderKey = (provider: Pick<EmailProvider, "type" | "config">) => Promise<KeyCheck>;

/** A saved provider, with what the provider said about its credentials when they were checked. */
export type SavedEmailProvider = PublicEmailProvider & { keyCheck?: KeyCheck };

/**
 * A user's sending providers of every channel (email, SMS): create and edit
 * with per-type rules, a workspace's provider of each channel, and the
 * ownership check every other feature needs before it uses a provider.
 * Everything a UI receives is the public view; only `requireOwned` returns
 * credentials, for server-side use.
 */
export interface EmailProviderServiceOptions {
  /** See `EmailProviderService.customProviders`. Default: true, as self-hosted. */
  customProviders?: boolean;
}

/** Why a provider cannot be added or changed where the host sends all email. */
export const HOSTED_ONLY_MESSAGE =
  "Email goes through Senlo sending here: there are no providers to add. Add and verify your sending domain instead.";

export class EmailProviderService {
  constructor(
    private readonly providers: IEmailProviderRepository,
    private readonly access: Pick<
      AccessGuard,
      "requireOwned" | "requireCreate" | "scopeFor" | "requireProject"
    > = AccessGuard.forOwnedRecords(),
    private readonly hooks: ServiceHooks = ServiceHooks.none,
    /** Workspaces a provider is selected for; without it no workspace can be touched. */
    private readonly projects: Pick<
      IProjectRepository,
      "update" | "listForUser" | "listForOrganization"
    > | null = null,
    /**
     * Checks credentials before they are stored: refused ones are not saved.
     * Without it nothing is checked (tests, tools).
     */
    private readonly checkKey: CheckProviderKey | null = null,
    private readonly options: EmailProviderServiceOptions = {},
  ) {}

  /**
   * Whether users add their own providers. False where the host sends all
   * email itself (Senlo Cloud): only its `SENLO` provider exists, and the
   * screens offer a sending domain instead of a provider.
   */
  get customProviders(): boolean {
    return this.options.customProviders ?? true;
  }

  private requireCustomProviders(): void {
    if (!this.customProviders) {
      throw new ForbiddenError("Provider", HOSTED_ONLY_MESSAGE);
    }
  }

  /** The providers in the user's scope (their own, or their organization's). */
  async listForUser(userId: string): Promise<PublicEmailProvider[]> {
    return (await listInScope(await this.access.scopeFor(userId), this.providers)).map(toPublicEmailProvider);
  }

  /** The provider, if the user may access it; "not found" otherwise, so ids leak nothing. */
  async requireOwned(userId: string, id: number, action: AccessAction): Promise<EmailProvider> {
    return this.access.requireOwned(userId, await this.providers.findById(id), "Provider", action);
  }

  /** Raw form fields in; the schema and the per-type rules decide. */
  async create(userId: string, rawInput: unknown): Promise<SavedEmailProvider> {
    this.requireCustomProviders();
    const input = parseInput(EmailProviderInputSchema, rawInput);
    const outcome = buildProviderConfig(input);
    if ("fieldErrors" in outcome) {
      throw new FormValidationError(outcome.fieldErrors);
    }
    const scope = await this.access.requireCreate(userId, "Provider");
    // Checked before anything is stored: a workspace the user cannot change
    // must not leave a new provider behind with the request refused.
    const { workspaceIds } = parseInput(ProviderWorkspacesSchema, rawInput);
    await this.requireWorkspaces(userId, workspaceIds ?? []);
    const keyCheck = await this.checkCredentials(input.type, outcome.config);
    const created = await this.providers.create({
      name: input.name,
      channel: providerChannelOf(input.type),
      type: input.type,
      config: outcome.config,
      isActive: true,
      userId,
      organizationId: scope.organizationId,
    });
    await this.audit(userId, "created", created.id, { type: created.type });
    if (workspaceIds?.length) await this.useInWorkspaces(userId, created, workspaceIds);
    return { ...toPublicEmailProvider(created), keyCheck };
  }

  async update(userId: string, id: number, rawInput: unknown): Promise<SavedEmailProvider> {
    const provider = await this.requireOwned(userId, id, "write");
    // Without custom providers only the host's own one is changed (its name, its workspaces).
    if (provider.type !== "SENLO") this.requireCustomProviders();
    const input = parseInput(EmailProviderUpdateSchema, rawInput);
    const { workspaceIds } = parseInput(ProviderWorkspacesSchema, rawInput);
    await this.requireWorkspaces(userId, workspaceIds ?? []);
    // The host sets Senlo sending up; a user may rename it or pick its workspaces, not turn it into another provider.
    if (provider.type === "SENLO" && input.type) {
      throw new FormValidationError({ type: ["Senlo sending cannot become another provider. Add a new provider instead."] });
    }
    const type = input.type || provider.type;
    // Workspaces use it as their provider of that channel: an email provider cannot turn into an SMS one.
    const channel = channelOfProvider(provider);
    if (providerChannelOf(type) !== channel) {
      throw new FormValidationError({
        type: [
          channel === "sms"
            ? "An SMS provider cannot become an email provider. Add a new provider instead."
            : "An email provider cannot become an SMS provider. Add a new provider instead.",
        ],
      });
    }
    const config = provider.configUnreadable
      ? replaceUnreadableConfig(provider, input)
      : mergeProviderConfig(provider, input);
    // Only new credentials are checked: renaming a provider asks nobody.
    const changed = provider.configUnreadable || type !== provider.type || !sameConfig(config, provider.config);
    const keyCheck = changed ? await this.checkCredentials(type, config) : undefined;
    const updated = await this.providers.update(id, {
      name: input.name || provider.name,
      type,
      config,
    });
    if (!updated) throw new NotFoundError("Provider");
    await this.audit(userId, "updated", id);
    if (workspaceIds) {
      // Only what changed: a workspace already on it is not written again.
      const current = await this.workspacesUsing(userId, updated);
      await this.useInWorkspaces(userId, updated, workspaceIds.filter((w) => !current.includes(w)));
      await this.switchWorkspaces(userId, current.filter((w) => !workspaceIds.includes(w)), channel, null);
    }
    return { ...toPublicEmailProvider(updated), keyCheck };
  }

  /**
   * The workspaces that use it switch to `replacementId` first, if given (a
   * provider of the same channel); otherwise they are left without a
   * provider of that channel (the foreign key's `set null`).
   */
  async delete(userId: string, id: number, rawOptions: unknown = {}): Promise<void> {
    const provider = await this.requireOwned(userId, id, "write");
    // The host's provider is how every workspace sends; a leftover custom one may go.
    if (provider.type === "SENLO") this.requireCustomProviders();
    const { replacementId } = parseInput(DeleteProviderSchema, rawOptions);
    if (replacementId) {
      if (replacementId === id) throw new ValidationError("Choose another provider to replace it with");
      const replacement = await this.requireOwned(userId, replacementId, "read");
      const channel = channelOfProvider(provider);
      if (channelOfProvider(replacement) !== channel) {
        throw new ValidationError(
          channel === "sms"
            ? "Choose another SMS provider to replace it with"
            : "Choose another email provider to replace it with",
        );
      }
      await this.switchWorkspaces(userId, await this.workspacesUsing(userId, provider), channel, replacementId);
    }
    await this.providers.delete(id);
    await this.audit(userId, "deleted", id, replacementId ? { replacementId } : undefined);
  }

  /**
   * Selects the provider for each workspace, as its provider of that
   * channel only: an SMS provider leaves the email one alone. The user must
   * be able to change the workspace.
   */
  private async useInWorkspaces(
    userId: string,
    provider: Pick<EmailProvider, "id" | "channel" | "type">,
    workspaceIds: number[],
  ): Promise<void> {
    await this.switchWorkspaces(userId, [...new Set(workspaceIds)], channelOfProvider(provider), provider.id);
  }

  /** Ids of the workspaces in the user's scope that use the provider. */
  private async workspacesUsing(
    userId: string,
    provider: Pick<EmailProvider, "id" | "channel" | "type">,
  ): Promise<number[]> {
    const workspaces = await listInScope(await this.access.scopeFor(userId), this.requireProjects());
    const channel = channelOfProvider(provider);
    return workspaces.filter((w) => workspaceProviderId(w, channel) === provider.id).map((w) => w.id);
  }

  /**
   * Linking needs write on the workspace and only read on the provider, as
   * in workspace settings. One update per workspace, not one transaction: a
   * failure halfway leaves some switched, which the next save repeats.
   */
  private async switchWorkspaces(
    userId: string,
    workspaceIds: number[],
    channel: ProviderChannel,
    providerId: number | null,
  ): Promise<void> {
    const projects = this.requireProjects();
    await this.requireWorkspaces(userId, workspaceIds);
    const field = workspaceProviderField(channel);
    for (const workspaceId of workspaceIds) {
      await projects.update(workspaceId, { [field]: providerId });
      await this.hooks.audit({
        actor: { userId },
        action: "project.updated",
        target: { type: "project", id: workspaceId, projectId: workspaceId },
        details: { [field]: providerId },
      });
    }
  }

  private async requireWorkspaces(userId: string, workspaceIds: number[]): Promise<void> {
    for (const workspaceId of workspaceIds) {
      await this.access.requireProject(userId, workspaceId, "write");
    }
  }

  /**
   * Refused credentials are a form error, so nothing is stored. Anything
   * else is saved: `limited` works for sending, `unknown` goes back to the
   * form as a warning.
   */
  private async checkCredentials(type: ProviderType, config: ProviderConfig): Promise<KeyCheck | undefined> {
    if (!this.checkKey) return undefined;
    const check = await this.checkKey({ type, config });
    if (check.status === "invalid") {
      throw new FormValidationError({ general: [check.message] });
    }
    return check;
  }

  private requireProjects() {
    if (!this.projects) throw new Error("EmailProviderService was built without the projects repository");
    return this.projects;
  }

  private audit(userId: string, verb: string, id: number, details?: Record<string, unknown>) {
    return this.hooks.audit({
      actor: { userId },
      action: `email_provider.${verb}`,
      target: { type: "email_provider", id },
      details,
    });
  }
}

/** The same stored values, key by key (the order of keys does not matter). */
function sameConfig(a: Record<string, unknown>, b: Record<string, unknown> | null | undefined): boolean {
  const other = b ?? {};
  const keys = new Set([...Object.keys(a), ...Object.keys(other)]);
  for (const key of keys) {
    if ((a[key] ?? "") !== (other[key] ?? "")) return false;
  }
  return true;
}
