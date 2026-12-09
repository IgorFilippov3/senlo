// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { valueAt } from "./workflow-conditions";

/**
 * The Discord message step (`send_discord`): its data shape, checks and
 * text. Isomorphic: the builder shows the same messages the engine and the
 * service act on.
 *
 * It posts to an incoming webhook of a channel in the user's own Discord
 * server: a message to their team, not to the contact. An outward step like
 * the Slack one: no provider, no blocks, no quota.
 *
 * Facts from Discord's docs (docs.discord.com, checked 2026-12-09): Execute
 * Webhook is `POST /webhooks/{id}/{token}` with `content` up to 2000
 * characters; without `?wait=true` the answer is 204 and a message that was
 * not saved is not an error; `allowed_mentions` decides which mentions
 * notify (`parse` may hold "everyone" next to `users` and `roles` lists).
 */

/** Characters Discord takes in a message's `content`: the text's limit before and after merge tags are filled. */
export const DISCORD_TEXT_LIMIT = 2000;
/** Milliseconds the step waits for Discord's answer. */
export const DISCORD_TIMEOUT_MS = 10_000;
/** Discord takes at most this many ids in `allowed_mentions.users` and `.roles`. */
const DISCORD_MENTION_IDS_LIMIT = 100;

export interface DiscordStepData {
  /** A new webhook URL, in clear: only on its way in, never stored. */
  webhookUrl?: string;
  /** The stored webhook URL, sealed like the Slack step's: whoever has it can post to the channel. */
  webhookSealed?: string;
  /** The message, in Discord's markdown, with merge tags (`{{contact.email}}`, `{{event.plan}}`). */
  text?: string;
  onError?: "fail" | "continue";
}

/**
 * The hosts Discord hands webhook URLs out on. Not listed in Discord's docs
 * (the URL comes from "Copy Webhook URL" in a channel's integrations); the
 * old `discordapp.com` and the test clients' hosts still serve the API.
 */
const DISCORD_WEBHOOK_HOSTS = new Set(["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"]);
const DISCORD_WEBHOOK_PATH = /^\/api(?:\/v\d+)?\/webhooks\/\d+\/[A-Za-z0-9_-]+\/?$/;

/** Whether `url` is an incoming webhook of Discord: https, on Discord's host, `/api/webhooks/<id>/<token>`. */
export function isDiscordWebhookUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    DISCORD_WEBHOOK_HOSTS.has(parsed.hostname) &&
    parsed.port === "" &&
    DISCORD_WEBHOOK_PATH.test(parsed.pathname)
  );
}

/**
 * The URL the step posts to: the webhook's own, with `wait=true`, so Discord
 * answers only once the message is saved (and refuses one it could not
 * save). A `thread_id` the user put in the URL is kept.
 */
export function discordExecuteUrl(webhookUrl: string): string {
  const url = new URL(webhookUrl.trim());
  url.searchParams.set("wait", "true");
  return url.toString();
}

/** What is wrong with a Discord message step's data, as messages for the user; empty when it can run. */
export function validateDiscordStep(data: unknown): string[] {
  const d = (data ?? {}) as DiscordStepData;
  const problems: string[] = [];
  const typed = typeof d.webhookUrl === "string" && d.webhookUrl.trim() !== "";
  if (typed) {
    if (!isDiscordWebhookUrl(d.webhookUrl!)) {
      problems.push("A Discord message's webhook URL must start with https://discord.com/api/webhooks/.");
    }
  } else if (typeof d.webhookSealed !== "string" || d.webhookSealed === "") {
    // Also an imported step: an export never carries the URL.
    problems.push("A Discord message has no webhook URL; enter it.");
  }
  if (typeof d.text !== "string" || d.text.trim() === "") {
    problems.push("A Discord message has no text.");
  } else if (d.text.length > DISCORD_TEXT_LIMIT) {
    problems.push(`A Discord message's text must be at most ${DISCORD_TEXT_LIMIT} characters.`);
  }
  return problems;
}

/**
 * A value as Discord shows it literally, as far as links go: `[` and `]`
 * would let a value from an event write a masked link (`[label](url)`), and
 * a trailing `\` would escape the author's next character. Other markdown in
 * a value (`*`, `_`) is left alone: escaping it would also put backslashes
 * into URLs, which Discord does not strip there. Mentions in a value are
 * handled by `discordAllowedMentions`, not here.
 */
export function escapeDiscordText(value: string): string {
  return value.replace(/[\\[\]]/g, (c) => `\\${c}`);
}

/**
 * The message with its `{{path}}` merge tags filled from `data`
 * (`contact.*`, `event.*`, `steps.*`). The author's own text is left as
 * written; filled values are escaped. A missing value is empty; an object is
 * written as JSON. Discord refuses more than 2000 characters, so a text that
 * filled past it is cut and ends with "…".
 */
export function fillDiscordText(template: string, data: Record<string, unknown>): string {
  const filled = template.replace(/\{\{([^{}]*)\}\}/g, (_tag, path: string) => {
    const value = valueAt(data, path.trim());
    if (value === undefined || value === null) return "";
    return escapeDiscordText(typeof value === "object" ? JSON.stringify(value) : String(value));
  });
  return filled.length > DISCORD_TEXT_LIMIT ? `${filled.slice(0, DISCORD_TEXT_LIMIT - 1)}…` : filled;
}

export interface DiscordAllowedMentions {
  parse: Array<"everyone">;
  users: string[];
  roles: string[];
}

/**
 * Who the message may notify: only what the author wrote in the step's
 * text (`@everyone` or `@here`, `<@user id>`, `<@&role id>`), never what a
 * filled value brings in. A value may still show `@here` or `<@id>`; it
 * notifies only someone the author's own text already does.
 */
export function discordAllowedMentions(template: string): DiscordAllowedMentions {
  // Merge tags are not the author's words: a mention inside one does not count.
  const own = template.replace(/\{\{[^{}]*\}\}/g, " ");
  const ids = (pattern: RegExp) => [...new Set([...own.matchAll(pattern)].map((m) => m[1]))].slice(0, DISCORD_MENTION_IDS_LIMIT);
  return {
    parse: /@(?:everyone|here)\b/.test(own) ? ["everyone"] : [],
    users: ids(/<@!?(\d+)>/g),
    roles: ids(/<@&(\d+)>/g),
  };
}
