// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { isDiscordWebhookUrl } from "./workflow-discord";
import { isSlackWebhookUrl } from "./workflow-slack";

/**
 * Steps that post to a team chat through an incoming webhook (Slack,
 * Discord). They share one rule for their URL: it is a secret, sent in clear
 * as `webhookUrl` only on its way in, checked against the chat's own hosts,
 * stored sealed as `webhookSealed`, never returned or exported; a step kept
 * by a save or an import keeps its URL.
 */
export interface WebhookStepKind {
  /** The step as named in messages: "Slack message". */
  label: string;
  isWebhookUrl: (url: string) => boolean;
  /** What the URL must start with, for the message that refuses another. */
  urlPrefix: string;
}

export const WEBHOOK_STEPS: Readonly<Record<string, WebhookStepKind>> = {
  send_slack: { label: "Slack message", isWebhookUrl: isSlackWebhookUrl, urlPrefix: "https://hooks.slack.com/" },
  send_discord: {
    label: "Discord message",
    isWebhookUrl: isDiscordWebhookUrl,
    urlPrefix: "https://discord.com/api/webhooks/",
  },
};

/** The webhook step kind of a node type, or null for any other step. */
export function webhookStepOf(type: string): WebhookStepKind | null {
  return Object.prototype.hasOwnProperty.call(WEBHOOK_STEPS, type) ? WEBHOOK_STEPS[type] : null;
}
