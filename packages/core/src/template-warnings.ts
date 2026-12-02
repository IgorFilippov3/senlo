// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * What a design document probably gets wrong, though it is valid: warnings
 * for an agent (API v1 `warnings`), never errors. Pure and isomorphic.
 *
 * - Variants without a fallback: two or more rows or blocks shown when the
 *   same variable `equals` different values, and nothing for any other
 *   value (no `not_equals` / `is_not_set` on it). A recipient whose value is
 *   not one of them gets none of those parts.
 * - A button that links to a site's bare home page (`https://host`): usually
 *   a placeholder for the page the action needs.
 */

interface LooseCondition {
  variable?: unknown;
  operator?: unknown;
  value?: unknown;
}

interface ConditionUse {
  /** `row "r-1"` or `block "b-2"`. */
  label: string;
  operator: string;
  value: unknown;
}

const BARE_HOME = /^https?:\/\/[^/?#{}\s]+\/?$/i;

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function quoteList(values: string[]): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`;
}

/** Warnings for a design document; `[]` for anything that is not one. */
export function templateDesignWarnings(design: unknown): string[] {
  const doc = asRecord(design);
  if (!doc) return [];

  const conditions = new Map<string, ConditionUse[]>();
  const buttons: Array<{ id: string; text: string; href: string }> = [];

  const noteCondition = (raw: unknown, label: string) => {
    const c = asRecord(raw) as LooseCondition | null;
    if (!c || typeof c.variable !== "string" || typeof c.operator !== "string") return;
    const variable = c.variable.trim();
    if (!variable) return;
    const uses = conditions.get(variable) ?? [];
    uses.push({ label, operator: c.operator, value: c.value });
    conditions.set(variable, uses);
  };

  for (const rawRow of asArray(doc.rows)) {
    const row = asRecord(rawRow);
    if (!row) continue;
    noteCondition(row.condition, `row "${String(row.id)}"`);
    for (const rawColumn of asArray(row.columns)) {
      for (const rawBlock of asArray(asRecord(rawColumn)?.blocks)) {
        const block = asRecord(rawBlock);
        if (!block) continue;
        noteCondition(block.condition, `block "${String(block.id)}"`);
        const data = asRecord(block.data);
        if (block.type === "button" && data && typeof data.href === "string" && BARE_HOME.test(data.href.trim())) {
          buttons.push({ id: String(block.id), text: typeof data.text === "string" ? data.text : "", href: data.href.trim() });
        }
      }
    }
  }

  const warnings: string[] = [];

  for (const [variable, uses] of conditions) {
    const variants = uses.filter((u) => u.operator === "equals");
    const values = new Set(variants.map((u) => JSON.stringify(u.value)));
    if (values.size < 2) continue;
    if (uses.some((u) => u.operator === "not_equals" || u.operator === "is_not_set")) continue;
    warnings.push(
      `${quoteList(variants.map((u) => u.label))} show only when {{${variable}}} equals ${quoteList(
        [...values],
      )}. For any other value, or none, the email has none of them. Add content for the other cases (a row with is_not_set or not_equals, or text without a condition), or make sure the code only ever sends these values.`,
    );
  }

  for (const b of buttons) {
    warnings.push(
      `Button "${b.id}"${b.text ? ` ("${b.text}")` : ""} links to ${b.href}, the site's home page. If the action has its own page (sign in, billing, reset), link there or to a {{variable}} the code sends; ask the user if you do not know the URL.`,
    );
  }

  return warnings;
}
