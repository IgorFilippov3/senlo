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
/** Page views are kept this long on every plan and in self-hosted: segments look back at most this far. */
export const PAGE_VIEW_RETENTION_DAYS = 90;
export const MAX_PAGE_PATH_LENGTH = 500;
/** `contacts.last_seen_at` is rewritten at most this often, so a busy visitor does not update the row on every page. */
export const LAST_SEEN_INTERVAL_MS = 60 * 60 * 1000;
const MAX_DOMAIN_LENGTH = 253;

/** One project's tracking settings (`site_tracking`). */
export interface SiteTracking {
  projectId: number;
  /** `pk_…`, shown in the snippet; public by design, so stored in the clear. */
  key: string;
  /** What the identity secret is derived from; never shown. */
  identitySalt: string;
  /** Hostnames the script may report from; `*.example.com` covers subdomains, not the apex. */
  domains: string[];
  /** First request from an allowed domain: the install screen's "script found". */
  scriptSeenAt: Date | null;
  /** First page view stored: "first view caught". */
  firstViewAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The settings as the install screen shows them: the identity secret instead of what it comes from. */
export type SiteTrackingView = Omit<SiteTracking, "identitySalt"> & {
  /** `sid_…`, for the user's server to compute `identify()` tokens with. */
  identitySecret: string;
  /** Where the project's `s.js` is served: its base URL (a custom domain in a managed install) and `/s.js`. */
  scriptUrl: string;
};

/** A stored page view (`page_views`): a recognised visitor opened `path` at `createdAt`. */
export interface PageView {
  id: number;
  projectId: number;
  contactId: number;
  path: string;
  createdAt: Date;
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

/**
 * The path a page view is stored under, from the page's URL or path:
 * `https://acme.com/Pricing/?ref=x#plans` → `/Pricing`. The query and the
 * fragment are dropped: they carry tokens and personal data as often as
 * anything a segment would ask about. A trailing slash is dropped too, so
 * `/pricing` and `/pricing/` are one page; case is kept (paths are
 * case-sensitive). Null for anything that is not a URL or an absolute path.
 */
export function normalizePagePath(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  if (!raw || raw.length > 4096) return null;
  let path: string;
  try {
    const url = raw.startsWith("/") ? new URL(raw, "https://x.invalid") : new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    path = url.pathname;
  } catch {
    return null;
  }
  path = path.replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  if (path.length > MAX_PAGE_PATH_LENGTH) path = path.slice(0, MAX_PAGE_PATH_LENGTH);
  return path || "/";
}

/**
 * Page views also count in `contact_event_stats`, under names no event can
 * have (event names cannot hold `/` or `*`): `page:/pricing` for one page,
 * `page:*` for any page of the site. Segments then read them the way they
 * read events: how often, and when last. The counters outlive the 90 days
 * of `page_views`.
 */
export const PAGE_STAT_PREFIX = "page:";
/** The path of a segment rule about any page: "visited the site". */
export const ANY_PAGE = "*";

export function pageStatName(path: string): string {
  return `${PAGE_STAT_PREFIX}${path}`;
}

/** Whether a segment rule's path is one views are stored under (or `*`). */
export function isPageRulePath(path: unknown): path is string {
  return typeof path === "string" && (path === ANY_PAGE || normalizePagePath(path) === path);
}
