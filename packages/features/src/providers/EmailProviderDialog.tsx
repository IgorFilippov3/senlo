"use client";

import React, { useState } from "react";
import { Check, Copy } from "lucide-react";
import {
  Button,
  Dialog,
  FormField,
  Input,
  ProviderIcon,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@senlo/ui";
import { providerChannelOf, workspaceProviderId } from "@senlo/core";
import type { ProviderChannel, ProviderType, PublicEmailProvider } from "@senlo/core";
import { FormErrorBanner } from "../shared";
import { readForm } from "../shared/readForm";
import { PROVIDER_CHANNEL_LABELS, PROVIDER_OPTIONS, emailProviderOption } from "./catalog";
import { ProviderPicker } from "./ProviderPicker";

/**
 * What the form submits: the fields of the chosen type only, as typed (the
 * services coerce the port and validate everything). On edit an empty secret
 * means "keep the saved one".
 */
export interface EmailProviderValues {
  name: string;
  type: ProviderType;
  apiKey?: string;
  /** Twilio. */
  accountSid?: string;
  authToken?: string;
  /** Twilio sender: a number, a Messaging Service SID or a sender name. */
  from?: string;
  apiSecret?: string;
  accountId?: string;
  webhookSecret?: string;
  /** Edit only: remove the saved webhook secret. */
  clearWebhookSecret?: boolean;
  domain?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  /** SES configuration set. */
  configurationSet?: string;
  serverToken?: string;
  host?: string;
  port?: string;
  encryption?: string;
  username?: string;
  password?: string;
  /** "Use in workspaces": every ticked workspace; on edit, the whole set. */
  workspaceIds?: number[];
}

const TEXT_FIELDS = [
  "apiKey",
  "accountSid",
  "authToken",
  "from",
  "apiSecret",
  "accountId",
  "webhookSecret",
  "domain",
  "region",
  "accessKeyId",
  "secretAccessKey",
  "configurationSet",
  "serverToken",
  "host",
  "port",
  "encryption",
  "username",
  "password",
] as const;

/** A workspace in "Use in workspaces". */
export interface ProviderWorkspaceChoice {
  id: number;
  name: string;
  /** The email provider it uses now, or null for none. */
  providerId: number | null;
  /** That provider's name, shown as "currently: …" when it is another one. */
  providerName?: string | null;
  /** The same two for its SMS provider. */
  smsProviderId?: number | null;
  smsProviderName?: string | null;
}

export interface EmailProviderDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** The provider being edited; a new provider is created when absent. */
  provider?: PublicEmailProvider;
  /**
   * Create only: the type already chosen (a card on the providers page), so
   * the dialog opens on its form. Without it a new provider starts at the
   * picker.
   */
  initialType?: ProviderType;
  onSubmit: (values: EmailProviderValues) => void;
  isSubmitting?: boolean;
  /** A message from the server, shown above the buttons. */
  error?: string | null;
  /**
   * The user's workspaces, for "Use in workspaces". Absent (still loading):
   * the block is hidden and the save sends no `workspaceIds`, so no
   * workspace changes.
   */
  workspaces?: ProviderWorkspaceChoice[];
  /**
   * Set after a save the provider could not confirm (no answer, a timeout,
   * an ambiguous refusal): the provider is saved; the dialog says so instead
   * of closing, and offers only Done.
   */
  savedWarning?: string | null;
}

/**
 * Where SNS posts SES events for a provider. The dialog runs in the browser,
 * on the app's own origin, which is where the webhook route lives too.
 */
export function sesSubscriptionUrl(providerId: number, origin?: string): string {
  const base = origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  return `${base}/api/webhooks/ses?provider=${providerId}`;
}

/** Providers whose events come back to a route under apps/web/app/api/webhooks/. */
export const WEBHOOK_PROVIDER_TYPES: readonly ProviderType[] = ["RESEND", "POSTMARK", "SENDGRID", "MAILJET"];

/**
 * The URL to paste into the provider's dashboard. Mailjet takes its basic auth
 * in the URL: the secret just typed, else a placeholder (saved secrets never
 * reach the browser).
 */
export function providerWebhookUrl(type: ProviderType, origin: string, mailjetSecret?: string): string {
  const url = `${origin}/api/webhooks/${type.toLowerCase()}`;
  if (type !== "MAILJET") return url;
  const secret = mailjetSecret ? encodeURIComponent(mailjetSecret) : "<your secret>";
  return url.replace("://", `://senlo:${secret}@`);
}

/** A read-only webhook URL with a copy button, following TriggerApiInfo. */
function WebhookUrlField({ url, hint }: { url: string; hint: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <FormField label="Webhook URL" hint={hint}>
      <div className="flex items-center gap-2">
        <Input readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" variant="secondary" size="sm" onClick={copy} aria-label="Copy webhook URL">
          {copied ? <Check size={16} strokeWidth={2.5} /> : <Copy size={16} strokeWidth={2.5} />}
        </Button>
      </div>
    </FormField>
  );
}

/**
 * Ticked when the dialog opens: on create, every workspace without a
 * provider of that channel (the first provider then just works); on edit,
 * the ones that use this provider now.
 */
export function initialWorkspaceSelection(
  workspaces: ProviderWorkspaceChoice[],
  providerId: number | undefined,
  channel: ProviderChannel = "email",
): number[] {
  return workspaces
    .filter((w) => {
      const current = workspaceProviderId(w, channel);
      return providerId === undefined ? current === null : current === providerId;
    })
    .map((w) => w.id);
}

/**
 * Create or edit a sending provider, in two steps: pick the type from a grid
 * of cards, then fill in its form ("Change" goes back to the grid). Stored
 * credentials never reach the form: on edit, an empty secret field keeps the
 * saved value.
 */
export function EmailProviderDialog({
  isOpen,
  onClose,
  provider,
  initialType,
  onSubmit,
  isSubmitting = false,
  error,
  workspaces,
  savedWarning,
}: EmailProviderDialogProps) {
  const isEdit = !!provider;
  // Set once, from the first list that arrives: a refetch must not undo the user's ticks.
  const [selected, setSelected] = useState<number[] | null>(null);
  // Nothing stored can be kept: every field is required, as for a new provider.
  const mustReenter = !!provider?.configUnreadable;
  // null until a card is picked: a new provider starts at the picker.
  const [type, setType] = useState<ProviderType | null>(provider?.type ?? initialType ?? null);
  // What it sends follows from the type; "Use in workspaces" is about that channel's provider.
  const channel: ProviderChannel = type ? providerChannelOf(type) : (provider?.channel ?? "email");
  const channelLabel = PROVIDER_CHANNEL_LABELS[channel];
  const ticked = selected ?? (workspaces ? initialWorkspaceSelection(workspaces, provider?.id, channel) : []);
  const toggleWorkspace = (id: number) =>
    setSelected(ticked.includes(id) ? ticked.filter((w) => w !== id) : [...ticked, id]);
  const [picking, setPicking] = useState(type === null);
  // Mailjet's webhook URL carries the secret: the one typed here, if any.
  const [typedWebhookSecret, setTypedWebhookSecret] = useState("");
  // Kept here, not in the input: the form unmounts while the picker is shown.
  const [name, setName] = useState(provider?.name ?? "");
  const option = type ? emailProviderOption(type) : undefined;
  const config = provider?.config ?? {};
  const text = (key: string, fallback = "") =>
    config[key] !== undefined ? String(config[key]) : fallback;

  /** Saved for this provider: optional on edit, the stored value stays. */
  const isSet = (key: string) => !!provider?.secretsSet.includes(key);

  const secret = (
    name: string,
    configKey: string,
    label: string,
    hint: string,
    placeholder: string,
    optional = false,
    /** Shown as typed: for a value stored like a secret that is not one (an SNS topic ARN). */
    plain = false,
  ) => {
    const saved = isSet(configKey);
    return (
      <FormField
        label={label}
        required={!optional && !saved}
        hint={saved ? "Saved. Leave empty to keep it." : hint}
      >
        <Input
          name={name}
          type={plain ? "text" : "password"}
          placeholder={saved ? (plain ? "Saved. Enter a new one to replace it." : "••••••••") : placeholder}
          required={!optional && !saved}
          autoComplete="new-password"
        />
      </FormField>
    );
  };

  const webhookSecret = (hint: string, placeholder: string, label = "Webhook Secret", plain = false) => (
    <>
      {secret("webhookSecret", "webhook_secret", label, hint, placeholder, true, plain)}
      {isSet("webhook_secret") && (
        <label className="flex items-center gap-2 text-sm text-zinc-600 -mt-2">
          <input type="checkbox" name="clearWebhookSecret" className="rounded border-zinc-300" />
          Remove the saved {label.toLowerCase()}
        </label>
      )}
    </>
  );

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Already saved: Enter in a field must not save (or create) it again.
    if (savedWarning) return;
    if (!type) return;
    const fields = readForm(e.currentTarget);
    const values: EmailProviderValues = { name: fields.name ?? "", type };
    for (const key of TEXT_FIELDS) {
      if (fields[key] !== undefined) values[key] = fields[key];
    }
    if (fields.clearWebhookSecret !== undefined) values.clearWebhookSecret = true;
    if (workspaces) values.workspaceIds = ticked;
    onSubmit(values);
  };

  if (picking || !type) {
    return (
      <Dialog
        isOpen={isOpen}
        onClose={onClose}
        disableAnimation={true}
        size="lg"
        title={isEdit ? "Change Provider Type" : "Add Provider"}
        description={
          isEdit
            ? `Choose the service your ${channel === "sms" ? "SMS" : "emails"} are sent through.`
            : "Choose the service your messages are sent through."
        }
      >
        <ProviderPicker
          search
          autoFocus
          scroll
          selected={type}
          // A saved provider keeps its channel: workspaces use it as their provider of that channel.
          options={isEdit ? PROVIDER_OPTIONS.filter((o) => (o.channel ?? "email") === channel) : undefined}
          onPick={(picked) => {
            // The ticks were about the other channel's providers.
            if (type && providerChannelOf(picked) !== providerChannelOf(type)) setSelected(null);
            setType(picked);
            setPicking(false);
          }}
        />
        {type && (
          <div className="flex justify-end mt-6">
            <Button variant="secondary" type="button" onClick={() => setPicking(false)}>
              Back
            </Button>
          </div>
        )}
      </Dialog>
    );
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      disableAnimation={true}
      size="lg"
      title={isEdit ? `Edit ${channelLabel} Provider` : `Add ${channelLabel} Provider`}
      description={
        mustReenter
          ? "The saved credentials can't be decrypted. Enter them again to use this provider."
          : isEdit
            ? `Update your ${channelLabel} provider configuration.`
            : `Configure a new ${channelLabel} sending provider.`
      }
    >
      <form
      onSubmit={handleSubmit}
      onChange={(e) => {
        const field = e.target as unknown as { name: string; value: string };
        if (field.name === "webhookSecret") setTypedWebhookSecret(field.value);
      }}
      className="space-y-4"
    >
        <div className="flex items-center gap-3 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2.5">
          <ProviderIcon type={type} tile size={36} />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-zinc-900">{option?.name ?? type}</div>
            {option && <div className="truncate text-xs text-zinc-500">{option.description}</div>}
          </div>
          <Button
            variant="secondary"
            size="sm"
            type="button"
            onClick={() => setPicking(true)}
            disabled={isSubmitting || !!savedWarning}
          >
            Change
          </Button>
        </div>

        <FormField label="Display Name" required hint="Internal name for this provider">
          <Input
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={type === "SMTP" ? "My mail server" : `My ${option?.name ?? "provider"} account`}
            required
            autoFocus
          />
        </FormField>

        {type === "TWILIO" && (
          <>
            <FormField
              label="Account SID"
              required={!isEdit || mustReenter}
              hint="Twilio Console → Account Info. Starts with AC."
            >
              <Input
                name="accountSid"
                defaultValue={text("accountSid")}
                placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                required={!isEdit || mustReenter}
                autoComplete="off"
              />
            </FormField>
            {secret("authToken", "authToken", "Auth Token", "Next to the Account SID in the Twilio Console", "••••••••")}
            <FormField
              label="From"
              required={!isEdit || mustReenter}
              hint="A Twilio phone number with the country code (+14155552671), a Messaging Service SID (MG...) or a sender name of up to 11 letters and digits."
            >
              <Input
                name="from"
                defaultValue={text("from")}
                placeholder="+14155552671"
                required={!isEdit || mustReenter}
                autoComplete="off"
              />
            </FormField>
          </>
        )}

        {type === "RESEND" && (
          <>
            {secret("apiKey", "apiKey", "API Key", "Your Resend API Key (re_...)", "re_123456789")}
            {webhookSecret("Svix signing secret for delivery tracking", "whsec_...")}
          </>
        )}

        {type === "MAILGUN" && (
          <>
            {secret("apiKey", "apiKey", "API Key", "Your Mailgun Private API Key", "key-xxxxxxxx")}
            <FormField label="Sending Domain" required hint="Your verified Mailgun domain">
              <Input name="domain" defaultValue={text("domain")} placeholder="mg.example.com" required />
            </FormField>
            <FormField label="Region" hint="Choose based on your Mailgun account region">
              <Select name="region" defaultValue={text("region", "US")}>
                <SelectTrigger>
                  <SelectValue placeholder="Region" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="US">US (api.mailgun.net)</SelectItem>
                  <SelectItem value="EU">EU (api.eu.mailgun.net)</SelectItem>
                </SelectContent>
              </Select>
            </FormField>
          </>
        )}

        {type === "SES" && (
          <>
            <FormField label="Access Key ID" required={!isEdit || mustReenter} hint="AWS IAM User Access Key ID">
              <Input
                name="accessKeyId"
                defaultValue={text("accessKeyId")}
                placeholder="AKIA..."
                required={!isEdit || mustReenter}
              />
            </FormField>
            {secret(
              "secretAccessKey",
              "secretAccessKey",
              "Secret Access Key",
              "AWS IAM User Secret Access Key",
              "xxxxxxxx",
            )}
            <FormField label="Region" required hint="AWS region where SES is configured">
              <Input name="region" defaultValue={text("region")} placeholder="eu-west-1" required />
            </FormField>
            <FormField
              label="Configuration Set"
              hint="Needed for delivery, bounce and complaint events: Senlo sends every email with this configuration set, and its event destination (an SNS topic) reports back."
            >
              <Input name="configurationSet" defaultValue={text("configurationSet")} placeholder="senlo-events" />
            </FormField>
            {webhookSecret(
              "The SNS topic the configuration set publishes events to. Senlo accepts events from this topic only and refuses SES webhooks without it.",
              "arn:aws:sns:eu-west-1:123456789012:senlo-events",
              "SNS Topic ARN",
              true,
            )}
            <FormField
              label="SNS Subscription URL"
              hint={
                provider
                  ? "Subscribe it to the topic (protocol HTTPS, raw message delivery off). Senlo confirms the subscription by itself."
                  : "Available after saving: it contains this provider's id."
              }
            >
              <Input
                readOnly
                value={provider ? sesSubscriptionUrl(provider.id) : ""}
                placeholder="Save the provider first"
                onFocus={(e) => e.currentTarget.select()}
              />
            </FormField>
          </>
        )}

        {type === "GROUNDMAIL" && (
          <>
            {secret("apiKey", "apiKey", "API Key", "A Groundmail API key that can send email (it starts with gm_)", "gm_xxxxxxxx")}
            {webhookSecret(
              "Needed for delivery, bounce and complaint events: Senlo ignores Groundmail webhooks without it. It is the whsec_ secret Groundmail shows once when you create the webhook.",
              "whsec_xxxxxxxx",
            )}
            <p className="text-sm text-zinc-600">
              Automation emails go out as product email; sends through the API and test sends as
              transactional, each on its own IPs. Senlo's own unsubscribe link and List-Unsubscribe header
              are kept.
            </p>
          </>
        )}
        {type === "MAILTRAP" && (
          <>
            {secret(
              "apiKey",
              "apiKey",
              "API Token",
              "A Mailtrap API token with access to your sending domain (Settings → API Tokens)",
              "xxxxxxxxxxxxxxxx",
            )}
            <p className="text-sm text-zinc-600">
              Turn off Mailtrap's open and click tracking for your sending domain (Domains → your domain →
              Tracking Settings): Senlo adds its own, and Mailtrap's would count opens twice and rewrite links
              a second time.
            </p>
          </>
        )}
        {type === "POSTMARK" && (
          <>
            {secret(
              "serverToken",
              "serverToken",
              "Server API Token",
              "Your Postmark Server API Token",
              "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
            )}
            {webhookSecret(
              "Needed for delivery, bounce and open events: Senlo ignores Postmark webhooks without it. In Postmark, add a custom header X-Postmark-Secret with this value to the webhook.",
              "my-secret-token",
            )}
          </>
        )}

        {type === "SENDGRID" && (
          <>
            {secret("apiKey", "apiKey", "API Key", "A SendGrid API key with Mail Send access", "SG.xxxxxxxx")}
            <FormField label="Region" hint="EU only for an account or subuser with EU data residency">
              <Select name="region" defaultValue={text("region", "US")}>
                <SelectTrigger>
                  <SelectValue placeholder="Region" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="US">Global (api.sendgrid.com)</SelectItem>
                  <SelectItem value="EU">EU (api.eu.sendgrid.com)</SelectItem>
                </SelectContent>
              </Select>
            </FormField>
            {webhookSecret(
              "Needed for delivery, bounce and spam events: the Verification Key of your Signed Event Webhook in SendGrid. Senlo refuses SendGrid webhooks without it.",
              "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE...",
              "Verification Key",
            )}
          </>
        )}

        {type === "MAILJET" && (
          <>
            {secret("apiKey", "apiKey", "API Key", "Your Mailjet API Key (public half of the key pair)", "xxxxxxxx")}
            {secret("apiSecret", "apiSecret", "Secret Key", "Your Mailjet Secret Key", "xxxxxxxx")}
            <FormField label="Region" hint="US only for an account on Mailjet's US infrastructure">
              <Select name="region" defaultValue={text("region", "GLOBAL")}>
                <SelectTrigger>
                  <SelectValue placeholder="Region" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="GLOBAL">Global (api.mailjet.com)</SelectItem>
                  <SelectItem value="US">US (api.us.mailjet.com)</SelectItem>
                </SelectContent>
              </Select>
            </FormField>
            {webhookSecret(
              "Needed for delivery, bounce and spam events: Senlo refuses Mailjet webhooks without it. Letters, digits, - and _ only (e.g. openssl rand -hex 32). It becomes the basic auth password in the webhook URL below.",
              "a long random string",
            )}
          </>
        )}

        {type && WEBHOOK_PROVIDER_TYPES.includes(type) && (
          <WebhookUrlField
            url={providerWebhookUrl(
              type,
              typeof window !== "undefined" ? window.location.origin : "",
              typedWebhookSecret,
            )}
            hint={
              type === "MAILJET" && !typedWebhookSecret
                ? "Replace <your secret> with the webhook secret. Enter it above to fill it in: a saved one is never shown."
                : "Paste it into the provider's webhook settings."
            }
          />
        )}

        {type === "CLOUDFLARE" && (
          <>
            {secret("apiKey", "apiKey", "API Token", "A Cloudflare API token allowed to send email for the account", "xxxxxxxx")}
            <FormField label="Account ID" required hint="32 hex characters, on your Cloudflare account home page">
              <Input
                name="accountId"
                defaultValue={text("accountId")}
                placeholder="0123456789abcdef0123456789abcdef"
                required
              />
            </FormField>
            <p className="text-sm text-zinc-600">
              Cloudflare has no delivery webhook, so emails stay at Sent: no Delivered status, and
              bounces and spam complaints after sending are not tracked. Addresses Cloudflare refuses
              outright are still marked Bounced and suppressed.
            </p>
          </>
        )}

        {type === "TENEO" && (
          <>
            <FormField
              label="Username"
              required
              hint="The full username of a relay account, including @tlsrelay.teneo.be. It is on the Relay accounts page of the Teneo console."
            >
              <Input name="username" defaultValue={text("username")} placeholder="mailclass-orders@tlsrelay.teneo.be" required />
            </FormField>
            {secret(
              "password",
              "password",
              "Password",
              "The relay account's password. Teneo shows it once, when the account is created or the password is rotated",
              "••••••••",
            )}
            <p className="text-sm text-zinc-600">
              Senlo connects to tlsrelay.teneo.be on port 587 with STARTTLS; there is nothing else to set.
            </p>
          </>
        )}

        {type === "SMTP" && (
          <>
            <FormField label="Host" required hint="Hostname of your mail server">
              <Input name="host" defaultValue={text("host")} placeholder="smtp.example.com" required />
            </FormField>

            <FormField label="Port" required hint="587 with STARTTLS, or 465 with SSL/TLS">
              <Input name="port" type="number" defaultValue={text("port", "587")} required />
            </FormField>

            <FormField
              label="Encryption"
              hint="Match this to the port. Sending unencrypted exposes both the message and the password to anything on the network."
            >
              <Select name="encryption" defaultValue={text("encryption", "starttls")}>
                <SelectTrigger>
                  <SelectValue placeholder="Encryption" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="starttls">STARTTLS — usually port 587</SelectItem>
                  <SelectItem value="ssl">SSL/TLS — usually port 465</SelectItem>
                  <SelectItem value="none">None — unencrypted</SelectItem>
                </SelectContent>
              </Select>
            </FormField>

            <FormField
              label="Username"
              hint="Leave empty if your relay accepts mail without authentication"
            >
              <Input name="username" defaultValue={text("username")} placeholder="you@example.com" />
            </FormField>

            {secret(
              "password",
              "password",
              "Password",
              "Leave empty if the relay does not require authentication",
              "••••••••",
              true,
            )}
          </>
        )}

        {workspaces && workspaces.length > 0 && (
          <WorkspaceChoices
            workspaces={workspaces}
            providerId={provider?.id}
            channel={channel}
            ticked={ticked}
            onToggle={toggleWorkspace}
            disabled={isSubmitting}
          />
        )}

        <FormErrorBanner error={error} />

        {savedWarning ? (
          <>
            <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <p className="font-semibold">Saved, but the credentials could not be confirmed</p>
              <p className="mt-1 text-amber-800">{savedWarning}</p>
              {channel === "email" && (
                <p className="mt-1 text-amber-800">Send a test email from the editor to be sure they work.</p>
              )}
            </div>
            <div className="flex justify-end gap-3 mt-6">
              <Button type="button" onClick={onClose}>
                Done
              </Button>
            </div>
          </>
        ) : (
          <div className="flex justify-end gap-3 mt-6">
            <Button variant="secondary" type="button" onClick={onClose} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Checking and saving..." : isEdit ? "Save Changes" : "Create Provider"}
            </Button>
          </div>
        )}
      </form>
    </Dialog>
  );
}

function WorkspaceChoices({
  workspaces,
  providerId,
  channel,
  ticked,
  onToggle,
  disabled,
}: {
  workspaces: ProviderWorkspaceChoice[];
  providerId: number | undefined;
  /** Which of a workspace's providers this one would be. */
  channel: ProviderChannel;
  ticked: number[];
  onToggle: (id: number) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="space-y-2 pt-2">
      <legend className="text-sm font-medium text-zinc-900">Use in workspaces</legend>
      <p className="text-xs text-zinc-500">
        {channel === "sms"
          ? "Ticked workspaces send SMS through this provider. A workspace uses one SMS provider at a time; its email provider stays as it is."
          : "Ticked workspaces send through this provider. A workspace uses one provider at a time."}
      </p>
      <div className="max-h-48 overflow-y-auto rounded-lg border border-zinc-200 divide-y divide-zinc-100">
        {workspaces.map((w) => {
          const currentId = workspaceProviderId(w, channel);
          const currentName = channel === "sms" ? w.smsProviderName : w.providerName;
          const other = currentId !== null && currentId !== providerId;
          return (
            <label key={w.id} className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-zinc-50">
              <input
                type="checkbox"
                className="rounded border-zinc-300"
                checked={ticked.includes(w.id)}
                onChange={() => onToggle(w.id)}
                disabled={disabled}
              />
              <span className="flex-1 truncate text-zinc-800">{w.name}</span>
              {other && (
                <span className="text-xs text-zinc-400 truncate">
                  {ticked.includes(w.id) ? "replaces " : "currently: "}
                  {currentName ?? "another provider"}
                </span>
              )}
              {/* A workspace without an SMS provider is the normal case, not a warning. */}
              {channel === "email" && currentId === null && !ticked.includes(w.id) && (
                <span className="text-xs text-amber-600">sending disabled</span>
              )}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
