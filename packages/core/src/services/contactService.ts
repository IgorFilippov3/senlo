// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import { AccessGuard } from "../access";
import type { ContactDetails, ContactPage, ContactTimelineCursor, ContactTimelinePage } from "../contact-directory";
import { ValidationError } from "../errors";
import type { ContactRepository, IContactDirectoryRepository, ISegmentRepository, ISuppressionRepository } from "../ports";
import { parseInput } from "../validation";

export const CONTACTS_PAGE_SIZE = 50;
export const CONTACT_TIMELINE_PAGE_SIZE = 50;

const ContactFilterSchema = z.object({
  search: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((s) => s || undefined),
  segmentId: z.number().int().positive().optional(),
  beforeId: z.number().int().positive().optional(),
});

/** UTC with microseconds, as the repository writes it. */
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)~([a-z_]{1,20})~(\d{1,15})$/;

const cursorText = ({ at, kind, id }: ContactTimelineCursor) => `${at}~${kind}~${id}`;

function parseCursor(cursor: unknown): ContactTimelineCursor {
  const match = typeof cursor === "string" ? CURSOR.exec(cursor) : null;
  if (!match || Number.isNaN(Date.parse(match[1]))) throw new ValidationError("Unknown page");
  return { at: match[1], kind: match[2], id: Number(match[3]) };
}

/** The people of a workspace, to look at: who they are, whether mail reaches them, what happened to each. */
export class ContactService {
  constructor(
    private readonly repos: {
      contacts: Pick<ContactRepository, "findById">;
      suppressions: Pick<ISuppressionRepository, "findSendBlock">;
      contactDirectory: IContactDirectoryRepository;
      segments: Pick<ISegmentRepository, "ofContact">;
    },
    private readonly access: AccessGuard,
  ) {}

  async list(userId: string, projectId: number, rawFilter: unknown = {}): Promise<ContactPage> {
    await this.access.requireProject(userId, projectId, "read");
    const { search, segmentId, beforeId } = parseInput(ContactFilterSchema, rawFilter ?? {});
    const [found, total] = await Promise.all([
      // One more than the page, to know whether there is a next one.
      this.repos.contactDirectory.list(projectId, { search, segmentId, beforeId, limit: CONTACTS_PAGE_SIZE + 1 }),
      this.repos.contactDirectory.count(projectId, { search, segmentId }),
    ]);
    const contacts = found.slice(0, CONTACTS_PAGE_SIZE);
    return { contacts, total, nextBeforeId: found.length > contacts.length ? contacts[contacts.length - 1].id : null };
  }

  async get(userId: string, contactId: number): Promise<ContactDetails> {
    const contact = await this.requireContact(userId, contactId);
    const [block, segments] = await Promise.all([
      this.repos.suppressions.findSendBlock(contact.projectId, contact.email),
      this.repos.segments.ofContact(contact.id),
    ]);
    return { contact, block: block?.reason ?? null, segments };
  }

  async timeline(userId: string, contactId: number, cursor?: unknown): Promise<ContactTimelinePage> {
    const contact = await this.requireContact(userId, contactId);
    const { entries, last } = await this.repos.contactDirectory.timeline(contact, {
      limit: CONTACT_TIMELINE_PAGE_SIZE,
      ...(cursor === undefined || cursor === null ? {} : { after: parseCursor(cursor) }),
    });
    return { entries, nextCursor: last && entries.length === CONTACT_TIMELINE_PAGE_SIZE ? cursorText(last) : null };
  }

  private async requireContact(userId: string, contactId: number) {
    return this.access.requireInProject(userId, await this.repos.contacts.findById(contactId), "Contact", "read");
  }
}
