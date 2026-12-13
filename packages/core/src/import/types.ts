// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/** What the template import (IHO-11) answers the screen; types only, for the client too. */

/** A Mandrill template as the import screen lists it, before anything is created. */
export interface MandrillTemplateSummary {
  slug: string;
  name: string;
  subject: string;
  /** False when only a draft exists; the draft is imported then. */
  published: boolean;
  updatedAt: string | null;
  /** What will need a look after the import; empty when it converts cleanly. */
  review: string[];
  /** Why it cannot be imported (no HTML, too large); null when it can. */
  blocked: string | null;
}

export interface ImportedTemplate {
  slug: string;
  name: string;
  templateId: number;
  /** The variables the sending code passes in `data`, as the template now reads them. */
  variables: string[];
  /** Mandrill's sender, for the trigger: Senlo keeps it on the trigger, not the template. */
  fromEmail: string | null;
  fromName: string | null;
  /** The trigger made for it, when the import made triggers; what the sending code calls instead of the Mandrill slug. */
  triggerId: number | null;
  /** Why its trigger was not made, when the import made triggers and this one failed. */
  triggerError: string | null;
  review: string[];
}

/** What the rejection list import did (IHO-11): Mandrill's rejects carried into the workspace's suppression list. */
export interface RejectsImportReport {
  /** Newly suppressed addresses. */
  added: number;
  /** Already on the workspace's list: left as they were. */
  alreadySuppressed: number;
  /** Soft bounces, expired and custom entries: not carried over. */
  skipped: number;
  /** Mandrill answered a full page: there may be more rejects than were read. */
  truncated: boolean;
}

export interface MandrillImportReport {
  imported: ImportedTemplate[];
  /** Asked for, but not imported: gone from the account, or blocked. */
  skipped: Array<{ slug: string; reason: string }>;
  /** The rejection list import; null when it was not asked for. */
  rejects: RejectsImportReport | null;
}
