// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { AccessGuard } from "../access";
import type { ContactListItem, ContactTimelineEntry } from "../contact-directory";
import type { Contact } from "../domain";
import { AppError, NotFoundError } from "../errors";
import { CONTACTS_PAGE_SIZE, CONTACT_TIMELINE_PAGE_SIZE, ContactService } from "../services/contactService";

const item = (id: number): ContactListItem => ({ id, email: `c${id}@x.io`, name: null, meta: null, createdAt: new Date(), block: null });
const entry = (id: number): ContactTimelineEntry => ({ kind: "event", id, at: new Date(), name: "signed_up", payload: {} });
const ann = { id: 5, projectId: 1, email: "ann@x.io", unsubscribed: false, createdAt: new Date() } as Contact;
const AT = "2026-12-24T01:02:03.123456Z";

/** alice owns project 1. */
function setup({ found = 0, entries = 0, block = null as { reason: "BOUNCE" } | null } = {}) {
  const contactDirectory = {
    list: vi.fn(async () => Array.from({ length: found }, (_, i) => item(1000 - i))),
    count: vi.fn(async () => 120),
    timeline: vi.fn(async () => ({
      entries: Array.from({ length: entries }, (_, i) => entry(i + 1)),
      last: entries ? { at: AT, kind: "event", id: entries } : null,
    })),
  };
  const projects = { findById: async (id: number) => (id === 1 ? ({ id: 1, userId: "alice" } as never) : null) };
  const service = new ContactService(
    {
      contacts: { findById: async (id: number) => (id === ann.id ? ann : null) },
      suppressions: { findSendBlock: async () => block },
      contactDirectory,
      segments: { ofContact: async () => [{ id: 3, name: "On trial" }] },
    },
    new AccessGuard(projects),
  );
  return { service, contactDirectory };
}

describe("ContactService.list", () => {
  it("gives a page and where the next one starts", async () => {
    const { service, contactDirectory } = setup({ found: CONTACTS_PAGE_SIZE + 1 });
    const page = await service.list("alice", 1, { search: "  ann " });
    expect(page.contacts).toHaveLength(CONTACTS_PAGE_SIZE);
    expect(page.nextBeforeId).toBe(page.contacts[CONTACTS_PAGE_SIZE - 1].id);
    expect(page.total).toBe(120);
    expect(contactDirectory.list).toHaveBeenCalledWith(1, { search: "ann", segmentId: undefined, beforeId: undefined, limit: CONTACTS_PAGE_SIZE + 1 });
    expect(contactDirectory.count).toHaveBeenCalledWith(1, { search: "ann", segmentId: undefined });
  });

  it("knows the last page, also when it is full", async () => {
    expect((await setup({ found: CONTACTS_PAGE_SIZE }).service.list("alice", 1)).nextBeforeId).toBeNull();
    expect((await setup().service.list("alice", 1)).nextBeforeId).toBeNull();
  });

  it("takes an empty search for none and refuses a filter that is not one", async () => {
    const { service, contactDirectory } = setup();
    await service.list("alice", 1, { search: "   " });
    expect(contactDirectory.count).toHaveBeenCalledWith(1, { search: undefined, segmentId: undefined });
    await expect(service.list("alice", 1, { beforeId: "1; DROP" })).rejects.toBeInstanceOf(AppError);
  });

  it("lists only a segment's people when asked", async () => {
    const { service, contactDirectory } = setup();
    await service.list("alice", 1, { segmentId: 3 });
    expect(contactDirectory.list).toHaveBeenCalledWith(1, expect.objectContaining({ segmentId: 3 }));
    expect(contactDirectory.count).toHaveBeenCalledWith(1, { search: undefined, segmentId: 3 });
  });

  it("is not for another user's workspace", async () => {
    const { service, contactDirectory } = setup({ found: 1 });
    await expect(service.list("mallory", 1)).rejects.toBeInstanceOf(NotFoundError);
    expect(contactDirectory.list).not.toHaveBeenCalled();
  });
});

describe("ContactService.get", () => {
  it("says why the address gets no email, and which segments they are in", async () => {
    expect(await setup({ block: { reason: "BOUNCE" } }).service.get("alice", 5)).toEqual({
      contact: ann,
      block: "BOUNCE",
      segments: [{ id: 3, name: "On trial" }],
    });
    expect((await setup().service.get("alice", 5)).block).toBeNull();
  });

  it("answers the same for a missing contact and someone else's", async () => {
    await expect(setup().service.get("alice", 6)).rejects.toBeInstanceOf(NotFoundError);
    await expect(setup().service.get("mallory", 5)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("ContactService.timeline", () => {
  it("goes on from its own cursor, to the microsecond", async () => {
    const { service, contactDirectory } = setup({ entries: CONTACT_TIMELINE_PAGE_SIZE });
    const { nextCursor } = await service.timeline("alice", 5);
    expect(nextCursor).not.toBeNull();
    await service.timeline("alice", 5, nextCursor);
    expect(contactDirectory.timeline).toHaveBeenLastCalledWith(ann, {
      limit: CONTACT_TIMELINE_PAGE_SIZE,
      after: { at: AT, kind: "event", id: CONTACT_TIMELINE_PAGE_SIZE },
    });
  });

  it("has no next page after a short one", async () => {
    expect((await setup({ entries: 3 }).service.timeline("alice", 5)).nextCursor).toBeNull();
    expect(await setup().service.timeline("alice", 5, null)).toEqual({ entries: [], nextCursor: null });
  });

  it("refuses a cursor it did not make, and other users", async () => {
    const { service, contactDirectory } = setup();
    for (const cursor of ["", "x", 5, `${AT}~event~1 OR 1=1`, "2026-99-99T99:99:99.000000Z~event~1"]) {
      await expect(service.timeline("alice", 5, cursor)).rejects.toBeInstanceOf(AppError);
    }
    await expect(service.timeline("mallory", 5)).rejects.toBeInstanceOf(NotFoundError);
    expect(contactDirectory.timeline).not.toHaveBeenCalled();
  });
});
