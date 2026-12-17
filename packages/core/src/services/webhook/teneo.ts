// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { constantTimeEqual } from "../../signing";
import {
  isRecord,
  parseId,
  type DeliveryEvent,
  type DeliveryEventType,
  type WebhookAdapter,
} from "./types";

/** Teneo signs with the Standard Webhooks scheme: these three headers, lower-cased. */
export const TENEO_ID_HEADER = "webhook-id";
export const TENEO_TIMESTAMP_HEADER = "webhook-timestamp";
export const TENEO_SIGNATURE_HEADER = "webhook-signature";

/** How far the signed timestamp may be from the clock, either way. */
export const TENEO_TOLERANCE_SECONDS = 300;

/** The fewest bytes a secret may decode to, the minimum of Standard Webhooks. */
const MIN_KEY_BYTES = 24;

const encoder = new TextEncoder();

/**
 * The HMAC key of a `whsec_<base64>` secret: the decoded part after the
 * prefix. Null when it is not base64 or too short to be one of Teneo's.
 */
function secretKey(secret: string): Uint8Array<ArrayBuffer> | null {
  const encoded = secret.trim().replace(/^whsec_/, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) return null;
  const binary = atob(encoded);
  if (binary.length < MIN_KEY_BYTES) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** `v1,` is added by the caller: this is the base64 HMAC-SHA256 of `<id>.<timestamp>.<raw body>`. */
export async function signTeneoPayload(
  secret: string,
  id: string,
  timestamp: string,
  rawBody: string,
): Promise<string | null> {
  const bytes = secretKey(secret);
  if (!bytes) return null;
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    bytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(`${id}.${timestamp}.${rawBody}`));
  return btoa(String.fromCharCode(...new Uint8Array(mac)));
}

/** Senlo's tags travel in one header Teneo returns without any endpoint setting: a JSON object. */
export const TENEO_METADATA_HEADER = "x-metadata";

/** The prefix of the headers an SMTP provider gets Senlo's tags in. */
const TAG_HEADER_PREFIX = "x-senlo-";

/**
 * Senlo's tags (`project_id`, `campaign_id`, `contact_id`) as Teneo returns
 * them in `data.message.headers`. Two carriers, both read without regard to
 * the case of the header name, because Teneo returns the names as logged and
 * nodemailer changes the case of the names Senlo sets (`X-Senlo-project_id`
 * can come back as `X-Senlo-Project_id`):
 *
 * - `X-Metadata`, a JSON object. Teneo returns it unchanged in every event,
 *   complaints included. This is the carrier a Teneo endpoint can use: its
 *   extra headers cannot be named with an underscore.
 * - `X-Senlo-<tag>` headers, with the tag name lower-cased. They win over
 *   `X-Metadata` when both name a tag.
 */
export function readTeneoTags(data: unknown): Record<string, string> {
  if (!isRecord(data) || !isRecord(data.message) || !isRecord(data.message.headers)) return {};
  const tags: Record<string, string> = {};
  const fromHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(data.message.headers)) {
    const key = name.toLowerCase();
    if (key === TENEO_METADATA_HEADER && typeof value === "string") {
      try {
        const parsed: unknown = JSON.parse(value);
        if (isRecord(parsed)) {
          for (const [tag, tagValue] of Object.entries(parsed)) {
            if (typeof tagValue === "string" || typeof tagValue === "number") tags[tag.toLowerCase()] = String(tagValue);
          }
        }
      } catch {
        // Not JSON: not Senlo's header.
      }
    } else if (key.startsWith(TAG_HEADER_PREFIX) && (typeof value === "string" || typeof value === "number")) {
      fromHeaders[key.slice(TAG_HEADER_PREFIX.length)] = String(value);
    }
  }
  return { ...tags, ...fromHeaders };
}

/**
 * Only a bounce Teneo advises to suppress counts: `bounce.suppress` is true
 * for a mailbox or domain that does not exist or is disabled, and false for
 * everything that says something about the sender or a passing condition, so
 * a good address is not suppressed for it. An expired message was never
 * refused for good, a drop never reached a receiving server, and opens and
 * clicks are counted by Senlo's own tracking.
 */
function eventType(type: string, data: Record<string, unknown>): DeliveryEventType | null {
  switch (type) {
    case "message.delivered":
      return "DELIVERED";
    case "message.bounced":
      return isRecord(data.bounce) && data.bounce.suppress === true ? "BOUNCE" : null;
    case "message.complained":
      return isRecord(data.complaint) && data.complaint.feedback_type === "not-spam" ? null : "SPAM_REPORT";
    default:
      return null;
  }
}

export const teneoWebhookAdapter: WebhookAdapter = {
  type: "TENEO",

  /** A Teneo body is a batch: `{ id, version, account, sent_at, events: [...] }`. */
  split(body) {
    return isRecord(body) && Array.isArray(body.events) ? body.events : null;
  },

  readProjectId(item) {
    return isRecord(item) ? parseId(readTeneoTags(item.data).project_id) : null;
  },

  async verify(rawBody, headers, secret) {
    const id = headers[TENEO_ID_HEADER];
    const timestamp = headers[TENEO_TIMESTAMP_HEADER];
    const signatures = headers[TENEO_SIGNATURE_HEADER];
    if (!id || !timestamp || !signatures || !/^\d+$/.test(timestamp)) return null;
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > TENEO_TOLERANCE_SECONDS) return null;

    const expected = await signTeneoPayload(secret, id, timestamp, rawBody);
    if (!expected) return null;
    // While a secret is being replaced the header carries two signatures.
    let matched = false;
    for (const part of signatures.split(/\s+/)) {
      if (part.startsWith("v1,") && constantTimeEqual(expected, part.slice(3))) matched = true;
    }
    if (!matched) return null;

    try {
      return JSON.parse(rawBody) as unknown;
    } catch {
      return null;
    }
  },

  normalize(item): DeliveryEvent | null {
    if (!isRecord(item) || typeof item.type !== "string") return null;
    const data = isRecord(item.data) ? item.data : {};
    const type = eventType(item.type, data);
    if (!type) return null;

    const message = isRecord(data.message) ? data.message : {};
    const providerMessageId = typeof message.message_id === "string" ? message.message_id : null;
    // A complaint names no recipient: the service takes it from the send log.
    const email = typeof message.to === "string" ? message.to : "";
    if (!providerMessageId || (!email && type !== "SPAM_REPORT")) return null;

    const tags = readTeneoTags(data);
    return {
      provider: "TENEO",
      type,
      providerMessageId,
      email,
      campaignId: parseId(tags.campaign_id),
      contactId: parseId(tags.contact_id),
      eventId: typeof item.id === "string" && item.id ? item.id : undefined,
      raw: item,
    };
  },
};
