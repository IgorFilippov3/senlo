// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../client";
import * as schema from "../schema";
import { ContactRepository } from "../repositories/contactRepository";
import { createTestDb } from "./test-db";

let db: Database;
let close: () => Promise<void>;
let contacts: ContactRepository;
let projectId: number;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  contacts = new ContactRepository(db);
  const userId = `user-${Math.random().toString(36).slice(2)}`;
  await db.insert(schema.users).values({ id: userId, email: `${userId}@example.com` });
  const [project] = await db.insert(schema.projects).values({ userId, name: "Project" }).returning();
  projectId = project.id;
});

afterEach(async () => {
  await close();
});

describe("a contact's phone", () => {
  it("says whether anyone in the project has one", async () => {
    expect(await contacts.anyWithPhone(projectId)).toBe(false);
    await contacts.upsert({ projectId, email: "ann@x.io" });
    expect(await contacts.anyWithPhone(projectId)).toBe(false);
    await contacts.upsert({ projectId, email: "bob@x.io", phone: "+14155552671" });
    expect(await contacts.anyWithPhone(projectId)).toBe(true);
    // Another project's phones do not count.
    expect(await contacts.anyWithPhone(projectId + 1000)).toBe(false);
  });

  it("is null until one is given, and comes back with the contact", async () => {
    const plain = await contacts.upsert({ projectId, email: "ann@x.io" });
    expect(plain.phone).toBeNull();

    const withPhone = await contacts.upsert({ projectId, email: "bob@x.io", phone: "+14155552671" });
    expect(withPhone.phone).toBe("+14155552671");
    expect((await contacts.findByEmail(projectId, "bob@x.io"))?.phone).toBe("+14155552671");
    expect((await contacts.findById(withPhone.id))?.phone).toBe("+14155552671");
  });

  it("an upsert of a known address keeps the number when none is sent, replaces it, and clears it on null", async () => {
    await contacts.upsert({ projectId, email: "bob@x.io", name: "Bob", phone: "+14155552671" });

    const kept = await contacts.upsert({ projectId, email: "bob@x.io", name: "Robert" });
    expect(kept).toMatchObject({ name: "Robert", phone: "+14155552671" });

    const replaced = await contacts.upsert({ projectId, email: "bob@x.io", phone: "+380501234567" });
    expect(replaced).toMatchObject({ name: "Robert", phone: "+380501234567" });

    const cleared = await contacts.upsert({ projectId, email: "bob@x.io", phone: null });
    expect(cleared.phone).toBeNull();
  });

  it("update sets and clears it without touching the rest", async () => {
    const c = await contacts.upsert({ projectId, email: "bob@x.io", name: "Bob", meta: { plan: "pro" } });
    expect(await contacts.update(c.id, { phone: "+14155552671" })).toMatchObject({
      name: "Bob",
      phone: "+14155552671",
      meta: { plan: "pro" },
    });
    expect((await contacts.update(c.id, { phone: null }))?.phone).toBeNull();
  });

  it("two contacts may share a number", async () => {
    await contacts.upsert({ projectId, email: "a@x.io", phone: "+14155552671" });
    await expect(contacts.upsert({ projectId, email: "b@x.io", phone: "+14155552671" })).resolves.toMatchObject({
      phone: "+14155552671",
    });
  });
});
