// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { valueAt } from "./workflow-conditions";

/**
 * The Slack message step (`send_slack`): its data shape, checks and text.
 * Isomorphic: the builder shows the same messages the engine and the
 * service act on.
 *
 * It posts to an incoming webhook of the user's own Slack: a message to a
 * channel of their team, not to the contact. So it is an outward step: no
 * provider, no blocks, no quota.
 */

/** Characters the message text may have before merge tags are filled. */
export const SLACK_TEXT_LIMIT = 4000;
/** Milliseconds the step waits for Slack's answer. */
export const SLACK_TIMEOUT_MS = 10_000;

export interface SlackStepData {
  /** A new webhook URL, in clear: only on its way in, never stored. */
  webhookUrl?: string;
  /**
   * The stored webhook URL, sealed with the repositories' `SecretCipher`:
   * whoever has the URL can post to the channel. The builder sends it back
   * unchanged to keep a URL it did not edit.
   */
  webhookSealed?: string;
  /** The message, in Slack's mrkdwn, with merge tags (`{{contact.email}}`, `{{event.plan}}`). */
  text?: string;
  onError?: "fail" | "continue";
}

const SLACK_WEBHOOK_HOSTS = new Set(["hooks.slack.com", "hooks.slack-gov.com"]);

/** Whether `url` is an incoming webhook of Slack: https, on Slack's webhook host, with a path. */
export function isSlackWebhookUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  return parsed.protocol === "https:" && SLACK_WEBHOOK_HOSTS.has(parsed.hostname) && parsed.pathname.length > 1;
}

/** What is wrong with a Slack message step's data, as messages for the user; empty when it can run. */
export function validateSlackStep(data: unknown): string[] {
  const d = (data ?? {}) as SlackStepData;
  const problems: string[] = [];
  const typed = typeof d.webhookUrl === "string" && d.webhookUrl.trim() !== "";
  if (typed) {
    if (!isSlackWebhookUrl(d.webhookUrl!)) {
      problems.push("A Slack message's webhook URL must start with https://hooks.slack.com/.");
    }
  } else if (typeof d.webhookSealed !== "string" || d.webhookSealed === "") {
    // Also an imported step: an export never carries the URL.
    problems.push("A Slack message has no webhook URL; enter it.");
  }
  if (typeof d.text !== "string" || d.text.trim() === "") {
    problems.push("A Slack message has no text.");
  } else if (d.text.length > SLACK_TEXT_LIMIT) {
    problems.push(`A Slack message's text must be at most ${SLACK_TEXT_LIMIT} characters.`);
  }
  return problems;
}

/**
 * A value as Slack shows it literally: `&`, `<` and `>` are Slack's control
 * characters (`<!channel>`, `<https://…|label>`), so a value from an event
 * must not be able to mention a channel or forge a link.
 */
export function escapeSlackText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The message with its `{{path}}` merge tags filled from `data`
 * (`contact.*`, `event.*`, `steps.*`). The author's own text is left as
 * written (their mrkdwn, links and mentions work); filled values are
 * escaped. A missing value is empty; an object is written as JSON.
 */
export function fillSlackText(template: string, data: Record<string, unknown>): string {
  return template.replace(/\{\{([^{}]*)\}\}/g, (_tag, path: string) => {
    const value = valueAt(data, path.trim());
    if (value === undefined || value === null) return "";
    return escapeSlackText(typeof value === "object" ? JSON.stringify(value) : String(value));
  });
}
