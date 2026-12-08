// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ISmsSender, KeyCheck, SendSmsOptions, SendSmsResult } from "../../ports";
import type { MessageLog, PhoneSuppression } from "../../domain";
import { KEY_VALID, checkKeyOverHttp, isPermanentHttpStatus, keyInvalid } from "../mail/keyCheck";

export const TWILIO_API_URL = "https://api.twilio.com";
/** Milliseconds a send waits for Twilio's answer. */
export const TWILIO_TIMEOUT_MS = 15_000;

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  /** A phone number in E.164, a Messaging Service SID (`MG…`) or an alphanumeric sender id. */
  from: string;
}

/**
 * A Twilio message status as ours. Twilio's list (Message resource, checked
 * 2026-12-08): `queued`, `accepted`, `scheduled`, `sending`, `sent` are on
 * their way; `delivered` is confirmed; `failed`, `undelivered` and
 * `canceled` did not arrive. Anything else (an inbound status, a new one)
 * is left as it was: null.
 */
export function twilioStatus(status: unknown): MessageLog["status"] | null {
  switch (status) {
    case "queued":
    case "accepted":
    case "scheduled":
    case "sending":
    case "sent":
      return "SENT";
    case "delivered":
    case "read":
      return "DELIVERED";
    case "failed":
    case "undelivered":
    case "canceled":
      return "FAILED";
    default:
      return null;
  }
}

/**
 * Twilio error codes that say a number is refused for good (error pages
 * checked 2026-12-08). Opted out: 21610 at the send, 30630 reported later.
 * Invalid: 21211 (not a valid phone number), 21614 (not a mobile number).
 * Not here on purpose: 30003, 30005, 30006 can also mean a phone that is
 * switched off or a carrier that is down.
 */
const TWILIO_BLOCK_CODES: Record<string, PhoneSuppression["reason"]> = {
  "21610": "OPT_OUT",
  "30630": "OPT_OUT",
  "21211": "INVALID",
  "21614": "INVALID",
};

/** Whether a Twilio error code means the number must not be texted again, and why. */
export function twilioBlock(code: unknown): PhoneSuppression["reason"] | undefined {
  return code === undefined || code === null ? undefined : TWILIO_BLOCK_CODES[String(code)];
}

/** Twilio's reason, as one line: "The 'To' number is not a valid phone number (21211)". */
function twilioError(body: any, status: number): string {
  const message = typeof body?.message === "string" && body.message ? body.message : `Twilio API error (status ${status})`;
  return body?.code ? `${message} (${body.code})` : message;
}

/** What is kept of Twilio's answer in the log: enough to look the message up, never its text. */
function kept(body: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ["sid", "status", "num_segments", "error_code", "error_message", "messaging_service_sid", "code", "more_info"]) {
    if (body?.[key] !== undefined && body[key] !== null) out[key] = body[key];
  }
  return out;
}

/**
 * Sends SMS through the user's own Twilio account (the Messages resource of
 * the 2010-04-01 API): a form-encoded POST with HTTP basic auth, the
 * Account SID as the user and the Auth Token as the password.
 */
export class TwilioSender implements ISmsSender {
  constructor(
    private readonly config: TwilioConfig,
    private readonly baseUrl: string = TWILIO_API_URL,
  ) {}

  private get authorization(): string {
    return `Basic ${Buffer.from(`${this.config.accountSid}:${this.config.authToken}`).toString("base64")}`;
  }

  /**
   * Fetches the account itself: 200 means the SID and the token belong
   * together. An account that is not active (suspended, closed) cannot send,
   * so it is refused too. The sender is not checked: Twilio only says
   * whether it may be used when a message is sent.
   */
  verify(): Promise<KeyCheck> {
    return checkKeyOverHttp(
      "Twilio",
      `${this.baseUrl}/2010-04-01/Accounts/${encodeURIComponent(this.config.accountSid)}.json`,
      { Authorization: this.authorization },
      (status, body) => {
        if (status === 401 || status === 403 || status === 404) {
          return keyInvalid("Twilio rejected the Account SID and Auth Token. Copy both from Account Info in the Twilio Console.");
        }
        if (status >= 200 && status < 300) {
          const state = typeof body?.status === "string" ? body.status : "active";
          return state === "active" ? KEY_VALID : keyInvalid(`This Twilio account is ${state}: it cannot send messages.`);
        }
        return null;
      },
    );
  }

  async send(options: SendSmsOptions): Promise<SendSmsResult> {
    const form = new URLSearchParams({ To: options.to, Body: options.text });
    // Twilio takes a Messaging Service SID in its own parameter; a number or a sender name goes in From.
    if (/^MG[0-9a-fA-F]{32}$/.test(this.config.from)) form.set("MessagingServiceSid", this.config.from);
    else form.set("From", this.config.from);
    if (options.statusCallback) form.set("StatusCallback", options.statusCallback);

    let res: Response;
    try {
      res = await fetch(
        `${this.baseUrl}/2010-04-01/Accounts/${encodeURIComponent(this.config.accountSid)}/Messages.json`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
            "User-Agent": "Senlo",
            Authorization: this.authorization,
          },
          body: form.toString(),
          signal: AbortSignal.timeout(TWILIO_TIMEOUT_MS),
        },
      );
    } catch (e: any) {
      // No answer: the message may or may not have been accepted. Worth another try.
      return { success: false, error: `Could not reach Twilio: ${e?.message || "network error"}`, permanent: false };
    }

    const body: any = await res.json().catch(() => null);
    if (!res.ok) {
      const block = twilioBlock(body?.code);
      return {
        success: false,
        error: twilioError(body, res.status),
        permanent: isPermanentHttpStatus(res.status),
        ...(block ? { block } : {}),
        raw: kept(body),
      };
    }

    // A 2xx with a failed status: Twilio took the request and refused the message.
    const status = twilioStatus(body?.status) ?? "SENT";
    if (status === "FAILED" || status === "PENDING") {
      const block = twilioBlock(body?.error_code);
      return {
        success: false,
        error: body?.error_message || `Twilio marked the message ${body?.status}${body?.error_code ? ` (${body.error_code})` : ""}`,
        permanent: true,
        ...(block ? { block } : {}),
        raw: kept(body),
      };
    }
    const segments = Number(body?.num_segments);
    return {
      success: true,
      messageId: typeof body?.sid === "string" ? body.sid : "",
      status,
      // "0" at first for a Messaging Service: not known yet.
      segments: Number.isInteger(segments) && segments > 0 ? segments : null,
      raw: kept(body),
    };
  }
}
