// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { EmailProviderType, ProviderChannel, ProviderType, SmsProviderType } from "./domain";

/** The channels a provider can send on, in the order they are listed. */
export const PROVIDER_CHANNELS = ["email", "sms"] as const satisfies readonly ProviderChannel[];

export const EMAIL_PROVIDER_TYPES = [
  "RESEND",
  "MAILGUN",
  "SES",
  "POSTMARK",
  "SENDGRID",
  "MAILJET",
  "CLOUDFLARE",
  "GROUNDMAIL",
  "MAILTRAP",
  "TENEO",
  "SMTP",
] as const satisfies readonly EmailProviderType[];

export const SMS_PROVIDER_TYPES = ["TWILIO"] as const satisfies readonly SmsProviderType[];

export const PROVIDER_TYPES = [...EMAIL_PROVIDER_TYPES, ...SMS_PROVIDER_TYPES] as const satisfies readonly ProviderType[];

/**
 * The channel a provider type sends on. A type has one channel, so the
 * channel is never asked for: it follows from the type. An unknown type (a
 * row from a newer version) counts as email, which is what every type was
 * before channels.
 */
export function providerChannelOf(type: string): ProviderChannel {
  return (SMS_PROVIDER_TYPES as readonly string[]).includes(type) ? "sms" : "email";
}

/**
 * A provider's channel: the stored one, or the one its type implies for an
 * object built without it (a fixture, an older host).
 */
export function channelOfProvider(provider: { channel?: ProviderChannel | null; type?: string | null }): ProviderChannel {
  return provider.channel ?? providerChannelOf(provider.type ?? "");
}

/** The providers of one channel. A provider without a channel (an older shape) is an email one. */
export function providersOfChannel<T extends { channel?: ProviderChannel | null; type?: string | null }>(
  providers: readonly T[],
  channel: ProviderChannel,
): T[] {
  return providers.filter((p) => channelOfProvider(p) === channel);
}

/** The field of a workspace that holds its provider of a channel. */
export function workspaceProviderField(channel: ProviderChannel): "providerId" | "smsProviderId" {
  return channel === "sms" ? "smsProviderId" : "providerId";
}

/** The id of the workspace's provider of a channel, or null. */
export function workspaceProviderId(
  workspace: { providerId?: number | null; smsProviderId?: number | null },
  channel: ProviderChannel,
): number | null {
  return workspace[workspaceProviderField(channel)] ?? null;
}
