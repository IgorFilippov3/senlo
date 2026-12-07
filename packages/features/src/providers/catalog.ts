// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { EmailProviderType } from "@senlo/core";

/** A provider as the picker shows it. */
export interface EmailProviderOption {
  type: EmailProviderType;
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
  {
    type: "SMTP",
    name: "SMTP server",
    description: "Any mail server or service that speaks SMTP.",
    events: false,
    keywords: "custom relay other self-hosted",
  },
];

/** The option for a type; undefined for one that is not offered (Mailgun, a type from a newer core). */
export function emailProviderOption(type: string): EmailProviderOption | undefined {
  return EMAIL_PROVIDER_OPTIONS.find((option) => option.type === type);
}

/**
 * The options a search matches, in catalog order: every word of the query
 * must be in the name, the type, the description or the keywords. An empty
 * query matches all.
 */
export function filterProviderOptions(
  query: string,
  options: EmailProviderOption[] = EMAIL_PROVIDER_OPTIONS,
): EmailProviderOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return options;
  return options.filter((option) => {
    const text = `${option.name} ${option.type} ${option.description} ${option.keywords ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
