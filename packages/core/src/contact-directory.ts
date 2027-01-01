// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Contacts as the app shows them: the list, one contact's page and its
 * timeline. Types only, shared by the services, the repository and the
 * screens.
 */

import type { Contact, Suppression, WorkflowRunSummary } from "./domain";
import type { Segment } from "./segments";

/** Why no email goes to the address; the same reasons a send is refused for. */
export type ContactBlock = Suppression["reason"];

export interface ContactListItem {
  id: number;
  email: string;
  name: string | null;
  meta: Record<string, unknown> | null;
  createdAt: Date;
  /** Null when the contact can get email. */
  block: ContactBlock | null;
}

export interface ContactListFilter {
  /** Part of the email or the name, whatever the case. */
  search?: string;
  /** Only who is in this segment now. */
  segmentId?: number;
  /** The page starts after this contact (the previous page's last id). */
  beforeId?: number;
  limit: number;
}

export interface ContactPage {
  contacts: ContactListItem[];
  /** All that match the search, not only this page. */
  total: number;
  /** Give it back as `beforeId` for the next page; null on the last one. */
  nextBeforeId: number | null;
}

export interface ContactDetails {
  contact: Contact;
  block: ContactBlock | null;
  /** The segments they are in now, by name. */
  segments: Array<Pick<Segment, "id" | "name">>;
}

/** One thing that happened to a contact. Ids are unique per kind (and channel) only. */
export type ContactTimelineEntry =
  | { kind: "event"; id: number; at: Date; name: string; payload: Record<string, unknown> }
  | {
      kind: "message";
      channel: "email" | "sms";
      id: number;
      at: Date;
      /** The trigger's name; null for an SMS, which has its text in the step. */
      name: string | null;
      recipient: string;
      /** As the provider last reported it: the send logs' own statuses. */
      status: string;
      error: string | null;
      opened: boolean;
      clicked: boolean;
      /** The automation run that sent it; null for a send through the API. */
      runId: number | null;
    }
  | {
      /**
       * The pages the contact viewed on the user's site in one UTC day,
       * folded into one entry (website tracking). `id` is the day's number
       * since 1970; `at` the day's last view.
       */
      kind: "visit";
      id: number;
      at: Date;
      views: number;
      /** The most viewed first, at most `MAX_VISIT_PAGES`. */
      pages: Array<{ path: string; count: number }>;
    }
  | {
      kind: "run";
      id: number;
      /** When it started. */
      at: Date;
      workflowId: number;
      workflowName: string;
      status: WorkflowRunSummary["status"];
      exitReason: string | null;
      isTest: boolean;
    };

/** The pages a visit entry lists; the rest are in its `views` count. */
export const MAX_VISIT_PAGES = 10;

/** Where a page of the timeline ended. `at` is text with microseconds: a `Date` would lose them and skip entries. */
export interface ContactTimelineCursor {
  at: string;
  /** The sort key among entries of one moment. */
  kind: string;
  id: number;
}

export interface ContactTimelinePage {
  entries: ContactTimelineEntry[];
  /** Give it back as `cursor` for older entries; null when there are none. */
  nextCursor: string | null;
}
