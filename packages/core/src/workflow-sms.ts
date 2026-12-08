// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { valueAt } from "./workflow-conditions";

/**
 * The SMS step (`send_sms`): its data shape, checks, text and the count of
 * message parts. Isomorphic: the builder shows the same messages and the
 * same count the engine and the service act on.
 *
 * It sends to the contact's phone through the workspace's SMS provider, so
 * it is a step to the contact. The text lives in the step itself, with
 * merge tags; there is no SMS template.
 */

/** Characters a message may have, before and after merge tags are filled (Twilio's limit for `Body`). */
export const SMS_TEXT_LIMIT = 1600;

export interface SmsStepData {
  /** The message, with merge tags (`{{contact.first_name}}`, `{{event.code}}`). Plain text: no formatting. */
  text?: string;
  onError?: "fail" | "continue";
}

/** What is wrong with an SMS step's data, as messages for the user; empty when it can run. */
export function validateSmsStep(data: unknown): string[] {
  const d = (data ?? {}) as SmsStepData;
  if (typeof d.text !== "string" || d.text.trim() === "") return ["An SMS step has no text."];
  if (d.text.length > SMS_TEXT_LIMIT) return [`An SMS step's text must be at most ${SMS_TEXT_LIMIT} characters.`];
  return [];
}

/**
 * The message with its `{{path}}` merge tags filled from `data`
 * (`contact.*`, `event.*`, `steps.*`, and the contact's attributes at the
 * top level). Plain text, so nothing is escaped. A missing value is empty;
 * an object is written as JSON.
 */
export function fillSmsText(template: string, data: Record<string, unknown>): string {
  return template.replace(/\{\{([^{}]*)\}\}/g, (_tag, path: string) => {
    const value = valueAt(data, path.trim());
    if (value === undefined || value === null) return "";
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  });
}

// GSM 03.38, the 7-bit default alphabet: what fits 160 characters in one SMS.
const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
// Its extension table: each takes two of the 160 (an escape and the character).
const GSM_EXTENDED = "\f^{}\\[~]|€";
const GSM_BASIC_SET = new Set(GSM_BASIC);
const GSM_EXTENDED_SET = new Set(GSM_EXTENDED);

export interface SmsSize {
  /**
   * `GSM-7`: every character is in the GSM alphabet. `UCS-2`: at least one
   * is not (Cyrillic, an emoji, a curly quote), and the whole message is
   * sent in 16-bit units, which more than halves what fits.
   */
  encoding: "GSM-7" | "UCS-2";
  /** Units the text takes in that encoding: an extended GSM character is 2, an emoji in UCS-2 is 2. */
  units: number;
  /** Messages it is sent and billed as. 0 for an empty text. */
  segments: number;
  /** Units one part holds at this length: 160 / 70 alone, 153 / 67 in a longer message. */
  perSegment: number;
  /** The first characters that forced UCS-2, to point at (at most 5, each once). */
  nonGsm: string[];
}

/**
 * How an SMS text is sent: its encoding and how many parts it is billed as.
 * One part is 160 GSM-7 units or 70 UCS-2 units; a longer message is cut
 * into parts of 153 or 67, each carrying a header that joins them.
 *
 * For the step's own text this is an estimate: merge tags are filled at
 * send time, and a filled value can be longer or bring a non-GSM character.
 */
export function smsSize(text: string): SmsSize {
  const nonGsm: string[] = [];
  let gsmUnits = 0;
  for (const ch of text) {
    if (GSM_BASIC_SET.has(ch)) gsmUnits += 1;
    else if (GSM_EXTENDED_SET.has(ch)) gsmUnits += 2;
    else if (nonGsm.length < 5 && !nonGsm.includes(ch)) nonGsm.push(ch);
  }
  const ucs2 = [...text].some((ch) => !GSM_BASIC_SET.has(ch) && !GSM_EXTENDED_SET.has(ch));
  if (!ucs2) {
    const single = gsmUnits <= 160;
    return {
      encoding: "GSM-7",
      units: gsmUnits,
      segments: gsmUnits === 0 ? 0 : single ? 1 : Math.ceil(gsmUnits / 153),
      perSegment: single ? 160 : 153,
      nonGsm: [],
    };
  }
  // UTF-16 code units: what `length` counts, and what UCS-2 parts are measured in.
  const units = text.length;
  const single = units <= 70;
  return {
    encoding: "UCS-2",
    units,
    segments: single ? 1 : Math.ceil(units / 67),
    perSegment: single ? 70 : 67,
    nonGsm,
  };
}
