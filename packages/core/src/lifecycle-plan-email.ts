// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The emails of the lifecycle plan as designs the editor opens: a plain
 * letter with one button, so it reads as the user's own until they style it.
 * Pure: the server stores the result as an ordinary template.
 */

import { emailDesignVersion, type ContentBlock, type ContentCondition, type EmailDesignDocument } from "./emailDesign";
import { escapeHtml } from "./renderer/escape";

/** What the user tells about their product when they add the plan. */
export interface LifecyclePlanBrand {
  productName: string;
  /** Where "Open ..." leads: the app itself. */
  appUrl: string;
  /** Where a customer changes their card. The app when there is no such page. */
  billingUrl?: string | null;
}

/** A part of a letter. `when` shows it only to recipients whose event has, or lacks, the field. */
export type LetterPart = ({ text: string } | { button: string; href: string }) & {
  when?: Pick<ContentCondition, "variable"> & { operator: "is_set" | "is_not_set" };
};

export interface LetterContent {
  /** Plain text. An event's field may be null and a subject has no conditions, so no `{{event.*}}` here. */
  subject: string;
  preheader: string;
  /** Texts are plain: they are escaped here, merge tags stay. */
  parts: LetterPart[];
  /** Why the recipient gets this, in the footer. */
  reason: string;
  /** Lifecycle mail has an unsubscribe link; a notice about a payment does not. */
  unsubscribe: boolean;
}

const TEXT_COLOR = "#18181b";
const MUTED_COLOR = "#71717a";

/** The product's name as text: braces would read as a merge tag. */
export function plainProductName(name: string): string {
  return name.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

const gap = (top: number, bottom: number) => ({ top, right: 0, bottom, left: 0 });

function blockOf(part: LetterPart, index: number): ContentBlock {
  const condition = part.when ? { condition: { ...part.when } } : {};
  if ("button" in part) {
    return {
      id: `button-${index}`,
      type: "button",
      ...condition,
      data: {
        text: escapeHtml(part.button),
        href: part.href,
        align: "left",
        backgroundColor: TEXT_COLOR,
        color: "#ffffff",
        fontSize: 16,
        borderRadius: 6,
        padding: { top: 12, right: 24, bottom: 12, left: 24 },
        margin: gap(8, 16),
      },
    };
  }
  return {
    id: `text-${index}`,
    type: "paragraph",
    ...condition,
    data: { text: escapeHtml(part.text), align: "left", color: TEXT_COLOR, fontSize: 16, lineHeight: 1.5, padding: gap(0, 16) },
  };
}

export function letterDesign(productName: string, letter: LetterContent): EmailDesignDocument {
  const small = { align: "left" as const, color: MUTED_COLOR, fontSize: 13, lineHeight: 1.5 };
  const row = (id: string, blocks: ContentBlock[], top: number, bottom: number): EmailDesignDocument["rows"][number] => ({
    id,
    type: "row",
    columns: [{ id: `${id}-column`, width: 100, blocks }],
    settings: { backgroundColor: "#ffffff", padding: { top, right: 32, bottom, left: 32 } },
  });

  return {
    version: emailDesignVersion,
    settings: { backgroundColor: "#ffffff", contentWidth: 600, fontFamily: "Arial, sans-serif", textColor: TEXT_COLOR },
    rows: [
      row(
        "header",
        [{ id: "product", type: "heading", data: { text: escapeHtml(plainProductName(productName)), level: 2, align: "left", color: TEXT_COLOR, fontSize: 20 } }],
        32,
        24,
      ),
      row("body", letter.parts.map((part, i) => blockOf(part, i + 1)), 0, 8),
      row(
        "footer",
        [
          { id: "reason", type: "paragraph", data: { ...small, text: escapeHtml(letter.reason) } },
          ...(letter.unsubscribe
            ? [{ id: "unsubscribe", type: "paragraph" as const, data: { ...small, text: '<a href="{{unsubscribe_url}}">Unsubscribe</a>' } }]
            : []),
        ],
        16,
        32,
      ),
    ],
  };
}
