// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { MessageLog } from "../../domain";
import { consoleLogger, type Logger } from "../../logger";
import type { IEmailProviderRepository, IMessageLogRepository, IPhoneSuppressionRepository } from "../../ports";
import { TWILIO_LOG_PARAM, TWILIO_WEBHOOK_PATH, isTwilioSignature } from "./twilioWebhook";
import { twilioBlock, twilioStatus } from "./twilioSender";

export type SmsStatusResult =
  /** Verified; `changed` says whether the row's status moved. */
  | { status: "processed"; log: MessageLog; changed: boolean }
  /** Nothing to do; answered 200 so the provider does not try again. */
  | { status: "ignored"; reason: string }
  /** Not authenticated, or not readable. */
  | { status: "rejected"; reason: "invalid_payload" | "secret_not_configured" | "invalid_signature" };

/** What is kept of a status callback on the log row: no phone numbers, no text. */
const KEPT = ["MessageSid", "MessageStatus", "ErrorCode", "ErrorMessage", "RawDlrDoneDate", "MessagingServiceSid"];

/**
 * A provider's reports on what became of an SMS (Twilio's status callbacks):
 * the message log row moves to DELIVERED or FAILED. The email counterpart is
 * `WebhookService`, which works on campaigns and their statistics; an SMS
 * has neither.
 *
 * The URL names the log row, the row names the provider, and the provider's
 * Auth Token checks the request; nothing else in the request is read before
 * that check passes.
 */
export class SmsStatusService {
  constructor(
    private readonly repos: {
      /** Null on a host without the message log: every callback is ignored. */
      messageLogs: Pick<IMessageLogRepository, "findById" | "record"> | null;
      providers: Pick<IEmailProviderRepository, "findById">;
      /** Where a number the provider refuses for good is blocked; without it none is. */
      suppressions?: Pick<IPhoneSuppressionRepository, "add">;
    },
    /** The app's own URL: what the callback URL was built from at the send. */
    private readonly appUrl: string,
    private readonly logger: Logger = consoleLogger,
  ) {}

  /**
   * `requestUrl` is the URL as this server received it. Behind a proxy or a
   * tunnel that is not the URL Twilio signed, so the signature is also tried
   * against the same path and query on the app's own URL.
   */
  async handleTwilio(rawBody: string, headers: Record<string, string>, requestUrl: string): Promise<SmsStatusResult> {
    if (!this.repos.messageLogs) return { status: "ignored", reason: "not_set_up" };

    let url: URL;
    try {
      url = new URL(requestUrl);
    } catch {
      return { status: "rejected", reason: "invalid_payload" };
    }
    const logId = Number(url.searchParams.get(TWILIO_LOG_PARAM));
    const params = [...new URLSearchParams(rawBody)];
    const fields = new Map(params);
    const sid = fields.get("MessageSid") ?? fields.get("SmsSid");
    if (!Number.isInteger(logId) || logId <= 0 || !sid) {
      this.logger.warn("Twilio status callback without a message", { hasLog: logId > 0, hasSid: !!sid });
      return { status: "rejected", reason: "invalid_payload" };
    }

    const log = await this.repos.messageLogs.findById(logId);
    if (!log) return { status: "ignored", reason: "unknown_message" };
    const provider = log.providerId ? await this.repos.providers.findById(log.providerId) : null;
    if (!provider || provider.type !== "TWILIO") return { status: "ignored", reason: "no_provider" };
    const authToken = provider.config?.authToken;
    if (provider.configUnreadable || typeof authToken !== "string" || authToken === "") {
      this.logger.error("Twilio status callback: the provider's Auth Token cannot be read", { providerId: provider.id });
      return { status: "rejected", reason: "secret_not_configured" };
    }

    const signature = lowerCaseKeys(headers)["x-twilio-signature"] ?? "";
    const candidates = new Set([requestUrl, this.signedUrl(url)]);
    let verified = false;
    for (const candidate of candidates) {
      if (candidate && (await isTwilioSignature(authToken, candidate, params, signature))) {
        verified = true;
        break;
      }
    }
    if (!verified) {
      this.logger.warn("Twilio status callback: signature mismatch", { messageLogId: log.id, providerId: provider.id });
      return { status: "rejected", reason: "invalid_signature" };
    }

    // The row is another message's: a signed callback for the wrong URL.
    if (log.providerMessageId && log.providerMessageId !== sid) return { status: "ignored", reason: "message_mismatch" };

    const next = twilioStatus(fields.get("MessageStatus") ?? fields.get("SmsStatus"));
    if (!next) return { status: "ignored", reason: "untracked_status" };

    const code = fields.get("ErrorCode");
    const detail = fields.get("ErrorMessage");
    const segments = Number(fields.get("NumSegments"));
    const updated = await this.repos.messageLogs.record(log.id, {
      status: next,
      providerMessageId: sid,
      ...(next === "FAILED"
        ? { error: [detail, code ? `Twilio error ${code}` : null].filter(Boolean).join(" · ") || `Twilio: ${fields.get("MessageStatus")}` }
        : {}),
      ...(Number.isInteger(segments) && segments > 0 ? { segments } : {}),
      data: { twilio_event: Object.fromEntries(KEPT.filter((k) => fields.has(k)).map((k) => [k, fields.get(k)])) },
    });
    if (!updated) return { status: "ignored", reason: "unknown_message" };

    // The recipient opted out, or the number is not one: do not text it again.
    const block = next === "FAILED" ? twilioBlock(code) : undefined;
    if (block && this.repos.suppressions) {
      await this.repos.suppressions.add({
        projectId: log.projectId,
        phone: log.recipient,
        reason: block,
        detail: `Twilio error ${code}`,
      });
    }
    return { status: "processed", log: updated, changed: updated.status !== log.status };
  }

  /** The request's path and query on the app's own URL: what was given to Twilio. */
  private signedUrl(received: URL): string | null {
    try {
      return `${new URL(this.appUrl).origin}${TWILIO_WEBHOOK_PATH}${received.search}`;
    } catch {
      return null;
    }
  }
}

function lowerCaseKeys(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
}
