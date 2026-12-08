// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { EmailProvider } from "../../domain";
import type { ISmsSender } from "../../ports";
import { channelOfProvider } from "../../provider-channels";
import { SealedConfigError } from "../../secrets";
import { TwilioSender } from "./twilioSender";

export * from "./twilioSender";
export * from "./twilioWebhook";
export * from "./smsStatusService";

/** The sender for an SMS provider, as `MailerFactory` is for an email one. */
export class SmsSenderFactory {
  static create(provider: Pick<EmailProvider, "id" | "type" | "config" | "channel" | "configUnreadable">): ISmsSender {
    if (provider.configUnreadable) {
      throw new SealedConfigError(`SMS provider ${provider.id}`);
    }
    if (channelOfProvider(provider) !== "sms") {
      throw new Error(`Provider ${provider.id} (${provider.type}) sends email, not SMS`);
    }
    switch (provider.type) {
      case "TWILIO": {
        const { accountSid, authToken, from } = provider.config || {};
        if (!accountSid || !authToken || !from) {
          throw new Error("Twilio Account SID, Auth Token and sender are required in provider config");
        }
        return new TwilioSender({ accountSid, authToken, from });
      }
      default:
        throw new Error(`Unsupported SMS provider type: ${provider.type}`);
    }
  }
}
