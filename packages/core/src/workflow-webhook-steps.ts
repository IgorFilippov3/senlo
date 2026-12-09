// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { isDiscordWebhookUrl } from "./workflow-discord";
import { isSlackWebhookUrl } from "./workflow-slack";
import { isTeamsWebhookUrl } from "./workflow-teams";
import { isTelegramBotToken } from "./workflow-telegram";

/**
 * Steps that post to a team chat with a secret in their data: the webhook
 * URL of Slack, Discord and Microsoft Teams, the bot token of Telegram. They
 * share one rule for it: sent in clear (`clearField`) only on its way in,
 * checked, stored sealed (`sealedField`), never returned or exported; a step
 * kept by a save or an import keeps its secret.
 */
export interface SecretStepKind {
  /** The step as named in messages: "Slack message". */
  label: string;
  /** The secret as named in messages: "webhook URL". */
  secretName: string;
  /** The field that carries the secret in clear, on its way in only. */
  clearField: string;
  /** The field that keeps it sealed. */
  sealedField: string;
  isValid: (secret: string) => boolean;
  /** What the secret must be, ending the message that refuses another: "A Slack message's webhook URL <rule>". */
  rule: string;
}

const webhook = (label: string, isValid: (url: string) => boolean, rule: string): SecretStepKind => ({
  label,
  secretName: "webhook URL",
  clearField: "webhookUrl",
  sealedField: "webhookSealed",
  isValid,
  rule,
});

export const SECRET_STEPS: Readonly<Record<string, SecretStepKind>> = {
  send_slack: webhook("Slack message", isSlackWebhookUrl, "must start with https://hooks.slack.com/"),
  send_discord: webhook("Discord message", isDiscordWebhookUrl, "must start with https://discord.com/api/webhooks/"),
  send_teams: webhook(
    "Teams message",
    isTeamsWebhookUrl,
    "must be a Teams workflow's URL (https://….environment.api.powerplatform.com/powerautomate/…)",
  ),
  send_telegram: {
    label: "Telegram message",
    secretName: "bot token",
    clearField: "botToken",
    sealedField: "botTokenSealed",
    isValid: isTelegramBotToken,
    rule: "must look like 123456789:AA… (the token @BotFather gives)",
  },
};

/** The secret step kind of a node type, or null for any other step. */
export function secretStepOf(type: string): SecretStepKind | null {
  return Object.prototype.hasOwnProperty.call(SECRET_STEPS, type) ? SECRET_STEPS[type] : null;
}
