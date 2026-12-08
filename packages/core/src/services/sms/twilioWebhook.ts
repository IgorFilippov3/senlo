// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Twilio's status callbacks: where they are sent, and how a request is known
 * to be Twilio's.
 *
 * Twilio signs each request: `X-Twilio-Signature` is the base64 of an
 * HMAC-SHA1, keyed with the account's Auth Token, over the callback URL
 * exactly as Twilio was given it (query string included) followed by every
 * POST parameter, sorted by name, each as its name and value with nothing
 * between. Twilio adds parameters without notice, so all that came are
 * signed over, not a fixed list. (Webhooks security, Twilio docs, checked
 * 2026-12-08; the concatenation is the one of Twilio's own SDKs.)
 */

export const TWILIO_WEBHOOK_PATH = "/api/webhooks/twilio";
/** The query parameter that names the message log row a callback reports on. */
export const TWILIO_LOG_PARAM = "m";

const UNREACHABLE_HOSTS = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[?::1\]?)$|\.(local|localhost|internal)$/i;

/**
 * The URL Twilio reports a message's status to, or undefined when the app's
 * own URL is one Twilio cannot reach (a development machine): a message sent
 * with such a callback would be refused, so it goes without one and its log
 * row stays at "sent".
 *
 * The row's id is in the URL, and the URL is signed: the callback names its
 * row even when it arrives before the send has stored Twilio's message id.
 */
export function twilioStatusCallbackUrl(appUrl: string, messageLogId: number): string | undefined {
  let base: URL;
  try {
    base = new URL(appUrl);
  } catch {
    return undefined;
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") return undefined;
  if (UNREACHABLE_HOSTS.test(base.hostname)) return undefined;
  return `${base.origin}${TWILIO_WEBHOOK_PATH}?${TWILIO_LOG_PARAM}=${messageLogId}`;
}

/** The signature Twilio would send for `url` and `params` with this Auth Token. */
export async function twilioSignature(authToken: string, url: string, params: Iterable<[string, string]>): Promise<string> {
  const sorted = [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const data = url + sorted.map(([name, value]) => name + value).join("");
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(authToken), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
  let binary = "";
  for (const byte of mac) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Whether `signature` is Twilio's for this request; compared without leaking where it differs. */
export async function isTwilioSignature(
  authToken: string,
  url: string,
  params: Iterable<[string, string]>,
  signature: string,
): Promise<boolean> {
  const expected = await twilioSignature(authToken, url, params);
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}
