// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { constantTimeEqual, hmacHex, openJson, sealJson } from "./signing";

/**
 * The tokens behind website tracking (IHO-85, step 4.4). A visitor is
 * recognised in one of three ways, strongest first:
 *
 * - `identify(email, token)`: the user's own server computes the token as an
 *   HMAC of the address with the workspace's identity secret, so only that
 *   server can name a visitor by address.
 * - A visitor token the collect endpoint handed out earlier, kept by the
 *   script in the visitor's browser.
 * - A link token Senlo adds to a link in its own email when it leads to one
 *   of the workspace's domains: the click names the recipient.
 *
 * Visitor and link tokens are sealed (AES-GCM), so they cannot be read or
 * made up, under a key of their own: a tracking token of an email is never
 * taken for one of these, nor the other way round.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a visitor stays recognised in one browser without coming back through an email or `identify()`. */
export const VISITOR_TOKEN_DAYS = 400;
/** How long a link in an email names its recipient: a forwarded email stops doing it after this. */
export const SITE_LINK_TOKEN_DAYS = 7;
/** The query parameter the click redirect adds; the script reads it and takes it out of the address bar. */
export const SITE_LINK_PARAM = "_snl";
export const SITE_IDENTITY_SECRET_PREFIX = "sid_";

const sealSecret = (secret: string) => `${secret}:site-tracking`;

export interface SiteVisitor {
  projectId: number;
  contactId: number;
}

const isId = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

export async function sealVisitorToken(visitor: SiteVisitor, secret: string, now: Date = new Date()): Promise<string> {
  return sealJson({ k: "v", p: visitor.projectId, c: visitor.contactId, x: now.getTime() + VISITOR_TOKEN_DAYS * DAY_MS }, sealSecret(secret));
}

export async function sealSiteLinkToken(visitor: SiteVisitor, secret: string, now: Date = new Date()): Promise<string> {
  return sealJson({ k: "l", p: visitor.projectId, c: visitor.contactId, x: now.getTime() + SITE_LINK_TOKEN_DAYS * DAY_MS }, sealSecret(secret));
}

async function open(kind: "v" | "l", token: unknown, secret: string, now: Date): Promise<SiteVisitor | null> {
  if (typeof token !== "string" || token.length > 512) return null;
  const value = (await openJson(token, sealSecret(secret))) as { k?: unknown; p?: unknown; c?: unknown; x?: unknown } | null;
  if (!value || value.k !== kind || !isId(value.p) || !isId(value.c) || typeof value.x !== "number") return null;
  if (value.x <= now.getTime()) return null;
  return { projectId: value.p, contactId: value.c };
}

/** The visitor a token names, or null when it is forged, a link token, or expired. */
export function openVisitorToken(token: unknown, secret: string, now: Date = new Date()): Promise<SiteVisitor | null> {
  return open("v", token, secret, now);
}

/** The recipient a link token names, or null when it is forged, a visitor token, or older than 7 days. */
export function openSiteLinkToken(token: unknown, secret: string, now: Date = new Date()): Promise<SiteVisitor | null> {
  return open("l", token, secret, now);
}

/** The workspace's identity secret, as the install screen shows it: derived, never stored. */
export async function siteIdentitySecret(identitySalt: string, secret: string): Promise<string> {
  return `${SITE_IDENTITY_SECRET_PREFIX}${await hmacHex(`senlo:site-identity:${identitySalt}`, secret)}`;
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

/**
 * What the user's server sends with `identify()`: hex HMAC-SHA256 of the
 * address in lower case, keyed with the identity secret. In Node:
 * `createHmac("sha256", secret).update(email.trim().toLowerCase()).digest("hex")`.
 */
export function siteIdentityToken(email: string, identitySecret: string): Promise<string> {
  return hmacHex(normalizeEmail(email), identitySecret);
}

export async function verifySiteIdentity(email: unknown, token: unknown, identitySecret: string): Promise<boolean> {
  if (typeof email !== "string" || typeof token !== "string" || email.length > 320 || !/^[0-9a-f]{64}$/i.test(token)) return false;
  return constantTimeEqual(await siteIdentityToken(email, identitySecret), token.toLowerCase());
}

/** `url` with the link token added; an existing `_snl` is replaced. */
export function withSiteLinkToken(url: string, token: string): string {
  const out = new URL(url);
  out.searchParams.set(SITE_LINK_PARAM, token);
  return out.toString();
}
