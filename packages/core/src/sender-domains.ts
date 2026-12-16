// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/** The domain of a sender address, `"Acme <hi@Acme.com>"` → `acme.com`; null when there is none. */
export function senderDomainOf(from: string): string | null {
  const address = from.match(/<([^>]+)>/)?.[1] ?? from;
  const at = address.lastIndexOf("@");
  if (at < 0) return null;
  const domain = address.slice(at + 1).trim().toLowerCase().replace(/\.$/, "");
  return domain || null;
}

/**
 * Why a trigger's sender will be refused, or null when it will not. Where
 * the host sends all email (Senlo Cloud) a message goes out only from a
 * verified domain of the workspace's organization; `domains` is that list,
 * null where any sender goes (self-hosted, the user's own provider decides).
 * A trigger without `fromEmail` sends from the server default, which is
 * the host's address and never the user's domain.
 */
export function senderDomainWarning(fromEmail: string | null | undefined, defaultFromEmail: string, domains: string[] | null): string | null {
  if (domains === null) return null;
  const list = domains.join(", ");
  if (domains.length === 0) {
    return "No sending domain is verified yet, so this trigger's emails will be refused. Add and verify your domain on the Domains page; until then only tests go out, through the sandbox.";
  }
  if (!fromEmail) {
    return `This trigger has no sender address, so it would send from ${defaultFromEmail}, which is not your domain, and be refused. Set fromEmail to an address on ${list}.`;
  }
  const domain = senderDomainOf(fromEmail);
  if (domain && domains.includes(domain)) return null;
  return `${fromEmail} is not on a verified sending domain of this organization (${list}), so this trigger's emails will be refused. Use an address on one of them.`;
}
