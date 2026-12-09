// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { valueAt } from "./workflow-conditions";

/**
 * The Telegram message step (`send_telegram`): its data shape, checks and
 * text. Isomorphic: the builder shows the same messages the engine and the
 * service act on.
 *
 * It sends through the user's own bot to a group, supergroup or channel of
 * their team: a team alert, not a message to the contact (a contact would
 * have to start the bot first). An outward step like the Slack one: no
 * provider, no blocks, no quota. The bot token is a secret and lives in the
 * step, sealed (decided with Ihor 2026-12-09); the chat id is not secret.
 *
 * Facts from the Bot API docs (core.telegram.org, checked 2026-12-09):
 * `POST https://api.telegram.org/bot<token>/sendMessage` with `chat_id`
 * (an integer, or `@username` of a public supergroup or channel) and `text`
 * of 1-4096 characters after entity parsing. With `parse_mode: "HTML"` the
 * tags b/strong, i/em, u/ins, s/strike/del, tg-spoiler, a href, code, pre,
 * blockquote work, and every `<`, `>`, `&` that is not markup must be
 * written `&lt;`, `&gt;`, `&amp;` (named entities: those and `&quot;`). An
 * error answer is `{ ok: false, error_code, description, parameters? }`;
 * `parameters.retry_after` on flood control, `parameters.migrate_to_chat_id`
 * when a group became a supergroup. Limits (Bots FAQ): about one message a
 * second per chat, 20 a minute per group.
 */

/** Characters Telegram shows in one message; the text's limit before merge tags are filled. */
export const TELEGRAM_TEXT_LIMIT = 4096;
/** Milliseconds the step waits for Telegram's answer. */
export const TELEGRAM_TIMEOUT_MS = 10_000;

export interface TelegramStepData {
  /** A new bot token, in clear: only on its way in, never stored. */
  botToken?: string;
  /** The stored bot token, sealed like the Slack step's webhook URL: whoever has it controls the bot. */
  botTokenSealed?: string;
  /** The chat: its numeric id (`-1001234567890`) or a public chat's `@username`. Not a secret. */
  chatId?: string;
  /** The message, in Telegram's HTML (`<b>`, `<a href>`), with merge tags. */
  text?: string;
  onError?: "fail" | "continue";
}

/** Whether `token` looks like a bot token from @BotFather: `<bot id>:<secret>`. */
export function isTelegramBotToken(token: string): boolean {
  return /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/.test(token.trim());
}

/** Whether `chatId` is a chat's numeric id or a public chat's `@username`. */
export function isTelegramChatId(chatId: string): boolean {
  const id = chatId.trim();
  return /^-?\d{1,20}$/.test(id) || /^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(id);
}

/** The `chat_id` as the API takes it: a number for a numeric id, the `@username` as text. */
export function telegramChatIdParam(chatId: string): number | string {
  const id = chatId.trim();
  return /^-?\d+$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : id;
}

/** The URL the step posts to. It carries the token: never log it or show it. */
export function telegramSendMessageUrl(botToken: string): string {
  return `https://api.telegram.org/bot${botToken.trim()}/sendMessage`;
}

/** What is wrong with a Telegram message step's data, as messages for the user; empty when it can run. */
export function validateTelegramStep(data: unknown): string[] {
  const d = (data ?? {}) as TelegramStepData;
  const problems: string[] = [];
  const typed = typeof d.botToken === "string" && d.botToken.trim() !== "";
  if (typed) {
    if (!isTelegramBotToken(d.botToken!)) {
      problems.push("A Telegram message's bot token must look like 123456789:AA… (the token @BotFather gives).");
    }
  } else if (typeof d.botTokenSealed !== "string" || d.botTokenSealed === "") {
    // Also an imported step: an export never carries the token.
    problems.push("A Telegram message has no bot token; enter it.");
  }
  if (typeof d.chatId !== "string" || d.chatId.trim() === "") {
    problems.push("A Telegram message has no chat id.");
  } else if (!isTelegramChatId(d.chatId)) {
    problems.push("A Telegram message's chat id must be a number (like -1001234567890) or a public chat's @username.");
  }
  if (typeof d.text !== "string" || d.text.trim() === "") {
    problems.push("A Telegram message has no text.");
  } else if (d.text.length > TELEGRAM_TEXT_LIMIT) {
    problems.push(`A Telegram message's text must be at most ${TELEGRAM_TEXT_LIMIT} characters.`);
  }
  return problems;
}

/**
 * A value as Telegram shows it literally: `<`, `>` and `&` are its HTML
 * markup, and `"` closes an attribute, so a value from an event can neither
 * add a tag or a link nor break the author's.
 */
export function escapeTelegramHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * The message with its `{{path}}` merge tags filled from `data`. The
 * author's own HTML is left as written (their tags and links work); filled
 * values are escaped. A missing value is empty; an object is written as
 * JSON. Not cut: Telegram's limit counts the text after its tags are
 * parsed, and cutting the HTML could break a tag; a message too long is
 * refused by Telegram and fails the step with its reason.
 */
export function fillTelegramText(template: string, data: Record<string, unknown>): string {
  return template.replace(/\{\{([^{}]*)\}\}/g, (_tag, path: string) => {
    const value = valueAt(data, path.trim());
    if (value === undefined || value === null) return "";
    return escapeTelegramHtml(typeof value === "object" ? JSON.stringify(value) : String(value));
  });
}
