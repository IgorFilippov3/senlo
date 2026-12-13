// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * What the user pastes into an AI agent connected to Senlo (MCP) to turn an
 * HTML template into a designed one. Senlo does not convert HTML itself:
 * arbitrary email markup does not map reliably onto its blocks, and an
 * agent following the guide does it better. The steps name the MCP tools
 * and the guide's section, so the agent goes the checked way.
 */
export function convertToDesignPrompt(templateId: number, templateName: string): string {
  const name = templateName.trim() || "Untitled";
  return [
    `Rebuild my Senlo template ${templateId} ("${name}") as a design document, so it opens in Senlo's visual editor.`,
    "",
    `1. Read it with get_template (id ${templateId}). It is an HTML template: its code is in html.`,
    '2. Rebuild it following the guide\'s "Turning an existing email into a template" (get_guide): rows, columns and blocks, with the same texts, links, images, colors and spacing.',
    "3. Keep every {{variable}} exactly as it is written, so the code that sends this email keeps working.",
    `4. Compare it with the original using preview_template, then save it with update_template (id ${templateId}) sending design. The template keeps its id and triggers; the old code stays in its history.`,
    "5. Tell me what you could not carry over (conditions such as *|IF|* or {{#if}}, layout details), and check it with send_test.",
  ].join("\n");
}
