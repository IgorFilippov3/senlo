// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { valueAt } from "./workflow-conditions";

/**
 * The Microsoft Teams message step (`send_teams`): its data shape, checks
 * and the card it posts. Isomorphic: the builder shows the same messages the
 * engine and the service act on.
 *
 * It posts to a webhook made in Teams' Workflows app (Power Automate): a
 * message to a channel of the user's team, not to the contact. An outward
 * step like Slack's and Discord's: no provider, no blocks, no quota.
 *
 * Facts from Microsoft's docs (checked 2026-12-09): Office 365 connector
 * webhooks were switched off in May 2026; a channel's webhook now comes from
 * the Workflows template "Post to a channel when a webhook request is
 * received", whose trigger takes `{ type: "message", attachments: [ {
 * contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null,
 * content: <card> } ] }`. Only the template's unauthenticated variant
 * ("Anyone") takes a plain POST; the "specific users" and "users in my
 * tenant" variants want an OAuth token. A TextBlock takes a subset of
 * markdown (bold, italic, lists, `[title](url)`); HTML is ignored. A post
 * over about 28 KB is refused. Trigger URLs live on
 * `*.environment.api.powerplatform.com` since the move off
 * `logic.azure.com` (which stopped working on 2025-11-30).
 */

/** Characters the message text may have before merge tags are filled. */
export const TEAMS_TEXT_LIMIT = 4000;
/**
 * Characters the text may have once filled. Teams refuses a post over about
 * 28 KB; 8000 characters of three UTF-8 bytes each stay under it with the
 * card around them.
 */
export const TEAMS_FILLED_TEXT_LIMIT = 8000;
/** Milliseconds the step waits for the workflow's answer. */
export const TEAMS_TIMEOUT_MS = 10_000;

export interface TeamsStepData {
  /** A new webhook URL, in clear: only on its way in, never stored. */
  webhookUrl?: string;
  /** The stored webhook URL, sealed like the Slack step's: its `sig` lets anyone post to the channel. */
  webhookSealed?: string;
  /** The message, in Adaptive Cards markdown, with merge tags (`{{contact.email}}`, `{{event.plan}}`). */
  text?: string;
  onError?: "fail" | "continue";
}

const TEAMS_WEBHOOK_HOST_SUFFIX = ".environment.api.powerplatform.com";

/**
 * Whether `url` is the trigger URL of a Teams workflow: https, on Power
 * Platform's environment host, the `/powerautomate/automations/direct/…`
 * path of a workflow, with its `sig`.
 */
export function isTeamsWebhookUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.port === "" &&
    parsed.hostname.endsWith(TEAMS_WEBHOOK_HOST_SUFFIX) &&
    parsed.hostname.length > TEAMS_WEBHOOK_HOST_SUFFIX.length &&
    parsed.pathname.startsWith("/powerautomate/automations/direct/") &&
    parsed.pathname.includes("/workflows/") &&
    (parsed.searchParams.get("sig") ?? "") !== ""
  );
}

/** What is wrong with a Teams message step's data, as messages for the user; empty when it can run. */
export function validateTeamsStep(data: unknown): string[] {
  const d = (data ?? {}) as TeamsStepData;
  const problems: string[] = [];
  const typed = typeof d.webhookUrl === "string" && d.webhookUrl.trim() !== "";
  if (typed) {
    if (!isTeamsWebhookUrl(d.webhookUrl!)) {
      problems.push(
        "A Teams message's webhook URL must be a Teams workflow's URL (https://….environment.api.powerplatform.com/powerautomate/…).",
      );
    }
  } else if (typeof d.webhookSealed !== "string" || d.webhookSealed === "") {
    // Also an imported step: an export never carries the URL.
    problems.push("A Teams message has no webhook URL; enter it.");
  }
  if (typeof d.text !== "string" || d.text.trim() === "") {
    problems.push("A Teams message has no text.");
  } else if (d.text.length > TEAMS_TEXT_LIMIT) {
    problems.push(`A Teams message's text must be at most ${TEAMS_TEXT_LIMIT} characters.`);
  }
  return problems;
}

/**
 * A value as Teams shows it literally, as far as links go: `[` and `]` would
 * let a value from an event write a markdown link, and a trailing `\` would
 * escape the author's next character. As with Discord, other markdown in a
 * value is left alone, so URLs in values stay whole.
 */
export function escapeTeamsText(value: string): string {
  return value.replace(/[\\[\]]/g, (c) => `\\${c}`);
}

/**
 * The message with its `{{path}}` merge tags filled from `data`, filled
 * values escaped, the author's markdown left as written. A TextBlock joins
 * lines that are not separated by a blank one, so every line break becomes
 * one. A text that filled past `TEAMS_FILLED_TEXT_LIMIT` is cut with "…".
 */
export function fillTeamsText(template: string, data: Record<string, unknown>): string {
  const filled = template
    .replace(/\{\{([^{}]*)\}\}/g, (_tag, path: string) => {
      const value = valueAt(data, path.trim());
      if (value === undefined || value === null) return "";
      return escapeTeamsText(typeof value === "object" ? JSON.stringify(value) : String(value));
    })
    .replace(/\r\n?/g, "\n")
    .replace(/\n+/g, "\n\n");
  return filled.length > TEAMS_FILLED_TEXT_LIMIT ? `${filled.slice(0, TEAMS_FILLED_TEXT_LIMIT - 1)}…` : filled;
}

/** The body the workflow's trigger takes: one Adaptive Card with the text in a wrapping TextBlock. */
export function teamsMessageBody(text: string): Record<string, unknown> {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.2",
          body: [{ type: "TextBlock", text, wrap: true }],
        },
      },
    ],
  };
}
