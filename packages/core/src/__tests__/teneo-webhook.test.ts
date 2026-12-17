// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { WebhookService } from "../services/webhook/webhookService";
import {
  readTeneoTags,
  teneoWebhookAdapter as adapter,
  TENEO_ID_HEADER,
  TENEO_SIGNATURE_HEADER,
  TENEO_TIMESTAMP_HEADER,
} from "../services/webhook/teneo";
import type { Logger } from "../logger";
import type { Campaign, Contact, EmailProvider, Project, Suppression, TriggeredSendLog } from "../domain";

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };

/** A secret made for these tests: `whsec_` and the base64 of 32 bytes. */
const SECRET = "whsec_" + Buffer.from("senlo-test-secret-for-teneo-hook").toString("base64");
const OLD_SECRET = "whsec_" + Buffer.from("senlo-test-previous-secret-teneo").toString("base64");
const OTHER_SECRET = "whsec_" + Buffer.from("senlo-test-another-secret-teneo!").toString("base64");

const now = () => Math.floor(Date.now() / 1000);

/** The Standard Webhooks signature of a delivery: `v1,` and base64 HMAC-SHA256 of `<id>.<timestamp>.<body>`. */
function sig(secret: string, id: string, timestamp: number, body: string) {
  const key = Buffer.from(secret.replace("whsec_", ""), "base64");
  return "v1," + createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
}

/** The headers of one delivery. `signedWith` is one secret or two (a secret being replaced). */
function delivery(body: string, signedWith: string | string[] = SECRET, timestamp = now(), id = "bat_TEST1") {
  const secrets = Array.isArray(signedWith) ? signedWith : [signedWith];
  return {
    [TENEO_ID_HEADER]: id,
    [TENEO_TIMESTAMP_HEADER]: String(timestamp),
    [TENEO_SIGNATURE_HEADER]: secrets.map((s) => sig(s, id, timestamp, body)).join(" "),
  };
}

/** What Senlo sends through Teneo as X-Metadata, and what Teneo returns unchanged in the event's headers. */
const SENLO_HEADERS = {
  "X-Metadata": JSON.stringify({ project_id: "1", campaign_id: "100", contact_id: "7" }),
};

function message(extra: Record<string, unknown> = {}, headers: Record<string, string> | null = SENLO_HEADERS) {
  return {
    message_id: "<msg-1@app.example.com>",
    from: "bounces@app.example.com",
    to: "bob@example.com",
    relay_account: "acme-app",
    mail_class: "acme-app",
    queued_at: "2026-12-02T16:19:38Z",
    headers: headers ?? {},
    ...extra,
  };
}

const delivered = { sending_ip: "203.0.113.24", smtp_response: "250 2.0.0 OK", smtp_code: 250, enhanced_code: "2.0.0" };
const refused = { sending_ip: "203.0.113.24", smtp_response: "550 5.1.1 User unknown", smtp_code: 550, enhanced_code: "5.1.1" };

function event(id: string, type: string, data: Record<string, unknown>) {
  return { id, type, timestamp: "2026-12-02T16:19:41Z", data };
}

function batch(events: unknown[]) {
  return JSON.stringify({ id: "bat_TEST1", version: "2026-11-01", account: "ACME", sent_at: "2026-12-02T16:20:00Z", events });
}

const deliveredEvent = (id = "evt_1") => event(id, "message.delivered", { message: message(), delivery: delivered });
const bouncedEvent = (id = "evt_2", suppress = true, category = "bad-mailbox") =>
  event(id, "message.bounced", { message: message(), delivery: refused, bounce: { category, permanent: true, suppress } });
const complainedEvent = (id = "evt_3", headers: Record<string, string> | null = SENLO_HEADERS, feedbackType = "abuse") =>
  event(id, "message.complained", {
    message: { message_id: "<msg-1@app.example.com>", ...(headers ? { headers } : {}) },
    complaint: { source: "JMRP", feedback_type: feedbackType, reported_at: "2026-12-02T15:02:10Z", recipient_domain: "example.com" },
  });

function fakes() {
  const projects = new Map<number, Project>();
  const providers = new Map<number, EmailProvider>();
  const campaigns = new Map<number, Campaign>();
  const contacts = new Map<number, Contact>();
  const logs: TriggeredSendLog[] = [];
  const suppressions: Suppression[] = [];
  const events: { campaignId: number; contactId: number | null; email: string; type: string }[] = [];
  const logUpdates: { id: number; data: Partial<TriggeredSendLog> }[] = [];

  const repos = {
    projects: { findById: async (id: number) => projects.get(id) ?? null },
    providers: { findById: async (id: number) => providers.get(id) ?? null },
    campaigns: {
      findById: async (id: number) => campaigns.get(id) ?? null,
      logEvent: async (data: (typeof events)[number]) => {
        events.push(data);
        return null;
      },
    },
    contacts: { findById: async (id: number) => contacts.get(id) ?? null },
    sendLogs: {
      findByProviderMessageId: async (mid: string) => logs.find((l) => l.providerMessageId === mid) ?? null,
      findLatestByCampaignAndEmail: async (cid: number, email: string) =>
        logs.find((l) => l.campaignId === cid && l.email === email) ?? null,
      // Like the repository, the new data replaces the stored one.
      update: async (id: number, data: Partial<TriggeredSendLog>) => {
        logUpdates.push({ id, data });
        const entry = logs.find((l) => l.id === id);
        if (entry) Object.assign(entry, data);
        return null;
      },
    },
    suppressions: {
      findByProjectAndEmail: async (projectId: number, email: string) =>
        suppressions.find((s) => s.projectId === projectId && s.email === email) ?? null,
      create: async (data: Omit<Suppression, "id" | "createdAt">) => {
        const s = { ...data, id: suppressions.length + 1, createdAt: new Date() };
        suppressions.push(s);
        return s;
      },
    },
  };
  const service = new WebhookService(repos as never, silent);
  return { service, projects, providers, campaigns, contacts, logs, suppressions, events, logUpdates };
}

function teneoProvider(id: number, secret?: string): EmailProvider {
  return {
    id, name: "teneo", type: "TENEO", channel: "email", isActive: true, createdAt: new Date(), updatedAt: new Date(),
    config: { username: "mailclass-x@tlsrelay.teneo.be", password: "p", ...(secret === undefined ? {} : { webhook_secret: secret }) },
  };
}

function sendLog(): TriggeredSendLog {
  return {
    id: 5, campaignId: 100, email: "bob@example.com", status: "SUCCESS",
    providerMessageId: "<msg-1@app.example.com>", data: { x: 1 }, sentAt: new Date(),
  };
}

describe("teneoWebhookAdapter.verify", () => {
  const body = batch([deliveredEvent()]);

  it("accepts a body signed with the secret and returns it parsed", async () => {
    expect(await adapter.verify(body, delivery(body), SECRET)).toEqual(JSON.parse(body));
  });

  it("accepts either of two signatures while a secret is being replaced", async () => {
    const both = delivery(body, [OLD_SECRET, SECRET]);
    expect(both[TENEO_SIGNATURE_HEADER].split(" ")).toHaveLength(2);
    expect(await adapter.verify(body, both, SECRET)).not.toBeNull();
    expect(await adapter.verify(body, both, OLD_SECRET)).not.toBeNull();
    expect(await adapter.verify(body, both, OTHER_SECRET)).toBeNull();
  });

  it("refuses a wrong secret, an edited body, another id or timestamp, and missing headers", async () => {
    expect(await adapter.verify(body, delivery(body, OTHER_SECRET), SECRET)).toBeNull();
    expect(await adapter.verify(body.replace("evt_1", "evt_9"), delivery(body), SECRET)).toBeNull();
    expect(await adapter.verify(body, { ...delivery(body), [TENEO_ID_HEADER]: "bat_OTHER" }, SECRET)).toBeNull();
    expect(await adapter.verify(body, { ...delivery(body), [TENEO_TIMESTAMP_HEADER]: String(now() + 1) }, SECRET)).toBeNull();
    expect(await adapter.verify(body, {}, SECRET)).toBeNull();
    expect(await adapter.verify(body, { ...delivery(body), [TENEO_SIGNATURE_HEADER]: "" }, SECRET)).toBeNull();
    expect(await adapter.verify(body, { ...delivery(body), [TENEO_SIGNATURE_HEADER]: "v2,AAAA" }, SECRET)).toBeNull();
    expect(await adapter.verify(body, { ...delivery(body), [TENEO_TIMESTAMP_HEADER]: "abc" }, SECRET)).toBeNull();
  });

  it("refuses a timestamp more than 5 minutes old or ahead, even with a good signature", async () => {
    expect(await adapter.verify(body, delivery(body, SECRET, now() - 301), SECRET)).toBeNull();
    expect(await adapter.verify(body, delivery(body, SECRET, now() + 301), SECRET)).toBeNull();
    expect(await adapter.verify(body, delivery(body, SECRET, now() - 290), SECRET)).not.toBeNull();
  });

  it("refuses when the stored secret cannot be a Teneo secret", async () => {
    expect(await adapter.verify(body, delivery(body), "whsec_short")).toBeNull();
    expect(await adapter.verify(body, delivery(body), "")).toBeNull();
    expect(await adapter.verify(body, delivery(body), "not base64 at all!!")).toBeNull();
  });

  it("refuses a signed body that is not JSON", async () => {
    const text = "not json";
    expect(await adapter.verify(text, delivery(text), SECRET)).toBeNull();
  });
});

describe("teneoWebhookAdapter.normalize", () => {
  it("maps a delivery, with the ids Senlo sent", () => {
    expect(adapter.normalize(deliveredEvent("evt_a"))).toMatchObject({
      provider: "TENEO",
      type: "DELIVERED",
      providerMessageId: "<msg-1@app.example.com>",
      email: "bob@example.com",
      campaignId: 100,
      contactId: 7,
      eventId: "evt_a",
    });
  });

  it("maps a bounce only when Teneo advises to suppress", () => {
    for (const category of ["bad-mailbox", "bad-domain", "inactive-mailbox"]) {
      expect(adapter.normalize(bouncedEvent("evt_b", true, category))?.type).toBe("BOUNCE");
    }
    for (const category of ["spam-related", "quota-issues", "policy-related", "invalid-sender", "other"]) {
      expect(adapter.normalize(bouncedEvent("evt_b", false, category))).toBeNull();
    }
    expect(adapter.normalize(event("evt_b", "message.bounced", { message: message(), delivery: refused }))).toBeNull();
  });

  it("maps a complaint without a recipient, but not a not-spam report", () => {
    expect(adapter.normalize(complainedEvent())).toMatchObject({
      type: "SPAM_REPORT",
      providerMessageId: "<msg-1@app.example.com>",
      email: "",
      campaignId: 100,
    });
    expect(adapter.normalize(complainedEvent("evt_3", SENLO_HEADERS, "not-spam"))).toBeNull();
  });

  it("ignores expired, dropped, test and unknown types, and incomplete events", () => {
    const expired = event("evt_e", "message.expired", {
      message: message(), delivery: refused, bounce: { category: "message-expired", permanent: false, suppress: false },
    });
    const dropped = event("evt_d", "message.dropped", {
      message: message(), drop: { reason: "recipient_blocked", detail: "Recipient blocked by a Flow Protector list" },
    });
    expect(adapter.normalize(expired)).toBeNull();
    expect(adapter.normalize(dropped)).toBeNull();
    expect(adapter.normalize(event("evt_t", "webhook.test", { endpoint_id: "we_1" }))).toBeNull();
    expect(adapter.normalize(event("evt_f", "message.deferred", { message: message() }))).toBeNull();
    expect(adapter.normalize(event("evt_f", "domain.check_failed", {}))).toBeNull();
    expect(adapter.normalize(event("evt_n", "message.delivered", { message: message({ message_id: null }) }))).toBeNull();
    expect(adapter.normalize(event("evt_n", "message.delivered", { message: message({ to: undefined }) }))).toBeNull();
    expect(adapter.normalize("nope")).toBeNull();
    expect(adapter.normalize({ id: "evt_x" })).toBeNull();
  });

  it("reads the X-Senlo-* headers without regard to the case of their names", () => {
    const spellings: Record<string, string>[] = [
      { "x-senlo-project_id": "2", "x-senlo-campaign_id": "100", "x-senlo-contact_id": "9" },
      { "X-SENLO-PROJECT_ID": "2", "X-SENLO-CAMPAIGN_ID": "100", "X-SENLO-CONTACT_ID": "9" },
      { "X-Senlo-Project_id": "2", "X-senlo-campaign_ID": "100", "x-Senlo-Contact_Id": "9" },
      { "X-Senlo-project_id": "2", "X-Senlo-campaign_id": "100", "X-Senlo-contact_id": "9" },
    ];
    for (const headers of spellings) {
      const item = event("evt_h", "message.delivered", { message: message({}, headers), delivery: delivered });
      expect(adapter.readProjectId(item)).toBe(2);
      expect(adapter.normalize(item)).toMatchObject({ campaignId: 100, contactId: 9 });
    }
  });

  it("ignores a contact or campaign of 0", () => {
    const zero = { "x-senlo-project_id": "2", "X-SENLO-CAMPAIGN_ID": "0", "X-Senlo-contact_id": "0" };
    const item = event("evt_h", "message.delivered", { message: message({}, zero), delivery: delivered });
    expect(adapter.normalize(item)).toMatchObject({ campaignId: null, contactId: null });
  });

  it("reads the tags from X-Metadata whatever the case of its name; a header wins over it", () => {
    const meta = JSON.stringify({ project_id: "3", campaign_id: 101, contact_id: "8" });
    expect(readTeneoTags({ message: { headers: { "x-metadata": meta } } })).toEqual({
      project_id: "3", campaign_id: "101", contact_id: "8",
    });
    expect(readTeneoTags({ message: { headers: { "X-METADATA": meta, "X-Senlo-Project_id": "4" } } })).toMatchObject({
      project_id: "4", campaign_id: "101",
    });
    expect(readTeneoTags({ message: { headers: { "X-Metadata": "not json", "X-Tag": "invoice" } } })).toEqual({});
    expect(readTeneoTags({ message: { headers: { "X-Metadata": "[1]" } } })).toEqual({});
    expect(readTeneoTags({ message: {} })).toEqual({});
    expect(readTeneoTags("nope")).toEqual({});
  });

  it("reads no project from an event without the header", () => {
    expect(adapter.readProjectId(event("evt_n", "message.delivered", { message: message({}, null) }))).toBeNull();
    expect(adapter.readProjectId(event("evt_n", "webhook.test", { endpoint_id: "we_1" }))).toBeNull();
    expect(adapter.readProjectId("nope")).toBeNull();
  });

  it("splits a batch into its events", () => {
    expect(adapter.split!(JSON.parse(batch([deliveredEvent(), bouncedEvent()])))).toHaveLength(2);
    expect(adapter.split!({ events: "no" })).toBeNull();
    expect(adapter.split!([])).toBeNull();
  });
});

describe("WebhookService with Teneo", () => {
  let f: ReturnType<typeof fakes>;
  beforeEach(() => {
    f = fakes();
    f.projects.set(1, { id: 1, userId: "u", name: "p1", providerId: 10 } as Project);
    f.providers.set(10, teneoProvider(10, SECRET));
    f.campaigns.set(100, { id: 100, projectId: 1, name: "c", status: "SENT", type: "CAMPAIGN" } as unknown as Campaign);
    f.logs.push(sendLog());
  });

  it("answers 401 to an unsigned or wrongly signed request, and applies nothing", async () => {
    const body = batch([bouncedEvent()]);
    expect(await f.service.handle("TENEO", body, {})).toEqual({ status: "rejected", reason: "invalid_signature" });
    expect(await f.service.handle("TENEO", body, delivery(body, OTHER_SECRET))).toEqual({
      status: "rejected", reason: "invalid_signature",
    });
    expect(await f.service.handle("TENEO", body, delivery(body, SECRET, now() - 600))).toEqual({
      status: "rejected", reason: "invalid_signature",
    });
    expect(f.suppressions).toHaveLength(0);
    expect(f.logUpdates).toHaveLength(0);
  });

  it("refuses every event when the provider holds no secret", async () => {
    f.providers.set(10, teneoProvider(10, ""));
    const body = batch([bouncedEvent()]);
    expect(await f.service.handle("TENEO", body, delivery(body))).toEqual({ status: "rejected", reason: "secret_not_configured" });
    f.providers.set(10, teneoProvider(10));
    expect(await f.service.handle("TENEO", body, delivery(body))).toEqual({ status: "rejected", reason: "secret_not_configured" });
  });

  it("accepts the signature of the new secret during a replacement", async () => {
    const body = batch([deliveredEvent()]);
    expect((await f.service.handle("TENEO", body, delivery(body, [OLD_SECRET, SECRET]))).status).toBe("batch_processed");
  });

  it("applies a delivery: send log, campaign event, no suppression", async () => {
    const body = batch([deliveredEvent()]);
    const r = await f.service.handle("TENEO", body, delivery(body));
    expect(r).toMatchObject({ status: "batch_processed", notApplied: 0 });
    expect(f.logUpdates).toMatchObject([{ id: 5, data: { status: "DELIVERED" } }]);
    expect(f.events).toMatchObject([{ campaignId: 100, contactId: null, email: "bob@example.com", type: "DELIVERED" }]);
    expect(f.suppressions).toHaveLength(0);
  });

  it("keeps the contact only when it is in the project", async () => {
    f.contacts.set(7, { id: 7, projectId: 1 } as Contact);
    const body = batch([deliveredEvent()]);
    await f.service.handle("TENEO", body, delivery(body));
    expect(f.events[0].contactId).toBe(7);
  });

  it("applies a hard bounce: BOUNCED and the address is suppressed", async () => {
    const body = batch([bouncedEvent()]);
    await f.service.handle("TENEO", body, delivery(body));
    expect(f.logUpdates).toMatchObject([{ data: { status: "BOUNCED" } }]);
    expect(f.suppressions).toMatchObject([{ projectId: 1, email: "bob@example.com", reason: "BOUNCE" }]);
  });

  it("does not suppress, or change the log, for a bounce Teneo does not advise to suppress", async () => {
    const body = batch([bouncedEvent("evt_2", false, "spam-related")]);
    expect(await f.service.handle("TENEO", body, delivery(body))).toEqual({ status: "ignored", reason: "untracked_event" });
    expect(f.suppressions).toHaveLength(0);
    expect(f.logUpdates).toHaveLength(0);
  });

  it("applies a complaint, taking the recipient from the send log", async () => {
    const body = batch([complainedEvent()]);
    await f.service.handle("TENEO", body, delivery(body));
    expect(f.logUpdates).toMatchObject([{ data: { status: "COMPLAINED" } }]);
    expect(f.events).toMatchObject([{ email: "bob@example.com", type: "SPAM_REPORT" }]);
    expect(f.suppressions).toMatchObject([{ projectId: 1, email: "bob@example.com", reason: "SPAM" }]);
  });

  it("never suppresses an empty address when a complaint matches no send log", async () => {
    f.logs.length = 0;
    const body = batch([complainedEvent()]);
    await f.service.handle("TENEO", body, delivery(body));
    expect(f.suppressions).toHaveLength(0);
    expect(f.events).toHaveLength(0);
  });

  it("applies each event of a batch, and accepts and ignores the types it does not know", async () => {
    f.logs.push({ ...sendLog(), id: 6, email: "amy@example.com", providerMessageId: "<msg-2@app.example.com>" });
    const second = event("evt_4", "message.bounced", {
      message: message({ message_id: "<msg-2@app.example.com>", to: "amy@example.com" }),
      delivery: refused,
      bounce: { category: "bad-domain", permanent: true, suppress: true },
    });
    const dropped = event("evt_5", "message.dropped", { message: message(), drop: { reason: "recipient_blocked", detail: "x" } });
    const unknown = event("evt_6", "queue.backlog", { size: 3 });
    const test = event("evt_7", "webhook.test", { endpoint_id: "we_1" });
    const body = batch([deliveredEvent(), second, dropped, unknown, test]);

    const r = await f.service.handle("TENEO", body, delivery(body));

    expect(r).toMatchObject({ status: "batch_processed", notApplied: 3 });
    expect(f.logUpdates.map((u) => [u.id, u.data.status])).toEqual([[5, "DELIVERED"], [6, "BOUNCED"]]);
    expect(f.suppressions).toMatchObject([{ email: "amy@example.com", reason: "BOUNCE" }]);
  });

  it("answers a batch of only test or unknown events with a success and applies nothing", async () => {
    const body = batch([event("evt_7", "webhook.test", { endpoint_id: "we_1" })]);
    expect(await f.service.handle("TENEO", body, delivery(body))).toEqual({ status: "ignored", reason: "no_project" });
    expect(f.logUpdates).toHaveLength(0);
  });

  it("ignores events without the Senlo headers, and applies the ones that have them", async () => {
    const untagged = event("evt_8", "message.delivered", { message: message({}, null), delivery: delivered });
    const body = batch([untagged, deliveredEvent("evt_9")]);
    const r = await f.service.handle("TENEO", body, delivery(body));
    expect(r).toMatchObject({ status: "batch_processed", notApplied: 1 });
    expect(f.logUpdates).toHaveLength(1);
    expect(await f.service.handle("TENEO", batch([untagged]), delivery(batch([untagged])))).toEqual({
      status: "ignored", reason: "no_project",
    });
  });

  it("ignores a project whose provider is not Teneo, without checking the signature", async () => {
    f.providers.set(10, { ...teneoProvider(10, SECRET), type: "POSTMARK" });
    const body = batch([deliveredEvent()]);
    expect(await f.service.handle("TENEO", body, delivery(body))).toEqual({ status: "ignored", reason: "provider_mismatch" });
  });

  it("rejects a body that is not JSON, or has no events", async () => {
    expect(await f.service.handle("TENEO", "{nope", {})).toEqual({ status: "rejected", reason: "invalid_payload" });
    expect(await f.service.handle("TENEO", JSON.stringify({ id: "bat_1" }), {})).toEqual({
      status: "rejected", reason: "invalid_payload",
    });
  });

  describe("an event delivered twice", () => {
    it("is applied once: a repeated batch changes nothing more", async () => {
      const body = batch([bouncedEvent()]);
      await f.service.handle("TENEO", body, delivery(body));
      const afterFirst = { updates: f.logUpdates.length, events: f.events.length, suppressions: f.suppressions.length };
      expect(afterFirst).toEqual({ updates: 1, events: 1, suppressions: 1 });

      // A retry: same batch id and body, a new timestamp and signature.
      const retry = await f.service.handle("TENEO", body, delivery(body, SECRET, now() + 1));

      expect(retry.status).toBe("batch_processed");
      expect({ updates: f.logUpdates.length, events: f.events.length, suppressions: f.suppressions.length }).toEqual(afterFirst);
    });

    it("is applied once even when another event of the message came in between", async () => {
      const first = batch([deliveredEvent("evt_1")]);
      const second = batch([complainedEvent("evt_3")]);
      await f.service.handle("TENEO", first, delivery(first));
      await f.service.handle("TENEO", second, delivery(second));
      expect(f.logs[0].status).toBe("COMPLAINED");

      // The delivery arrives again after the complaint: it must not put DELIVERED back.
      await f.service.handle("TENEO", first, delivery(first, SECRET, now() + 1));

      expect(f.logs[0].status).toBe("COMPLAINED");
      expect(f.events.map((e) => e.type)).toEqual(["DELIVERED", "SPAM_REPORT"]);
    });

    it("is applied once when the same event id repeats inside one batch", async () => {
      const body = batch([deliveredEvent("evt_1"), deliveredEvent("evt_1")]);
      await f.service.handle("TENEO", body, delivery(body));
      expect(f.logUpdates).toHaveLength(1);
      expect(f.events).toHaveLength(1);
    });

    it("keeps the ids with the raw event on the send log", async () => {
      const body = batch([deliveredEvent("evt_1")]);
      await f.service.handle("TENEO", body, delivery(body));
      expect(f.logs[0].data).toMatchObject({ x: 1, teneo_event: { id: "evt_1" }, teneo_event_ids: ["evt_1"] });
    });
  });
});
