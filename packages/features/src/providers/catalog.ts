// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ProviderChannel, ProviderType } from "@senlo/core";

/** A provider as the picker shows it. The name is from when email was the only channel. */
export interface EmailProviderOption {
  type: ProviderType;
  /** What it sends. Absent on an option a host built before channels: email. */
  channel?: ProviderChannel;
  name: string;
  /** One line under the name. */
  description: string;
  /** Reports delivery, bounces and complaints back through a webhook Senlo has a route for. */
  events: boolean;
  /** Other words people search it by. */
  keywords?: string;
}

/** The providers offered in the form, in the order shown. Mailgun exists in core but is not offered yet. */
export const EMAIL_PROVIDER_OPTIONS: EmailProviderOption[] = [
  { type: "RESEND", name: "Resend", description: "Email API for developers.", events: true },
  {
    type: "SES",
    name: "Amazon SES",
    description: "AWS's email service for high volume.",
    events: true,
    keywords: "aws simple email service sns",
  },
  {
    type: "POSTMARK",
    name: "Postmark",
    description: "Transactional email with a focus on deliverability.",
    events: true,
    keywords: "activecampaign",
  },
  {
    type: "SENDGRID",
    name: "SendGrid",
    description: "Twilio's email API, with an EU region.",
    events: true,
    keywords: "twilio",
  },
  {
    type: "MAILJET",
    name: "Mailjet",
    description: "Email API with global and US infrastructure.",
    events: true,
    keywords: "sinch",
  },
  {
    type: "CLOUDFLARE",
    name: "Cloudflare Email",
    description: "Sending through your Cloudflare account.",
    events: false,
    keywords: "cf workers",
  },
  {
    type: "GROUNDMAIL",
    name: "Groundmail",
    description: "Separate IPs for product and transactional email.",
    events: true,
  },
  { type: "MAILTRAP", name: "Mailtrap", description: "Mailtrap's email sending API.", events: false },
  { type: "TENEO", name: "Teneo", description: "SMTP relay hosted in the EU.", events: false },
  {
    type: "SMTP",
    name: "SMTP server",
    description: "Any mail server or service that speaks SMTP.",
    events: false,
    keywords: "custom relay other self-hosted",
  },
];

/** The SMS providers offered in the form. */
export const SMS_PROVIDER_OPTIONS: EmailProviderOption[] = [
  {
    type: "TWILIO",
    channel: "sms",
    name: "Twilio",
    description: "SMS through your own Twilio account.",
    events: true,
    keywords: "sms text message phone",
  },
];

/** Every provider offered, email first. */
export const PROVIDER_OPTIONS: EmailProviderOption[] = [...EMAIL_PROVIDER_OPTIONS, ...SMS_PROVIDER_OPTIONS];

/** How a channel is named in headings. */
export const PROVIDER_CHANNEL_LABELS: Record<ProviderChannel, string> = { email: "Email", sms: "SMS" };

/** The option for a type; undefined for one that is not offered (Mailgun, a type from a newer core). */
export function emailProviderOption(type: string): EmailProviderOption | undefined {
  return PROVIDER_OPTIONS.find((option) => option.type === type);
}

/**
 * Options grouped by channel, email first; a channel with no option is left
 * out. One group means there is nothing to tell apart, so no headings.
 */
export function groupProviderOptions(
  options: EmailProviderOption[],
): Array<{ channel: ProviderChannel; options: EmailProviderOption[] }> {
  return (["email", "sms"] as const)
    .map((channel) => ({ channel, options: options.filter((o) => (o.channel ?? "email") === channel) }))
    .filter((group) => group.options.length > 0);
}

/**
 * The options a search matches, in catalog order: every word of the query
 * must be in the name, the type, the description or the keywords. An empty
 * query matches all. Without `options` it searches every provider offered.
 */
export function filterProviderOptions(
  query: string,
  options?: EmailProviderOption[],
): EmailProviderOption[] {
  options ??= PROVIDER_OPTIONS;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return options;
  return options.filter((option) => {
    const text = `${option.name} ${option.type} ${option.description} ${option.keywords ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
