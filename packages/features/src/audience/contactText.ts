// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ContactBlock, ContactTimelineEntry } from "@senlo/core";
import { EXIT_REASONS } from "../automations/RunsPanel";

/** Why the address gets no email: a word for the list, a sentence for the contact's page. */
export const BLOCK_TEXT: Record<ContactBlock, { label: string; variant: "warning" | "error"; sentence: string }> = {
  UNSUBSCRIBE: { label: "Unsubscribed", variant: "warning", sentence: "They unsubscribed, so Senlo does not email them." },
  BOUNCE: { label: "Bounced", variant: "error", sentence: "An email to this address bounced, so Senlo does not send to it any more." },
  SPAM: { label: "Spam report", variant: "error", sentence: "They reported an email as spam, so Senlo does not email them." },
};

/** What the billing services write on a contact (`billing_*`), in words. */
const BILLING_LABELS: Record<string, string> = {
  billing_plan: "Plan",
  billing_status: "Status",
  billing_mrr: "Monthly revenue",
  billing_customer_since: "Customer since",
};

const STATUS_LABELS: Record<string, string> = {
  trialing: "On trial",
  active: "Active",
  past_due: "Past due",
  paused: "Paused",
  canceled: "Canceled",
  purchased: "Bought once",
};

/** "Dec 24, 2026", the same on the server and in the browser. */
export const dateText = (at: Date | string) => new Date(at).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });

type Meta = Record<string, unknown> | null | undefined;

const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/** An attribute's value on one line. */
export function attributeText(value: unknown): string {
  if (Array.isArray(value) && value.every((v) => typeof v !== "object" || v === null)) return value.join(", ");
  return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
}

/** "Pro", "Pro, on trial"; null for a contact no billing service knows. */
export function planText(meta: Meta): string | null {
  const plan = isEmpty(meta?.billing_plan) ? null : String(meta?.billing_plan);
  const status = isEmpty(meta?.billing_status) ? null : (STATUS_LABELS[String(meta?.billing_status)] ?? String(meta?.billing_status));
  if (!plan) return status;
  return status && status !== "Active" ? `${plan}, ${status.charAt(0).toLowerCase()}${status.slice(1)}` : plan;
}

export interface ContactFact {
  key: string;
  label: string;
  value: string;
}

/** The attributes in two lists: what the billing service says, and everything else under its own name. */
export function contactFacts(meta: Meta): { billing: ContactFact[]; attributes: ContactFact[] } {
  const entries = Object.entries(meta ?? {}).filter(([, value]) => !isEmpty(value));
  const known = Object.fromEntries(entries);
  const billing = Object.entries(BILLING_LABELS)
    .filter(([key]) => key in known)
    .map(([key, label]) => ({ key, label, value: billingText(key, known) }));
  const attributes = entries
    .filter(([key]) => !(key in BILLING_LABELS) && !(key === "billing_currency" && "billing_mrr" in known))
    .map(([key, value]) => ({ key, label: key, value: attributeText(value) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return { billing, attributes };
}

function billingText(key: string, meta: Record<string, unknown>): string {
  const value = meta[key];
  if (key === "billing_status") return STATUS_LABELS[String(value)] ?? String(value);
  if (key === "billing_mrr") return [attributeText(value), meta.billing_currency].filter((v) => !isEmpty(v)).join(" ");
  if (key === "billing_customer_since") {
    return Number.isNaN(Date.parse(String(value))) ? String(value) : dateText(String(value));
  }
  return attributeText(value);
}

const RUN_STATES: Record<string, string> = {
  RUNNING: "in progress",
  COMPLETED: "completed",
  FAILED: "failed",
  CANCELLED: "cancelled",
};

/** How a run went, in a line: "reached the goal", "in progress". */
export function runOutcome({ status, exitReason }: Pick<Extract<ContactTimelineEntry, { kind: "run" }>, "status" | "exitReason">): string {
  if (exitReason) return EXIT_REASONS[exitReason] ?? exitReason;
  return RUN_STATES[status] ?? status.toLowerCase();
}

/** Entries by the day they happened on, in the viewer's time, in the order given. */
export function groupByDay(entries: readonly ContactTimelineEntry[]): Array<{ day: string; entries: ContactTimelineEntry[] }> {
  const days: Array<{ day: string; entries: ContactTimelineEntry[] }> = [];
  for (const entry of entries) {
    const day = new Date(entry.at).toLocaleDateString("en-US", { dateStyle: "long" });
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }
  return days;
}

/**
 * A day of page views in words: "Viewed 5 pages on the site" and
 * "/pricing ×3, /docs, /"; pages past the listed ones as "and N more views".
 */
export function visitText({ views, pages }: Pick<Extract<ContactTimelineEntry, { kind: "visit" }>, "views" | "pages">): { title: string; pages: string } {
  const listed = pages.map(({ path, count }) => (count > 1 ? `${path} ×${count}` : path)).join(", ");
  const rest = views - pages.reduce((n, p) => n + p.count, 0);
  return {
    title: views === 1 ? "Viewed a page on the site" : `Viewed ${views} pages on the site`,
    pages: rest > 0 ? `${listed}, and ${rest} more ${rest === 1 ? "view" : "views"}` : listed,
  };
}
