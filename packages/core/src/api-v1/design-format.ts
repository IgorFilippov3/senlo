// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The rows, columns and blocks of a design document, in words, for the API
 * guide for coding agents (`GET /api/v1/guide`). Kept in step with
 * `emailDesign.ts` and `blocks/*` by hand: every block type, required field
 * and enum named here is checked by `emailDesignDocumentSchema`, so a design
 * written from a description that drifted is refused, not stored.
 */
export const DESIGN_DOCUMENT_FORMAT = `Row:
{
  "id": "row-1",
  "type": "row",
  "settings": { "backgroundColor": "#ffffff", "padding": { "top": 24, "right": 24, "bottom": 24, "left": 24 } },
  "columns": [ Column, ... ]
}
Optional row settings: "fullWidth" (boolean, background spans the whole viewport), "align" ("left" | "center"), "margin" (padding object), "borderRadius" ({ "top", "bottom" }), "border" ({ "top", "right", "bottom", "left" } in px, "style", "color"; all four sides make the row a card), "width" (px, at most contentWidth), "stackOnMobile" (boolean, default true).

Column:
{ "id": "col-1", "width": 100, "blocks": [ Block, ... ] }
Column widths are percentages and the columns of a row add up to 100 (100; 50/50; 33/34/33; 30/70). Optional "settings": { "backgroundColor", "border": { "width", "style", "color" }, "borderRadius", "padding", "margin" } makes a column a card.

Every row, column and block has a unique string "id". Pixel sizes are integers. Colors are hex strings. A padding or margin object is { "top", "right", "bottom", "left" } in px; all four keys optional.

# Blocks

Each block is { "id", "type", "data": { ... } }. "type" is one of the following, with these "data" fields (required fields marked *):

- "heading": text*, level (1-6), align ("left" | "center" | "right"), color, fontSize, lineHeight, fontWeight ("normal" | "bold"), textTransform ("none" | "uppercase"), letterSpacing, href, padding
- "paragraph": text*, align, color, fontSize, lineHeight, fontWeight, textTransform, letterSpacing, href, padding. Plain text only, no HTML tags.
- "image": src* (absolute https URL), alt, href, width (px), align, borderRadius, padding, border, fullWidth (boolean)
- "button": text*, href*, align, color (text), backgroundColor, fontSize, fontWeight, borderRadius, padding (inside the button), margin (around it), border, fullWidth (boolean), textTransform, letterSpacing
- "spacer": height* (px)
- "divider": color, width (percent), align, borderWidth, borderStyle ("solid" | "dashed" | "dotted"), padding
- "list": items* (array of plain strings, at least one), listType ("ordered" | "unordered"), align, color, fontSize, lineHeight, fontWeight, padding
- "product-line": items* (array of { "left", "right" } strings: label and value, e.g. an order summary), leftStyle / rightStyle ({ color, fontSize, lineHeight, fontWeight }), rightWidth (px), leftAlign, rightAlign, rowPadding, divider ({ width, style, color }), padding
- "socials": links* (array of { "type", "url", "icon" }; type is one of "facebook" | "twitter" | "instagram" | "youtube" | "discord" | "github" | "reddit"; icon is an absolute https URL of the icon image), align, size (px), spacing (px), padding
- "table": columns* (array of { "key", "label", "width" (percent), "align" }), rows (array of string arrays, one per table row, positional to the columns) or source (a merge-tag path to an array in the data), showHeader, headerBackgroundColor, headerStyle, textStyle, cellPadding, padding
- "progress": steps* (array of { "label", "value" }), statusVariable (merge-tag path whose value selects the step), completedColor, activeColor, pendingColor, barHeight, barRadius, gap, showLabels, padding

Blocks heading, paragraph, list, product-line, socials, table and progress also accept card styling: backgroundColor, border ({ width, style, color }), borderRadius, margin.

Any block, and any row, may carry "condition": { "variable": "<merge-tag path>", "operator": "equals" | "not_equals" | "gt" | "lt" | "is_set" | "is_not_set", "value": <string | number | boolean> } and is then rendered only when it holds. A row may carry "loop": { "variable": "<path to an array>", "alias": "item" } and is then repeated once per element, with the element available as the alias.`;
