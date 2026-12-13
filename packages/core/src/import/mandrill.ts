// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ProviderError, ValidationError } from "../errors";

/**
 * Templates from Mandrill (Mailchimp Transactional), IHO-11: read with the
 * customer's API key and turned into Senlo HTML templates (IHO-7). The key
 * is used for the request only: never stored, logged or put in an error.
 */

export const MANDRILL_API = "https://mandrillapp.com/api/1.0";

/** How long one call to Mandrill may take. */
export const MANDRILL_TIMEOUT_MS = 20_000;

/** A Mandrill API key: letters, digits, `-` and `_` (22 characters today; a range, to survive a format change). */
const KEY = /^[A-Za-z0-9_-]{10,100}$/;

/** One template as `templates/list` returns it; only the fields Senlo reads. */
export interface MandrillTemplate {
  slug: string;
  name: string;
  /** The draft. */
  code: string | null;
  subject: string | null;
  from_email: string | null;
  from_name: string | null;
  /** What Mandrill sends: set once the template is published. */
  publish_code: string | null;
  publish_subject: string | null;
  publish_from_email: string | null;
  publish_from_name: string | null;
  published_at: string | null;
  updated_at: string | null;
}

/** What a template brings into Senlo: the published version when there is one (that is what Mandrill sends), else the draft. */
export interface MandrillContent {
  slug: string;
  name: string;
  subject: string;
  html: string;
  fromEmail: string | null;
  fromName: string | null;
  published: boolean;
  updatedAt: string | null;
}

export function mandrillContentOf(t: MandrillTemplate): MandrillContent {
  const published = Boolean(t.published_at && t.publish_code);
  return {
    slug: t.slug,
    name: (t.name || t.slug).trim(),
    subject: ((published ? t.publish_subject : t.subject) ?? "").trim(),
    html: (published ? t.publish_code : t.code) ?? "",
    fromEmail: (published ? t.publish_from_email : t.from_email) || null,
    fromName: (published ? t.publish_from_name : t.from_name) || null,
    published,
    updatedAt: t.updated_at,
  };
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/** One call to Mandrill's API. Errors say what to do, and never carry the key. */
async function callMandrill(path: string, key: string, params: Record<string, unknown>, fetchFn: FetchLike): Promise<unknown> {
  const apiKey = key.trim();
  if (!KEY.test(apiKey)) {
    throw new ValidationError("This does not look like a Mandrill API key. Copy it from mandrillapp.com: Settings, then SMTP & API Info.");
  }
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetchFn(`${MANDRILL_API}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...params, key: apiKey }),
      signal: AbortSignal.timeout(MANDRILL_TIMEOUT_MS),
    });
  } catch {
    throw new ProviderError("Could not reach Mandrill. Try again in a minute.");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    // Mandrill answers errors as { status: "error", name, message }; the
    // name is the part worth reading, and neither repeats the key.
    const name = body && typeof body === "object" ? String((body as { name?: unknown }).name ?? "") : "";
    if (name === "Invalid_Key") throw new ValidationError("Mandrill did not accept this API key.");
    if (name === "PaymentRequired") throw new ValidationError("Mandrill refused the request: the account has no paid Transactional plan.");
    throw new ProviderError(`Mandrill answered with an error${name ? ` (${name})` : ` (HTTP ${response.status})`}.`);
  }
  if (!Array.isArray(body)) throw new ProviderError("Mandrill answered in an unexpected format.");
  return body;
}

/** Every template of the account. */
export async function fetchMandrillTemplates(key: string, fetchFn: FetchLike): Promise<MandrillTemplate[]> {
  const body = (await callMandrill("templates/list", key, {}, fetchFn)) as unknown[];
  return body.filter(
    (t): t is MandrillTemplate => !!t && typeof t === "object" && typeof (t as { slug?: unknown }).slug === "string",
  );
}

/** One entry of Mandrill's rejection list (`rejects/list`); only the fields Senlo reads. */
export interface MandrillReject {
  email: string;
  /** hard-bounce, soft-bounce, spam, unsub, custom. */
  reason: string;
  expired: boolean;
}

/** How many entries `rejects/list` answers at most; a full page means there may be more. */
export const MANDRILL_REJECTS_PAGE = 1000;

/** The account's rejection list, expired entries left out by Mandrill. */
export async function fetchMandrillRejects(key: string, fetchFn: FetchLike): Promise<MandrillReject[]> {
  const body = (await callMandrill("rejects/list", key, { include_expired: false }, fetchFn)) as unknown[];
  return body.filter(
    (r): r is MandrillReject => !!r && typeof r === "object" && typeof (r as { email?: unknown }).email === "string",
  );
}

/**
 * What a Mandrill reject becomes in Senlo's suppression list, or null when
 * it is not carried over: a soft bounce is temporary (Mandrill lets it
 * expire), and a custom entry was added by hand for reasons Senlo cannot tell.
 */
export function suppressionReasonOf(reject: MandrillReject): "BOUNCE" | "SPAM" | "UNSUBSCRIBE" | null {
  if (reject.expired) return null;
  switch (reject.reason) {
    case "hard-bounce":
      return "BOUNCE";
    case "spam":
      return "SPAM";
    case "unsub":
      return "UNSUBSCRIBE";
    default:
      return null;
  }
}

/** A tag Mailchimp writes as `*|NAME|*`. */
const MERGE_TAG = /\*\|\s*([^|*]+?)\s*\|\*/g;
/** Editor markers of Mailchimp's template language; nothing in Senlo reads them. */
const MC_ATTRIBUTE = /\s+mc:(?:edit|hideable|repeatable|variant|label|allowdesigner|allowtext)(?:\s*=\s*(?:"[^"]*"|'[^']*'))?/gi;
const PLAIN_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** What a template needs a person to look at after the import. */
export const REVIEW = {
  mailchimpConditions: "Uses Mailchimp conditions (*|IF:...|*). They do not run in Senlo: the conditional parts are all shown.",
  handlebarsBlocks: "Uses Handlebars blocks ({{#if}}, {{#each}}). They do not run in Senlo.",
  handlebarsHelpers: "Uses Handlebars helpers or triple braces. Senlo inserts plain values only.",
  rawHtmlTags: "Uses *|HTML:...|*, which inserted HTML. Senlo inserts the value as text.",
  mailchimpOwnTags: (tags: string[]) =>
    `Uses Mailchimp's own tags (${tags.join(", ")}), which Senlo does not fill. Replace them, or send them in data.`,
  noSubject: "Had no subject; the template's name is used.",
} as const;

export interface ConvertedText {
  text: string;
  review: string[];
}

/**
 * Mailchimp and Handlebars tags to Senlo's: `*|FNAME|*` becomes `{{FNAME}}`
 * (the same name, which the sending code passes in `data`), `*|UNSUB|*` the
 * unsubscribe link. Handlebars `{{name}}` is already Senlo's. What cannot be
 * converted (conditions, helpers, Mailchimp's own tags) is kept as written
 * and named in `review`.
 */
export function convertMandrillText(input: string): ConvertedText {
  const review = new Set<string>();
  const unknown = new Set<string>();

  const text = input.replace(MC_ATTRIBUTE, "").replace(MERGE_TAG, (whole, rawName: string) => {
    const name = rawName.trim();
    const upper = name.toUpperCase();
    if (upper === "UNSUB" || upper.startsWith("UNSUB:")) return "{{unsubscribe_url}}";
    if (upper === "MC_PREVIEW_TEXT") return "";
    if (/^(IF|ELSEIF|IFNOT|ELSE|END)(:|$)/.test(upper)) {
      review.add(REVIEW.mailchimpConditions);
      return whole;
    }
    if (upper.startsWith("HTML:")) {
      const inner = name.slice(5).trim();
      if (PLAIN_NAME.test(inner)) {
        review.add(REVIEW.rawHtmlTags);
        return `{{${inner}}}`;
      }
    }
    if (PLAIN_NAME.test(name)) return `{{${name}}}`;
    unknown.add(`*|${name}|*`);
    return whole;
  });

  if (/\{\{\s*[#/^]|\{\{\s*else\b/.test(text)) review.add(REVIEW.handlebarsBlocks);
  // `{{{raw}}}`, or a helper call: a name followed by an argument.
  if (/\{\{\{|\{\{\s*[A-Za-z_][\w.]*\s+[^}\s]/.test(text)) review.add(REVIEW.handlebarsHelpers);
  if (unknown.size) review.add(REVIEW.mailchimpOwnTags([...unknown].sort()));

  return { text, review: [...review] };
}
