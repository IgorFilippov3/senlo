// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccessGuard } from "../access";
import type { EmailProvider, Project } from "../domain";
import { FormValidationError, ValidationError } from "../errors";
import type { KeyCheck } from "../ports";
import {
  channelOfProvider,
  providerChannelOf,
  providersOfChannel,
  workspaceProviderField,
  workspaceProviderId,
} from "../provider-channels";
import { smsSetupOf } from "../sending-setup";
import {
  EmailProviderService,
  buildProviderConfig,
  mergeProviderConfig,
  parseTwilioSender,
  toPublicEmailProvider,
} from "../services/emailProviderService";
import { MailerFactory } from "../services/mail/index";
import { ProjectService } from "../services/projectService";

const at = new Date();
const SID = "AC0123456789abcdef0123456789abcdef";
const MG = "MG0123456789abcdef0123456789abcdef";
const TWILIO = { name: "Texts", type: "TWILIO" as const, accountSid: SID, authToken: "tok", from: "+1 (415) 555-2671" };
const RESEND = { name: "Main", type: "RESEND", apiKey: "re_live" };

const emailProvider = (id: number, userId = "alice"): EmailProvider => ({
  id, userId, name: `E${id}`, channel: "email", type: "RESEND", isActive: true,
  config: { apiKey: "re_1", webhook_secret: "" }, createdAt: at, updatedAt: at,
});
const smsProvider = (id: number, userId = "alice"): EmailProvider => ({
  id, userId, name: `S${id}`, channel: "sms", type: "TWILIO", isActive: true,
  config: { accountSid: SID, authToken: "tok", from: "+14155552671" }, createdAt: at, updatedAt: at,
});
const workspace = (id: number, providerId: number | null, smsProviderId: number | null = null): Project =>
  ({ id, userId: "alice", name: `W${id}`, providerId, smsProviderId, createdAt: at, updatedAt: at }) as Project;

function providerRepo(seed: EmailProvider[]) {
  const rows = new Map(seed.map((p) => [p.id, p]));
  let nextId = 100;
  return {
    rows,
    findById: async (id: number) => rows.get(id) ?? null,
    findAll: async () => [...rows.values()],
    listForUser: async (userId: string) => [...rows.values()].filter((p) => p.userId === userId),
    listForOrganization: async (o: string) => [...rows.values()].filter((p) => p.organizationId === o),
    create: async (data: Omit<EmailProvider, "id" | "createdAt" | "updatedAt">) => {
      const p = { ...data, id: nextId++, createdAt: at, updatedAt: at };
      rows.set(p.id, p);
      return p;
    },
    update: async (id: number, data: Partial<EmailProvider>) => {
      const p = rows.get(id);
      if (!p) return null;
      const u = { ...p, ...data };
      rows.set(id, u);
      return u;
    },
    delete: async (id: number) => {
      rows.delete(id);
    },
  };
}

function projectRepo(seed: Project[]) {
  const rows = new Map(seed.map((p) => [p.id, p]));
  return {
    rows,
    findById: async (id: number) => rows.get(id) ?? null,
    findAll: async () => [...rows.values()],
    create: async () => seed[0],
    delete: async () => {},
    listForUser: async (userId: string) => [...rows.values()].filter((p) => p.userId === userId && !p.organizationId),
    listForOrganization: async (o: string) => [...rows.values()].filter((p) => p.organizationId === o),
    update: async (id: number, data: Partial<Project>) => {
      const p = rows.get(id);
      if (!p) return null;
      const u = { ...p, ...data };
      rows.set(id, u);
      return u;
    },
  };
}

describe("provider channels", () => {
  it("a type has one channel; an unknown type counts as email", () => {
    expect(providerChannelOf("TWILIO")).toBe("sms");
    expect(providerChannelOf("RESEND")).toBe("email");
    expect(providerChannelOf("SMTP")).toBe("email");
    expect(providerChannelOf("SOMETHING_NEW")).toBe("email");
  });

  it("a provider's channel is the stored one, or the one its type implies", () => {
    expect(channelOfProvider({ channel: "sms", type: "TWILIO" })).toBe("sms");
    expect(channelOfProvider({ type: "TWILIO" })).toBe("sms");
    expect(channelOfProvider({ type: "RESEND" })).toBe("email");
    expect(channelOfProvider({})).toBe("email");
  });

  it("splits a list by channel", () => {
    const all = [emailProvider(1), smsProvider(2), emailProvider(3)];
    expect(providersOfChannel(all, "email").map((p) => p.id)).toEqual([1, 3]);
    expect(providersOfChannel(all, "sms").map((p) => p.id)).toEqual([2]);
  });

  it("a workspace keeps its provider of each channel in a field of its own", () => {
    expect(workspaceProviderField("email")).toBe("providerId");
    expect(workspaceProviderField("sms")).toBe("smsProviderId");
    expect(workspaceProviderId({ providerId: 1, smsProviderId: 2 }, "email")).toBe(1);
    expect(workspaceProviderId({ providerId: 1, smsProviderId: 2 }, "sms")).toBe(2);
    expect(workspaceProviderId({ providerId: 1 }, "sms")).toBeNull();
  });

  it("smsSetupOf: ready, not selected, or no providers", () => {
    expect(smsSetupOf({ smsProviderId: 4 }, 1)).toBe("ready");
    expect(smsSetupOf({ smsProviderId: null }, 2)).toBe("not-selected");
    expect(smsSetupOf({}, 0)).toBe("no-providers");
  });
});

describe("Twilio sender", () => {
  it("is a phone number (stored in E.164), a Messaging Service SID or a sender name", () => {
    expect(parseTwilioSender("+1 (415) 555-2671")).toEqual({ kind: "number", value: "+14155552671" });
    expect(parseTwilioSender(` ${MG} `)).toEqual({ kind: "messaging_service", value: MG });
    expect(parseTwilioSender("Senlo")).toEqual({ kind: "alphanumeric", value: "Senlo" });
    expect(parseTwilioSender("My Shop 24")).toEqual({ kind: "alphanumeric", value: "My Shop 24" });
    expect(parseTwilioSender("A&B_Co-1")).toEqual({ kind: "alphanumeric", value: "A&B_Co-1" });
  });

  it.each([
    "4155552671", // a number without + is not a sender name
    "+123", // too short for a number
    "12345", // digits only
    "TwelveLetters", // 13 characters: over 11
    "Sen.lo", // a period is not accepted everywhere
    "Привет", // ASCII only
    "MG0123456789abcdef0123456789abcde", // a SID one character short
    "",
  ])("refuses %s", (input) => {
    expect(parseTwilioSender(input)).toBeNull();
  });
});

describe("Twilio provider config", () => {
  it("needs the account SID, the auth token and a sender", () => {
    const outcome = buildProviderConfig({ name: "T", type: "TWILIO" });
    expect("fieldErrors" in outcome && Object.keys(outcome.fieldErrors).sort()).toEqual(["accountSid", "authToken", "from"]);
  });

  it("checks the SID and the sender, and stores the sender as Twilio takes it", () => {
    expect(buildProviderConfig({ ...TWILIO, accountSid: "AC123" })).toMatchObject({ fieldErrors: { accountSid: [expect.any(String)] } });
    expect(buildProviderConfig({ ...TWILIO, from: "4155552671" })).toMatchObject({ fieldErrors: { from: [expect.any(String)] } });
    expect(buildProviderConfig(TWILIO as never)).toEqual({
      config: { accountSid: SID, authToken: "tok", from: "+14155552671" },
    });
    expect(buildProviderConfig({ ...TWILIO, from: MG } as never)).toMatchObject({ config: { from: MG } });
  });

  it("on edit keeps the token left empty and refuses a bad sender", () => {
    const stored = smsProvider(1);
    expect(mergeProviderConfig(stored, { from: "Senlo" })).toEqual({ accountSid: SID, authToken: "tok", from: "Senlo" });
    expect(mergeProviderConfig(stored, { authToken: "new" })).toMatchObject({ authToken: "new", from: "+14155552671" });
    expect(() => mergeProviderConfig(stored, { from: "nope!" })).toThrow(FormValidationError);
    expect(() => mergeProviderConfig(stored, { accountSid: "AC1" })).toThrow(FormValidationError);
  });

  it("the auth token never reaches a browser; the SID and the sender do", () => {
    const shown = toPublicEmailProvider(smsProvider(1));
    expect(shown.config).toEqual({ accountSid: SID, from: "+14155552671" });
    expect(shown.secretsSet).toEqual(["authToken"]);
    expect(shown.channel).toBe("sms");
  });
});

describe("EmailProviderService: channels", () => {
  let providers: ReturnType<typeof providerRepo>;
  let projects: ReturnType<typeof projectRepo>;
  let service: EmailProviderService;
  let checkKey: ReturnType<typeof vi.fn<() => Promise<KeyCheck>>>;
  const of = (workspaceId: number) => {
    const w = projects.rows.get(workspaceId)!;
    return [w.providerId ?? null, w.smsProviderId ?? null];
  };

  beforeEach(() => {
    providers = providerRepo([emailProvider(1), emailProvider(2), smsProvider(5), smsProvider(6)]);
    projects = projectRepo([workspace(10, null), workspace(11, 1, 5), workspace(12, 2, 6)]);
    checkKey = vi.fn(async (): Promise<KeyCheck> => ({ status: "valid" }));
    service = new EmailProviderService(providers, new AccessGuard(projects), undefined, projects, checkKey);
  });

  it("stores a Twilio provider as an SMS one, after its credentials are checked like any provider's", async () => {
    const created = await service.create("alice", TWILIO);
    expect(created).toMatchObject({ channel: "sms", type: "TWILIO", secretsSet: ["authToken"], keyCheck: { status: "valid" } });
    expect(providers.rows.get(created.id)!.channel).toBe("sms");
    expect(checkKey).toHaveBeenCalledWith({
      type: "TWILIO",
      config: { accountSid: SID, authToken: "tok", from: "+14155552671" },
    });

    const email = await service.create("alice", RESEND);
    expect(email.channel).toBe("email");
    expect(checkKey).toHaveBeenCalledTimes(2);
  });

  it("stores nothing when Twilio refuses the credentials", async () => {
    checkKey.mockResolvedValueOnce({ status: "invalid", message: "Twilio rejected the Account SID and Auth Token." });
    const before = providers.rows.size;
    const refused = await service.create("alice", TWILIO).catch((e) => e);
    expect(refused).toBeInstanceOf(FormValidationError);
    expect(refused.fieldErrors.general).toEqual(["Twilio rejected the Account SID and Auth Token."]);
    expect(providers.rows.size).toBe(before);
  });

  it("an SMS provider becomes the SMS provider of the ticked workspaces; their email provider stays", async () => {
    const created = await service.create("alice", { ...TWILIO, workspaceIds: [10, 11] });
    expect(of(10)).toEqual([null, created.id]);
    expect(of(11)).toEqual([1, created.id]);
    expect(of(12)).toEqual([2, 6]);
  });

  it("an email provider leaves the SMS provider of its workspaces alone", async () => {
    const created = await service.create("alice", { ...RESEND, workspaceIds: [11] });
    expect(of(11)).toEqual([created.id, 5]);
  });

  it("on edit, the list is the whole set for that channel only", async () => {
    await service.update("alice", 5, { workspaceIds: [10, 12] });
    expect(of(10)).toEqual([null, 5]);
    expect(of(11)).toEqual([1, null]);
    expect(of(12)).toEqual([2, 5]);
  });

  it("a provider cannot move to another channel", async () => {
    const toSms = await service.update("alice", 1, TWILIO).catch((e) => e);
    expect(toSms).toBeInstanceOf(FormValidationError);
    expect(toSms.fieldErrors.type).toEqual([expect.stringContaining("cannot become an SMS provider")]);
    const toEmail = await service.update("alice", 5, RESEND).catch((e) => e);
    expect(toEmail.fieldErrors.type).toEqual([expect.stringContaining("cannot become an email provider")]);
    expect(providers.rows.get(1)!.type).toBe("RESEND");
    expect(providers.rows.get(5)!.type).toBe("TWILIO");
  });

  it("on delete, the replacement is a provider of the same channel", async () => {
    await expect(service.delete("alice", 5, { replacementId: 1 })).rejects.toBeInstanceOf(ValidationError);
    expect(providers.rows.has(5)).toBe(true);

    await service.delete("alice", 5, { replacementId: 6 });
    expect(providers.rows.has(5)).toBe(false);
    expect(of(11)).toEqual([1, 6]);
  });
});

describe("ProjectService: a provider per channel", () => {
  const make = () => {
    const projects = projectRepo([workspace(10, null)]);
    const providers = providerRepo([emailProvider(1), smsProvider(5), smsProvider(7, "bob")]);
    return { service: new ProjectService({ projects, providers }), projects };
  };

  it("sets and clears the SMS provider without touching the email one", async () => {
    const { service } = make();
    await service.update("alice", 10, { providerId: "1" });
    expect(await service.update("alice", 10, { smsProviderId: "5" })).toMatchObject({ providerId: 1, smsProviderId: 5 });
    expect(await service.update("alice", 10, { name: "Renamed" })).toMatchObject({ providerId: 1, smsProviderId: 5 });
    expect(await service.update("alice", 10, { smsProviderId: "none" })).toMatchObject({ providerId: 1, smsProviderId: null });
  });

  it("refuses a provider of the other channel in either field, and another user's", async () => {
    const { service, projects } = make();
    const asEmail = await service.update("alice", 10, { providerId: "5" }).catch((e) => e);
    expect(asEmail).toBeInstanceOf(FormValidationError);
    expect(asEmail.fieldErrors.providerId).toEqual(["Choose an email provider"]);
    const asSms = await service.update("alice", 10, { smsProviderId: "1" }).catch((e) => e);
    expect(asSms.fieldErrors.smsProviderId).toEqual(["Choose an SMS provider"]);
    await expect(service.update("alice", 10, { smsProviderId: "7" })).rejects.toThrow();
    expect(projects.rows.get(10)).toMatchObject({ providerId: null, smsProviderId: null });
  });
});

describe("MailerFactory", () => {
  it("refuses an SMS provider: it has no mailer", () => {
    expect(() => MailerFactory.create(smsProvider(5))).toThrow("sends SMS, not email");
  });
});
