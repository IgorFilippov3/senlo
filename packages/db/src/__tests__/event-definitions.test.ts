// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Database } from "../client";
import * as schema from "../schema";
import { EventDefinitionRepository } from "../repositories/eventDefinitionRepository";
import { createTestDb } from "./test-db";

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2026-12-20T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

let db: Database;
let close: () => Promise<void>;
let definitions: EventDefinitionRepository;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  definitions = new EventDefinitionRepository(db);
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

describe("event definitions", () => {
  it("stores a described event, with empty defaults for what is left out", async () => {
    const projectId = await seedProject();
    const fields = [{ name: "plan", type: "string" as const, description: "The plan's name" }];

    expect(
      await definitions.create({ projectId, name: "trial_started", source: "server", description: "A trial began", fields }),
    ).toMatchObject({ projectId, name: "trial_started", source: "server", description: "A trial began", fields, lastSeenAt: null });
    expect(await definitions.create({ projectId, name: "cta_clicked", source: "browser" })).toMatchObject({
      description: null,
      fields: [],
      lastSeenAt: null,
    });
    expect(await definitions.findByName(projectId, "trial_started")).toMatchObject({ fields });
    expect(await definitions.findByName(projectId, "nope")).toBeNull();
  });

  it("keeps a name once per project and leaves the first one as it was", async () => {
    const a = await seedProject();
    const b = await seedProject();
    await definitions.create({ projectId: a, name: "signed_up", source: "server", description: "First" });

    expect(await definitions.create({ projectId: a, name: "signed_up", source: "browser", description: "Second" })).toBeNull();
    expect(await definitions.findByName(a, "signed_up")).toMatchObject({ source: "server", description: "First" });
    expect(await definitions.create({ projectId: b, name: "signed_up", source: "browser" })).not.toBeNull();
  });

  it("lists a project's own events by name", async () => {
    const a = await seedProject();
    const b = await seedProject();
    for (const name of ["paid", "cancelled", "signed_up"]) await definitions.create({ projectId: a, name, source: "server" });
    await definitions.create({ projectId: b, name: "other", source: "server" });

    expect((await definitions.findByProject(a)).map((d) => d.name)).toEqual(["cancelled", "paid", "signed_up"]);
  });

  it("updates only what is given, in its own project", async () => {
    const a = await seedProject();
    const b = await seedProject();
    for (const projectId of [a, b]) {
      await definitions.create({ projectId, name: "paid", source: "server", description: "Old", fields: [{ name: "amount", type: "number" }] });
    }

    expect(await definitions.update(a, "paid", { description: null })).toMatchObject({
      source: "server",
      description: null,
      fields: [{ name: "amount", type: "number" }],
    });
    expect(await definitions.update(a, "paid", { source: "browser", fields: [] })).toMatchObject({ source: "browser", fields: [] });
    expect(await definitions.update(a, "paid", {})).toMatchObject({ source: "browser" });
    expect(await definitions.update(a, "nope", { description: "x" })).toBeNull();
    expect(await definitions.findByName(b, "paid")).toMatchObject({ source: "server", description: "Old" });
  });

  it("deletes a definition in its own project and says whether there was one", async () => {
    const a = await seedProject();
    const b = await seedProject();
    for (const projectId of [a, b]) await definitions.create({ projectId, name: "paid", source: "server" });

    expect(await definitions.delete(a, "paid")).toBe(true);
    expect(await definitions.delete(a, "paid")).toBe(false);
    expect(await definitions.findByName(b, "paid")).not.toBeNull();
  });

  it("notes when an event came, at most once per interval", async () => {
    const projectId = await seedProject();
    await definitions.create({ projectId, name: "paid", source: "server" });
    const lastSeen = async () => (await definitions.findByName(projectId, "paid"))!.lastSeenAt;

    await definitions.markSeen(projectId, "paid", ago(3 * HOUR), HOUR);
    expect(await lastSeen()).toEqual(ago(3 * HOUR));
    // Half an hour later: within the interval, not written.
    await definitions.markSeen(projectId, "paid", ago(2.5 * HOUR), HOUR);
    expect(await lastSeen()).toEqual(ago(3 * HOUR));
    await definitions.markSeen(projectId, "paid", NOW, HOUR);
    expect(await lastSeen()).toEqual(NOW);
    // An older event processed late does not move the time back.
    await definitions.markSeen(projectId, "paid", ago(5 * HOUR), HOUR);
    expect(await lastSeen()).toEqual(NOW);
  });

  it("does not describe an event by itself when one comes", async () => {
    const projectId = await seedProject();
    await definitions.markSeen(projectId, "unknown", NOW, HOUR);
    expect(await definitions.findByProject(projectId)).toEqual([]);
  });

  it("goes with its project", async () => {
    const projectId = await seedProject();
    await definitions.create({ projectId, name: "paid", source: "server" });
    await db.delete(schema.projects).where(eq(schema.projects.id, projectId));
    expect(await definitions.findByProject(projectId)).toEqual([]);
  });
});
