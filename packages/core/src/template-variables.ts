// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { EmailDesignDocument } from "./emailDesign";

/**
 * Merge-tag roots Senlo fills itself: they are never a trigger's variable.
 * `contact` is filled from the send's `data` too (`{{contact.first_name}}`
 * reads `data.first_name` in an API send), so it is handled apart.
 */
const RESERVED_ROOTS = new Set([
  "contact",
  "project",
  "workspace",
  "trigger",
  "campaign",
  "event",
  "steps",
  "unsubscribe_url",
  "unsubscribeUrl",
]);

const TAG = /\{\{(.*?)\}\}/g;

/** What a template shows: the parts a trigger's variables can reach. */
export interface TemplateText {
  subject: string;
  preheader?: string | null;
  designJson: EmailDesignDocument | null;
  /**
   * The stored HTML. Read only for an HTML template (no design, IHO-7): its
   * tags are in the code. A designed template's HTML is rendered from its
   * design, which is read instead.
   */
  html?: string | null;
}

/**
 * The variables a template reads from a send's `data`:
 *
 * - `plain`: roots of `{{name}}` / `{{order.total}}` and of row loops and
 *   display conditions, without Senlo's own roots and loop aliases;
 * - `contact`: attributes read as `{{contact.first_name}}`, which an API
 *   send also fills from `data` (email excluded).
 */
export function templateVariables(template: TemplateText): { plain: Set<string>; contact: Set<string> } {
  const plain = new Set<string>();
  const contact = new Set<string>();
  const aliases = new Set<string>();
  const paths: string[] = [];

  const body = template.designJson ? JSON.stringify(template.designJson) : (template.html ?? "");
  const text = [template.subject, template.preheader ?? "", body].join("\n");
  for (const match of text.matchAll(TAG)) paths.push(match[1]!.trim());

  for (const row of template.designJson?.rows ?? []) {
    if (row.loop) {
      aliases.add(row.loop.alias);
      paths.push(row.loop.variable);
    }
    if (row.condition?.variable) paths.push(row.condition.variable);
    for (const column of row.columns ?? []) {
      for (const block of column.blocks ?? []) {
        const condition = (block as { condition?: { variable?: unknown } }).condition;
        if (typeof condition?.variable === "string") paths.push(condition.variable);
      }
    }
  }

  for (const path of paths) {
    const [root, second] = path.split(".").map((p) => p.trim());
    if (!root || root.startsWith("#") || root.startsWith("/")) continue;
    if (root === "contact") {
      if (second && second !== "email") contact.add(second);
      continue;
    }
    if (RESERVED_ROOTS.has(root) || aliases.has(root)) continue;
    plain.add(root);
  }
  return { plain, contact };
}

/**
 * What a trigger's `variablesSchema` probably gets wrong for its templates
 * (the default one and each locale variant): a variable a template uses that
 * the schema does not list, and a listed one no template uses. Warnings, not
 * errors: the trigger still saves and sends.
 */
export function triggerVariableWarnings(
  templates: TemplateText[],
  variablesSchema: Record<string, unknown> | null | undefined,
): string[] {
  const plain = new Set<string>();
  const contact = new Set<string>();
  for (const template of templates) {
    const used = templateVariables(template);
    used.plain.forEach((v) => plain.add(v));
    used.contact.forEach((v) => contact.add(v));
  }
  const listed = new Set(Object.keys(variablesSchema ?? {}));
  const warnings: string[] = [];

  const missing = [...plain].filter((v) => !listed.has(v)).sort();
  if (missing.length) {
    warnings.push(
      `The template uses ${missing.map((v) => `{{${v}}}`).join(", ")}, which variablesSchema does not list. Add ${
        missing.length === 1 ? "it" : "them"
      } with a sample value, so the editor's preview and the send code know ${missing.length === 1 ? "it" : "them"}.`,
    );
  }

  const unused = [...listed].filter((v) => !plain.has(v) && !contact.has(v)).sort();
  if (unused.length) {
    const contactNames = [...contact].sort();
    warnings.push(
      `variablesSchema lists ${unused.join(", ")}, which the template does not use${
        contactNames.length ? ` (it reads ${contactNames.map((v) => `{{contact.${v}}}`).join(", ")} instead)` : ""
      }. Remove ${unused.length === 1 ? "it" : "them"}, or use ${unused.length === 1 ? "it" : "them"} in the template.`,
    );
  }
  return warnings;
}
