// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { aesGcmCipher } from "@senlo/core";
import type { Database } from "../client";
import * as schema from "../schema";
import { IntegrationRepository } from "../repositories/integrationRepository";
import { createTestDb } from "./test-db";

const CONFIG = { apiKey: "rk_test_1", webhookSecret: "whsec_1" };

let db: Database;
let close: () => Promise<void>;
let integrations: IntegrationRepository;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  integrations = new IntegrationRepository(db, aesGcmCipher("test-secrets-key"));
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

async function connect(projectId: number, provider: "stripe" | "paddle" = "stripe") {
  return (await integrations.create({ projectId, provider, config: CONFIG, status: "active" }))!;
}

const webhook = (integrationId: number, externalId: string) => ({
  integrationId,
  externalId,
  type: "invoice.paid",
  outcome: "processed" as const,
});

describe("integrations", () => {
  it("starts pending, with nothing received yet", async () => {
    const projectId = await seedProject();
    const created = await integrations.create({ projectId, provider: "stripe" });
    expect(created).toMatchObject({ projectId, provider: "stripe", config: {}, status: "pending", lastEventAt: null, lastError: null, customerImport: null });
    expect(await integrations.findById(created!.id)).toEqual(created);
    expect(await integrations.findById(created!.id + 1)).toBeNull();
  });

  it("keeps its config sealed in the database", async () => {
    const { id } = await connect(await seedProject());
    const stored = async () => JSON.stringify(await db.select().from(schema.integrations).where(eq(schema.integrations.id, id)));

    expect((await integrations.findById(id))?.config).toEqual(CONFIG);
    expect(await stored()).not.toContain("whsec_1");

    expect((await integrations.update(id, { config: { ...CONFIG, webhookSecret: "whsec_2" } }))?.config).toEqual({
      ...CONFIG,
      webhookSecret: "whsec_2",
    });
    expect(await stored()).not.toContain("whsec_2");
  });

  it("flags a config sealed with another key instead of failing", async () => {
    const projectId = await seedProject();
    await connect(projectId);
    const [read] = await new IntegrationRepository(db, aesGcmCipher("another-key")).findByProject(projectId);
    expect(read).toMatchObject({ provider: "stripe", config: {}, configUnreadable: true });
  });

  it("allows one connection of each provider per project", async () => {
    const a = await seedProject();
    const b = await seedProject();
    const first = await connect(a);
    expect(await integrations.create({ projectId: a, provider: "stripe", config: { apiKey: "other" } })).toBeNull();
    expect((await integrations.findById(first.id))?.config).toEqual(CONFIG);

    await connect(a, "paddle");
    await connect(b);
    expect((await integrations.findByProject(a)).map((i) => i.provider)).toEqual(["paddle", "stripe"]);
    expect((await integrations.findByProject(b)).map((i) => i.provider)).toEqual(["stripe"]);
  });

  it("updates only what is given and can clear an error", async () => {
    const { id } = await connect(await seedProject());
    const at = new Date("2026-12-20T12:00:00Z");

    expect(await integrations.update(id, { status: "error", lastError: "No email on the customer" })).toMatchObject({
      status: "error",
      lastError: "No email on the customer",
      lastEventAt: null,
      config: CONFIG,
    });
    expect(await integrations.update(id, { lastEventAt: at })).toMatchObject({ status: "error", lastEventAt: at });
    expect(await integrations.update(id, { status: "active", lastError: null })).toMatchObject({
      status: "active",
      lastError: null,
      lastEventAt: at,
    });
    expect(await integrations.update(id + 1, { status: "error" })).toBeNull();
  });

  it("keeps the state of its import, dates included", async () => {
    const { id } = await connect(await seedProject());
    const startedAt = new Date("2026-12-21T10:00:00Z");
    const state = { status: "running" as const, startedAt, finishedAt: null, contacts: 100, skipped: 2, error: null };
    expect((await integrations.update(id, { customerImport: state }))?.customerImport).toEqual(state);
    expect((await integrations.findById(id))?.customerImport).toEqual(state);
    // Other changes leave it alone.
    expect((await integrations.update(id, { lastError: null }))?.customerImport).toEqual(state);
  });

  it("goes with its project, and its webhook log goes with it", async () => {
    const projectId = await seedProject();
    const { id } = await connect(projectId);
    await integrations.recordWebhook(webhook(id, "evt_1"));
    expect(await integrations.delete(id)).toBe(true);
    expect(await integrations.delete(id)).toBe(false);
    expect(await db.select().from(schema.integrationWebhooks)).toEqual([]);

    const again = await connect(projectId);
    await integrations.recordWebhook(webhook(again.id, "evt_2"));
    await db.delete(schema.projects).where(eq(schema.projects.id, projectId));
    expect(await integrations.findById(again.id)).toBeNull();
    expect(await db.select().from(schema.integrationWebhooks)).toEqual([]);
  });
});

describe("the webhook log", () => {
  it("notes what became of a webhook, newest first", async () => {
    const { id } = await connect(await seedProject());
    expect(await integrations.recordWebhook({ ...webhook(id, "evt_1"), event: "payment_succeeded" })).toMatchObject({
      integrationId: id,
      externalId: "evt_1",
      type: "invoice.paid",
      outcome: "processed",
      event: "payment_succeeded",
      detail: null,
      receivedAt: expect.any(Date),
    });
    await integrations.recordWebhook({ ...webhook(id, "evt_2"), outcome: "failed", detail: "No email" });
    // The service sends a failed one again, under the same id.
    await integrations.recordWebhook(webhook(id, "evt_2"));

    const log = await integrations.listWebhooks(id, 10);
    expect(log.map((w) => [w.externalId, w.outcome, w.detail])).toEqual([
      ["evt_2", "processed", null],
      ["evt_2", "failed", "No email"],
      ["evt_1", "processed", null],
    ]);
    expect(await integrations.listWebhooks(id, 1)).toHaveLength(1);
  });

  it("keeps only the latest, each integration its own", async () => {
    const projectId = await seedProject();
    const stripe = await connect(projectId);
    const paddle = await connect(projectId, "paddle");
    await integrations.recordWebhook(webhook(paddle.id, "ntf_1"), 2);
    for (const n of [1, 2, 3, 4]) await integrations.recordWebhook(webhook(stripe.id, `evt_${n}`), 2);

    expect((await integrations.listWebhooks(stripe.id, 10)).map((w) => w.externalId)).toEqual(["evt_4", "evt_3"]);
    expect((await integrations.listWebhooks(paddle.id, 10)).map((w) => w.externalId)).toEqual(["ntf_1"]);
  });
});

describe("remembered subscriptions", () => {
  const at = (iso: string) => new Date(iso);
  const PRO = { externalId: "sub_1", items: "pri_pro:1", plan: "Pro", amountMinor: 2900, currency: "USD", changedAt: at("2026-12-20T12:00:00Z") };

  it("keeps the latest state, each integration its own", async () => {
    const projectId = await seedProject();
    const paddle = await connect(projectId, "paddle");
    const stripe = await connect(projectId);
    expect(await integrations.findSubscription(paddle.id, "sub_1")).toBeNull();

    await integrations.saveSubscription(paddle.id, PRO);
    expect(await integrations.findSubscription(paddle.id, "sub_1")).toEqual(PRO);
    expect(await integrations.findSubscription(stripe.id, "sub_1")).toBeNull();

    const team = { ...PRO, items: "pri_team:1", plan: null, amountMinor: null, changedAt: at("2026-12-21T12:00:00Z") };
    await integrations.saveSubscription(paddle.id, team);
    expect(await integrations.findSubscription(paddle.id, "sub_1")).toEqual(team);
    // It was sent earlier and came later.
    await integrations.saveSubscription(paddle.id, PRO);
    expect(await integrations.findSubscription(paddle.id, "sub_1")).toEqual(team);
  });

  it("go with their integration", async () => {
    const { id } = await connect(await seedProject(), "paddle");
    await integrations.saveSubscription(id, PRO);
    await integrations.delete(id);
    expect(await db.select().from(schema.integrationSubscriptions)).toEqual([]);
  });
});
