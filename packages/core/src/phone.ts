// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/** E.164: a `+`, a country code that does not start with 0, 7 to 15 digits in all. */
export const E164_PATTERN = /^\+[1-9]\d{6,14}$/;

/** What a caller is told when a number is refused. */
export const PHONE_FORMAT_HINT =
  "Use the E.164 format: a + and the country code, 7 to 15 digits (for example +14155552671)";

// What people type between the digits: spaces (plain and no-break), hyphens, dots, parentheses.
const SEPARATORS = /[\s ().-]/g;

/**
 * A phone number as it is stored: E.164, or null when `input` is not one.
 * Separators are dropped (`+1 (415) 555-2671` is `+14155552671`); nothing
 * else is guessed. A number without `+` and a country code is refused: there
 * is no country to assume.
 */
export function normalizePhone(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const compact = input.replace(SEPARATORS, "");
  return E164_PATTERN.test(compact) ? compact : null;
}

/**
 * A `phone` field of a request or a step, read leniently:
 *
 * - absent: `{}`, the stored number stays;
 * - `null` or empty text: `{ phone: null }`, the number is cleared;
 * - a number: `{ phone }` in E.164;
 * - anything else: `{ warning }` and the stored number stays. A bad number
 *   must not cost the caller the rest of the request (the event, the email).
 */
export function readPhoneField(value: unknown): { phone?: string | null; warning?: string } {
  if (value === undefined) return {};
  if (value === null || (typeof value === "string" && value.trim() === "")) return { phone: null };
  const phone = normalizePhone(value);
  if (phone) return { phone };
  return { warning: `phone was not saved. ${PHONE_FORMAT_HINT}.` };
}
