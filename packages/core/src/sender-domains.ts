// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { SenderPolicy } from "./ports";

/** The domain of a sender address, `"Acme <hi@Acme.com>"` → `acme.com`; null when there is none. */
export function senderDomainOf(from: string): string | null {
  const address = from.match(/<([^>]+)>/)?.[1] ?? from;
  const at = address.lastIndexOf("@");
  if (at < 0) return null;
  const domain = address.slice(at + 1).trim().toLowerCase().replace(/\.$/, "");
  return domain || null;
}

/**
 * The sender of an email that names none: where the host sends all email
 * (Senlo Cloud) `hello@` the workspace's first verified domain, null while
 * it has none; where any sender goes (`domains` null) the server's default,
 * `DEFAULT_FROM_EMAIL`. On Senlo Cloud that default is the host's own
 * address, which a workspace may not send from.
 */
export function defaultSenderOf(defaultFromEmail: string, domains: string[] | null): string | null {
  if (domains === null) return defaultFromEmail;
  return domains[0] ? `hello@${domains[0]}` : null;
}

/**
 * The sender to send from now: the email's own, else the default
 * (`defaultSenderOf`). With no verified domain it is the server's default,
 * and the host's mailer refuses it with the reason.
 */
export async function resolveSender(
  fromEmail: string | null | undefined,
  { projectId, defaultFromEmail, senders }: { projectId: number; defaultFromEmail: string; senders?: SenderPolicy | null },
): Promise<string> {
  if (fromEmail) return fromEmail;
  if (!senders) return defaultFromEmail;
  return defaultSenderOf(defaultFromEmail, await senders.verifiedDomains(projectId)) ?? defaultFromEmail;
}

/**
 * Why a trigger's sender will be refused, or null when it will not. Where
 * the host sends all email (Senlo Cloud) a message goes out only from a
 * verified domain of the workspace's organization; `domains` is that list,
 * null where any sender goes (self-hosted, the user's own provider decides).
 * A trigger without `fromEmail` sends from `defaultSenderOf`, which is on
 * a verified domain as soon as there is one.
 */
export function senderDomainWarning(fromEmail: string | null | undefined, domains: string[] | null): string | null {
  if (domains === null) return null;
  if (domains.length === 0) {
    return "No sending domain is verified yet, so this trigger's emails will be refused. Add and verify your domain on the Domains page; until then only tests go out, through the sandbox.";
  }
  if (!fromEmail) return null;
  const domain = senderDomainOf(fromEmail);
  if (domain && domains.includes(domain)) return null;
  return `${fromEmail} is not on a verified sending domain of this organization (${domains.join(", ")}), so this trigger's emails will be refused. Use an address on one of them.`;
}
