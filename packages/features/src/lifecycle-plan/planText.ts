// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { LifecyclePlanItem, LifecyclePlanItemState } from "@senlo/core";

/** "3 emails over 7 days": they go out one after another, they are not a choice. */
export function planEmailsLabel({ emails, timing }: Pick<LifecyclePlanItem, "emails" | "timing">): string {
  return `${emails.length} ${emails.length === 1 ? "email" : "emails"}${timing ? ` ${timing}` : ""}`;
}

/** What to know before a second automation answers the same event; null when there is none. */
export function similarWarning(similar: LifecyclePlanItemState["similar"]): string | null {
  const others = similar.filter((w) => w.status !== "ARCHIVED");
  if (others.length === 0) return null;
  const names = others.map((w) => `"${w.name}"`).join(", ");
  return `You already have ${names} for the same moment. With both on, customers get emails from both.`;
}
