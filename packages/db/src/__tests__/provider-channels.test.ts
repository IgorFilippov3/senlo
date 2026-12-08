// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { aesGcmCipher } from "@senlo/core";
import type { Database } from "../client";
import * as schema from "../schema";
import { EmailProviderRepository } from "../repositories/emailProviderRepository";
import { ProjectRepository } from "../repositories/projectRepository";
import { createTestDb } from "./test-db";

const SID = "AC0123456789abcdef0123456789abcdef";

let db: Database;
let close: () => Promise<void>;
let providers: EmailProviderRepository;
let projects: ProjectRepository;
let userId: string;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  providers = new EmailProviderRepository(db, aesGcmCipher("test-secrets-key"));
  projects = new ProjectRepository(db);
  userId = `user-${Math.random().toString(36).slice(2)}`;
  await db.insert(schema.users).values({ id: userId, email: `${userId}@example.com` });
});

afterEach(async () => {
  await close();
});

const twilio = () =>
  providers.create({
    userId,
    name: "Texts",
    channel: "sms",
    type: "TWILIO",
    config: { accountSid: SID, authToken: "tok", from: "+14155552671" },
    isActive: true,
  });
const resend = () =>
  providers.create({ userId, name: "Main", channel: "email", type: "RESEND", config: { apiKey: "re_1" }, isActive: true });

describe("providers by channel", () => {
  it("a row from before the column is an email provider", async () => {
    // What every existing row looks like after `db:push` adds the column: no channel given.
    const [row] = await db
      .insert(schema.emailProviders)
      .values({ userId, name: "Old", type: "RESEND", config: {} })
      .returning();
    expect(row.channel).toBe("email");
    expect((await providers.findById(row.id))?.channel).toBe("email");
  });

  it("stores a Twilio provider as an SMS one, with its config sealed", async () => {
    const created = await twilio();
    expect(created).toMatchObject({ channel: "sms", type: "TWILIO", config: { accountSid: SID, authToken: "tok" } });
    const [row] = await db.select().from(schema.emailProviders).where(eq(schema.emailProviders.id, created.id));
    expect(JSON.stringify(row.config)).not.toContain("tok");
    expect((await providers.listForUser(userId)).map((p) => p.channel)).toEqual(["sms"]);
  });

  it("a workspace has one provider per channel, each set on its own", async () => {
    const email = await resend();
    const sms = await twilio();
    const workspace = await projects.create({ name: "W", userId });
    expect(workspace.smsProviderId ?? null).toBeNull();

    await projects.update(workspace.id, { providerId: email.id });
    const both = await projects.update(workspace.id, { smsProviderId: sms.id });
    expect(both).toMatchObject({ providerId: email.id, smsProviderId: sms.id });

    const cleared = await projects.update(workspace.id, { smsProviderId: null });
    expect(cleared?.providerId).toBe(email.id);
    expect(cleared?.smsProviderId ?? null).toBeNull();
  });

  it("deleting a provider clears it from its workspaces and leaves the other channel's", async () => {
    const email = await resend();
    const sms = await twilio();
    const workspace = await projects.create({ name: "W", userId });
    await projects.update(workspace.id, { providerId: email.id, smsProviderId: sms.id });

    await providers.delete(sms.id);
    const after = await projects.findById(workspace.id);
    expect(after?.providerId).toBe(email.id);
    expect(after?.smsProviderId ?? null).toBeNull();
  });
});
