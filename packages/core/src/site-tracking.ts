// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";

/**
 * Website tracking (IHO-85, events-plan.md phase 4): a tag the user puts on
 * their site reports page views of recognised visitors. What the browser
 * holds is public, so the site key (`pk_`) only lets the script hand in its
 * data, and the list of domains only keeps the key from being used by
 * accident on another site: an Origin header is easy to forge outside a
 * browser. Isomorphic: the settings screen validates with the same rules.
 */

export const SITE_KEY_PREFIX = "pk_";
export const MAX_SITE_DOMAINS = 20;
const MAX_DOMAIN_LENGTH = 253;

/** One project's tracking settings (`site_tracking`). */
export interface SiteTracking {
  projectId: number;
  /** `pk_…`, shown in the snippet; public by design, so stored in the clear. */
  key: string;
  /** Hostnames the script may report from; `*.example.com` covers subdomains, not the apex. */
  domains: string[];
  /** First request from an allowed domain: the install screen's "script found". */
  scriptSeenAt: Date | null;
  /** First page view stored: "first view caught". */
  firstViewAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function isSiteKey(value: unknown): value is string {
  return typeof value === "string" && /^pk_[a-z2-7]{24}$/.test(value);
}

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * A hostname as the list stores it, from what a user types: `Example.com`,
 * `https://app.example.com/pricing`, `*.example.com`, `localhost:3000`.
 * Null when it is not a hostname. The port is dropped: the list is about
 * sites, and dev servers move between ports.
 */
export function normalizeSiteDomain(input: string): string | null {
  let value = input.trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  value = value.split(/[/?#]/, 1)[0];
  value = value.replace(/:\d+$/, "").replace(/\.$/, "");
  const wildcard = value.startsWith("*.");
  const host = wildcard ? value.slice(2) : value;
  if (!host || host.length > MAX_DOMAIN_LENGTH) return null;
  const labels = host.split(".");
  if (!labels.every((l) => LABEL.test(l))) return null;
  // A wildcard needs a real domain under it: `*.com` would cover every site.
  if (wildcard && labels.length < 2) return null;
  if (!wildcard && labels.length < 2 && host !== "localhost") return null;
  return wildcard ? `*.${host}` : host;
}

/** Whether a browser `Origin` (`https://app.example.com`) is one of the domains. */
export function siteOriginAllowed(origin: string | null | undefined, domains: readonly string[]): boolean {
  if (!origin) return false;
  let host: string;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    host = url.hostname.toLowerCase();
  } catch {
    return false;
  }
  return domains.some((d) => (d.startsWith("*.") ? host.endsWith(d.slice(1)) : host === d));
}

/** The domains a user saves: each normalized, duplicates dropped, order kept. */
export const SiteDomainsSchema = z.object({
  domains: z
    .array(z.string().max(MAX_DOMAIN_LENGTH + 20))
    .max(MAX_SITE_DOMAINS, `Up to ${MAX_SITE_DOMAINS} domains.`)
    .transform((list, ctx) => {
      const out: string[] = [];
      for (const raw of list) {
        if (!raw.trim()) continue;
        const domain = normalizeSiteDomain(raw);
        if (!domain) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: `"${raw.trim()}" is not a domain.` });
          return z.NEVER;
        }
        if (!out.includes(domain)) out.push(domain);
      }
      return out;
    }),
});
