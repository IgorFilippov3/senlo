// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { IMailer, KeyCheck, SendMailOptions, SendMailResult } from "../../ports";
import { SmtpMailer } from "./smtpMailer";

/** Teneo's relay: one host, port 587, STARTTLS required. */
export const TENEO_SMTP_HOST = "tlsrelay.teneo.be";
export const TENEO_SMTP_PORT = 587;

export interface TeneoConfig {
  /** The full login of a relay account, including the part after the @. */
  username: string;
  password: string;
}

/**
 * Teneo is an SMTP relay, so this is the SMTP adapter with the server
 * settings filled in: the user enters a relay account's login and nothing
 * else. Tags travel as X-Senlo-* headers, as with any SMTP provider. No
 * outbound policy: the host is a constant, not an address a user typed.
 */
export class TeneoMailer implements IMailer {
  private readonly smtp: SmtpMailer;

  constructor(config: TeneoConfig) {
    this.smtp = new SmtpMailer({
      host: TENEO_SMTP_HOST,
      port: TENEO_SMTP_PORT,
      encryption: "starttls",
      username: config.username,
      password: config.password,
    });
  }

  verify(): Promise<KeyCheck> {
    return this.smtp.verify();
  }

  send(options: SendMailOptions): Promise<SendMailResult> {
    return this.smtp.send(options);
  }
}
