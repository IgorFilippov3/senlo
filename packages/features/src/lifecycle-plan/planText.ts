// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { LifecyclePlanItem, LifecyclePlanItemState, LifecyclePlanState, RegistryEvent } from "@senlo/core";

/**
 * Where the starter automations are offered, never on two pages at once:
 * on the list of automations until something of them is added or they are
 * hidden, then on the page for a new one while any is left to add.
 */
export function starterPlace({ items, hidden }: Pick<LifecyclePlanState, "items" | "hidden">): "list" | "new" | null {
  if (items.every((item) => item.workflow)) return null;
  return hidden ? "new" : "list";
}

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

/** Events the user's own app sends or will send: not the billing services', not Senlo's. */
export const ownEvents = (events: readonly RegistryEvent[]) => events.filter((e) => e.kind !== "system" && e.source !== "integration");

const SIGN_OF_USE = /(^|_)(log(ged)?_?in|login|sign(ed)?_?in|session|app_open(ed)?|active)(_|$)/;

/** The event of the app that most likely means "someone uses the product"; empty when none says so by its name. */
export function activityEventGuess(events: readonly RegistryEvent[]): string {
  return ownEvents(events).find((e) => SIGN_OF_USE.test(e.name))?.name ?? "";
}
