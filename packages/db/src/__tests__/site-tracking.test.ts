// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../client";
import * as schema from "../schema";
import { SiteTrackingRepository } from "../repositories/siteTrackingRepository";
import { createTestDb } from "./test-db";

let db: Database;
let close: () => Promise<void>;
let repo: SiteTrackingRepository;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  repo = new SiteTrackingRepository(db);
});

afterEach(async () => {
  await close();
});

async function seedProject() {
  const userId = `user-${Math.random().toString(36).slice(2)}`;
  await db.insert(schema.users).values({ id: userId, email: `${userId}@example.com` });
  const [project] = await db.insert(schema.projects).values({ userId, name: "Project" }).returning();
  return project.id;
}

describe("site tracking", () => {
  it("creates one row per project and returns the first on a second create", async () => {
    const projectId = await seedProject();
    const first = await repo.create(projectId, "pk_aaaaaaaaaaaaaaaaaaaaaaaa", "salt");
    expect(first).toMatchObject({ projectId, key: "pk_aaaaaaaaaaaaaaaaaaaaaaaa", domains: [], scriptSeenAt: null, firstViewAt: null });
    expect((await repo.create(projectId, "pk_bbbbbbbbbbbbbbbbbbbbbbbb", "salt")).key).toBe(first.key);
    expect(await repo.findByKey("pk_bbbbbbbbbbbbbbbbbbbbbbbb")).toBeNull();
  });

  it("finds by key, changes the key and the domains", async () => {
    const projectId = await seedProject();
    await repo.create(projectId, "pk_aaaaaaaaaaaaaaaaaaaaaaaa", "salt");
    expect(await repo.findByKey("pk_aaaaaaaaaaaaaaaaaaaaaaaa")).toMatchObject({ projectId });

    await repo.setKey(projectId, "pk_cccccccccccccccccccccccc");
    expect(await repo.findByKey("pk_aaaaaaaaaaaaaaaaaaaaaaaa")).toBeNull();
    expect(await repo.setDomains(projectId, ["example.com", "*.acme.io"])).toMatchObject({
      key: "pk_cccccccccccccccccccccccc",
      domains: ["example.com", "*.acme.io"],
    });
  });

  it("changes the identity salt and nothing else", async () => {
    const projectId = await seedProject();
    await repo.create(projectId, "pk_aaaaaaaaaaaaaaaaaaaaaaaa", "first");
    expect(await repo.setIdentitySalt(projectId, "second")).toMatchObject({ key: "pk_aaaaaaaaaaaaaaaaaaaaaaaa", identitySalt: "second" });
  });

  it("returns null when changing a project without settings", async () => {
    const projectId = await seedProject();
    expect(await repo.setKey(projectId, "pk_aaaaaaaaaaaaaaaaaaaaaaaa")).toBeNull();
    expect(await repo.setDomains(projectId, ["example.com"])).toBeNull();
    expect(await repo.setIdentitySalt(projectId, "x")).toBeNull();
  });

  it("keeps keys unique across projects", async () => {
    const a = await seedProject();
    const b = await seedProject();
    await repo.create(a, "pk_aaaaaaaaaaaaaaaaaaaaaaaa", "salt");
    await expect(repo.create(b, "pk_aaaaaaaaaaaaaaaaaaaaaaaa", "salt")).rejects.toThrow();
  });
});
