// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { isDiscordWebhookUrl } from "./workflow-discord";
import { isSlackWebhookUrl } from "./workflow-slack";
import { isTeamsWebhookUrl } from "./workflow-teams";

/**
 * Steps that post to a team chat through an incoming webhook (Slack,
 * Discord, Microsoft Teams). They share one rule for their URL: it is a secret, sent in clear
 * as `webhookUrl` only on its way in, checked against the chat's own hosts,
 * stored sealed as `webhookSealed`, never returned or exported; a step kept
 * by a save or an import keeps its URL.
 */
export interface WebhookStepKind {
  /** The step as named in messages: "Slack message". */
  label: string;
  isWebhookUrl: (url: string) => boolean;
  /** What the URL must be, ending the message that refuses another: "A Slack message's webhook URL <urlRule>". */
  urlRule: string;
}

export const WEBHOOK_STEPS: Readonly<Record<string, WebhookStepKind>> = {
  send_slack: { label: "Slack message", isWebhookUrl: isSlackWebhookUrl, urlRule: "must start with https://hooks.slack.com/" },
  send_discord: {
    label: "Discord message",
    isWebhookUrl: isDiscordWebhookUrl,
    urlRule: "must start with https://discord.com/api/webhooks/",
  },
  send_teams: {
    label: "Teams message",
    isWebhookUrl: isTeamsWebhookUrl,
    urlRule: "must be a Teams workflow's URL (https://….environment.api.powerplatform.com/powerautomate/…)",
  },
};

/** The webhook step kind of a node type, or null for any other step. */
export function webhookStepOf(type: string): WebhookStepKind | null {
  return Object.prototype.hasOwnProperty.call(WEBHOOK_STEPS, type) ? WEBHOOK_STEPS[type] : null;
}
