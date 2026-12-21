// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import type { IntegrationSubscription, Contact, Integration, Project } from "../domain";
import { FormValidationError, NotFoundError, QuotaExceededError, ValidationError } from "../errors";
import { ServiceHooks } from "../hooks";
import type { Logger } from "../logger";
import {
  IMPORT_STALE_MS,
  IntegrationApiError,
  IntegrationService,
  RECENT_WEBHOOKS,
  type ImportedCustomer,
  type IntegrationAdapter,
} from "../services/integrations";

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const AT = new Date("2026-12-20T12:00:00Z");

const stripe = (over: Partial<Integration> = {}): Integration => ({
  id: 42,
  projectId: 1,
  provider: "stripe",
  config: { apiKey: "old-secret", endpointId: "we_old" },
  status: "active",
  lastEventAt: null,
  lastError: null,
  customerImport: null,
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

function setup(rows: Integration[] = []) {
  const stored = new Map(rows.map((r) => [r.id, r]));
  const integrations = {
    findById: vi.fn(async (id: number) => stored.get(id) ?? null),
    findByProject: vi.fn(async (projectId: number) => [...stored.values()].filter((r) => r.projectId === projectId)),
    create: vi.fn(async (d: Partial<Integration>) => {
      if ([...stored.values()].some((r) => r.projectId === d.projectId && r.provider === d.provider)) return null;
      stored.set(42, stripe({ config: {}, status: "pending", ...d }));
      return stored.get(42)!;
    }),
    update: vi.fn(async (id: number, d: Partial<Integration>): Promise<Integration | null> => {
      stored.set(id, { ...stored.get(id)!, ...d });
      return stored.get(id)!;
    }),
    delete: vi.fn(async (id: number) => stored.delete(id)),
    recordWebhook: vi.fn(),
    findSubscription: vi.fn(async (_id: number, _externalId: string) => null as IntegrationSubscription | null),
    saveSubscription: vi.fn(async (_id: number, _subscription: IntegrationSubscription) => {}),
    listWebhooks: vi.fn(async () => []),
  };
  const adapter = {
    provider: "stripe",
    events: ["trial_started", "payment_failed"],
    connect: vi.fn(async (_input: unknown, _url: string): Promise<Record<string, unknown>> => ({ apiKey: "new-secret", endpointId: "we_new" })),
    disconnect: vi.fn(async (_config: Record<string, unknown>) => {}),
    describe: (config: Record<string, unknown>) => ({ keyHint: config.apiKey ? "…cret" : null, testMode: true }),
    verify: () => true,
    identify: () => null,
    read: async () => null,
    customers: vi.fn(async function* (_config: Record<string, unknown>): AsyncGenerator<ImportedCustomer> {}),
  } satisfies IntegrationAdapter;
  const registry = { describeIntegrationEvents: vi.fn(async () => {}) };
  const queue = { add: vi.fn(async (_name: string, _data: { integrationId: number; startedAt: string }, _options?: unknown) => ({}) as never) };
  const people = new Map<string, Contact>();
  const contacts = {
    findByEmailAnyCase: vi.fn(async (_p: number, email: string) => people.get(email) ?? null),
    update: vi.fn(async () => null),
    mergeAttributes: vi.fn(async (_id: number, _attributes: Record<string, unknown>) => {}),
  };
  const audience = {
    addContactQuietly: vi.fn(async (d: { email: string }) => {
      const contact = { id: people.size + 1, email: d.email } as Contact;
      people.set(d.email, contact);
      return contact;
    }),
  };
  const record = vi.fn(async (_entry: unknown) => {});
  const projects = { findById: async (id: number) => (id === 1 ? ({ id: 1, userId: "alice" } as Project) : null) };
  const service = new IntegrationService(
    { projects, integrations, contacts },
    { registry, audience, queue },
    "https://senlo.io/",
    undefined,
    new ServiceHooks({ audit: { record } }),
    silent,
    [adapter],
  );
  return { service, stored, integrations, adapter, registry, record, queue, contacts, audience, people };
}

describe("IntegrationService", () => {
  it("connects: the service calls the integration's own address, the key is stored and not returned", async () => {
    const s = setup();
    const connected = await s.service.connect("alice", 1, "stripe", { apiKey: "new-secret" });

    expect(s.adapter.connect).toHaveBeenCalledWith({ apiKey: "new-secret" }, "https://senlo.io/api/integrations/stripe/42");
    expect(s.stored.get(42)).toMatchObject({ status: "active", config: { apiKey: "new-secret", endpointId: "we_new" } });
    expect(connected).toEqual({
      id: 42,
      provider: "stripe",
      status: "active",
      lastEventAt: null,
      lastError: null,
      customerImport: { status: "running", startedAt: expect.any(Date), finishedAt: null, contacts: 0, skipped: 0, error: null },
      createdAt: AT,
      keyHint: "…cret",
      testMode: true,
    });
    // The first connection brings the customers in.
    expect(s.queue.add).toHaveBeenCalledWith(
      "import-customers",
      { integrationId: 42, startedAt: connected.customerImport!.startedAt.toISOString() },
      expect.objectContaining({ jobId: expect.stringMatching(/^import-42-\d+$/) }),
    );
    // Ready for an automation before the first event comes.
    expect(s.registry.describeIntegrationEvents).toHaveBeenCalledWith(1, ["trial_started", "payment_failed"]);
    expect(s.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: "integration.connected", target: { type: "integration", id: 42, projectId: 1 }, details: { provider: "stripe" } }),
    );
    expect(JSON.stringify(s.record.mock.calls)).not.toContain("secret");
    expect(s.adapter.disconnect).not.toHaveBeenCalled();
  });

  it("leaves nothing behind when the service refuses the key", async () => {
    const s = setup();
    s.adapter.connect.mockRejectedValueOnce(FormValidationError.field("apiKey", "No"));
    await expect(s.service.connect("alice", 1, "stripe", {})).rejects.toBeInstanceOf(FormValidationError);
    expect(s.stored.size).toBe(0);
    expect(s.record).not.toHaveBeenCalled();
  });

  it("connects anew at the same address, clears the error and removes the old webhook", async () => {
    const s = setup([stripe({ status: "error", lastError: "Stripe refused the API key." })]);
    expect(await s.service.connect("alice", 1, "stripe", {})).toMatchObject({ id: 42, status: "active", lastError: null });
    expect(s.adapter.connect).toHaveBeenCalledWith({}, "https://senlo.io/api/integrations/stripe/42");
    expect(s.adapter.disconnect).toHaveBeenCalledWith({ apiKey: "old-secret", endpointId: "we_old" });
    expect(s.record).toHaveBeenCalledWith(expect.objectContaining({ action: "integration.reconnected" }));
  });

  it("keeps the old connection when the new key is refused, and takes the new one when the old webhook stays", async () => {
    const s = setup([stripe()]);
    s.adapter.connect.mockRejectedValueOnce(FormValidationError.field("apiKey", "No"));
    await expect(s.service.connect("alice", 1, "stripe", {})).rejects.toThrow();
    expect(s.stored.get(42)).toEqual(stripe());

    s.adapter.disconnect.mockRejectedValueOnce(new Error("Expired key"));
    expect(await s.service.connect("alice", 1, "stripe", {})).toMatchObject({ status: "active" });
  });

  it("removes the new webhook when its secret could not be stored", async () => {
    const s = setup();
    s.integrations.update.mockRejectedValueOnce(new Error("db down"));
    await expect(s.service.connect("alice", 1, "stripe", {})).rejects.toThrow("db down");
    expect(s.adapter.disconnect).toHaveBeenCalledWith({ apiKey: "new-secret", endpointId: "we_new" });
    expect(s.stored.size).toBe(0);
  });

  it("stays connected when the events could not be described", async () => {
    const s = setup();
    s.registry.describeIntegrationEvents.mockRejectedValueOnce(new Error("db down"));
    expect(await s.service.connect("alice", 1, "stripe", {})).toMatchObject({ status: "active" });
  });

  it("disconnects, and says when the webhook is still at the service", async () => {
    const s = setup([stripe()]);
    expect(await s.service.disconnect("alice", 1, "stripe")).toEqual({ webhookRemoved: true });
    expect(s.stored.size).toBe(0);
    expect(s.record).toHaveBeenCalledWith(expect.objectContaining({ action: "integration.disconnected" }));

    const refused = setup([stripe()]);
    refused.adapter.disconnect.mockRejectedValueOnce(new Error("Expired key"));
    expect(await refused.service.disconnect("alice", 1, "stripe")).toEqual({ webhookRemoved: false });
    expect(refused.stored.size).toBe(0);

    // Without the key there is nothing to ask the service with.
    const unreadable = setup([stripe({ config: {}, configUnreadable: true })]);
    expect(await unreadable.service.disconnect("alice", 1, "stripe")).toEqual({ webhookRemoved: false });
  });

  it("lists connections without their secrets", async () => {
    const s = setup([stripe({ lastEventAt: AT })]);
    const list = await s.service.list("alice", 1);
    expect(list).toEqual([expect.objectContaining({ id: 42, provider: "stripe", lastEventAt: AT, keyHint: "…cret" })]);
    expect(JSON.stringify(list)).not.toContain("old-secret");
    await s.service.recentWebhooks("alice", 1, "stripe");
    expect(s.integrations.listWebhooks).toHaveBeenCalledWith(42, RECENT_WEBHOOKS);
  });

  it("is closed to others, and to services that are not connected or not known", async () => {
    const s = setup([stripe()]);
    for (const call of [
      () => s.service.list("bob", 1),
      () => s.service.connect("bob", 1, "stripe", {}),
      () => s.service.disconnect("bob", 1, "stripe"),
      () => s.service.recentWebhooks("bob", 1, "stripe"),
      () => s.service.connect("alice", 1, "paddle", {}),
      () => setup().service.disconnect("alice", 1, "stripe"),
    ]) {
      await expect(call()).rejects.toBeInstanceOf(NotFoundError);
    }
    expect(s.adapter.connect).not.toHaveBeenCalled();
    expect(s.integrations.create).not.toHaveBeenCalled();
  });
});

const customer = (email: string | null, plan = "Pro"): ImportedCustomer => ({
  customer: { email, name: null },
  attributes: { billing_plan: plan, billing_mrr: 29, billing_currency: "USD", billing_status: "active", billing_customer_since: null },
});

describe("importing customers", () => {
  const running = async (s: ReturnType<typeof setup>) => {
    await s.service.startImport("alice", 1, "stripe");
    const [, data] = s.queue.add.mock.calls.at(-1)!;
    return data;
  };

  it("makes contacts of the customers, with their billing, and notes how it went", async () => {
    const s = setup([stripe()]);
    s.people.set("ann@x.co", { id: 50, email: "ann@x.co" } as Contact);
    s.adapter.customers.mockImplementation(async function* () {
      yield customer("Bob@X.co");
      yield customer("ann@x.co", "Basic");
      yield customer(null);
    });
    await s.service.runImport(await running(s));

    expect(s.audience.addContactQuietly).toHaveBeenCalledTimes(1);
    expect(s.contacts.mergeAttributes).toHaveBeenCalledWith(2, expect.objectContaining({ billing_plan: "Pro" }));
    expect(s.contacts.mergeAttributes).toHaveBeenCalledWith(50, expect.objectContaining({ billing_plan: "Basic" }));
    expect(s.stored.get(42)!.customerImport).toMatchObject({ status: "done", contacts: 2, skipped: 1, error: null, finishedAt: expect.any(Date) });
    expect(s.record).toHaveBeenCalledWith(expect.objectContaining({ action: "integration.import_started" }));
  });

  it("remembers their subscriptions, but not over what a webhook has told", async () => {
    const s = setup([stripe()]);
    const subscription = (externalId: string): IntegrationSubscription => ({ externalId, items: "pri_1:1", plan: "Pro", amountMinor: 2900, currency: "USD", changedAt: AT });
    s.adapter.customers.mockImplementation(async function* () {
      yield { ...customer("a@x.co"), subscriptions: [subscription("sub_known"), subscription("sub_new")] };
    });
    s.integrations.findSubscription.mockImplementation(async (_id, id) => (id === "sub_known" ? subscription(id) : null));
    await s.service.runImport(await running(s));
    expect(s.integrations.saveSubscription.mock.calls).toEqual([[42, subscription("sub_new")]]);
  });

  it("says why it stopped when the service or the plan refused", async () => {
    for (const error of [new IntegrationApiError("Stripe refused the API key."), new QuotaExceededError("The Free plan allows 500 contacts.")]) {
      const s = setup([stripe()]);
      s.adapter.customers.mockImplementation(async function* () {
        yield customer("a@x.co");
        throw error;
      });
      await s.service.runImport(await running(s));
      expect(s.stored.get(42)!.customerImport).toMatchObject({ status: "failed", contacts: 1, error: error.message });
    }

    const s = setup([stripe()]);
    s.adapter.customers.mockImplementation(async function* () {
      throw new Error("db at 10.0.0.1 is down");
    });
    await s.service.runImport(await running(s));
    expect(s.stored.get(42)!.customerImport?.error).not.toContain("10.0.0.1");
  });

  it("does nothing for an import that is not this one any more", async () => {
    const s = setup([stripe()]);
    const data = await running(s);
    await s.service.runImport({ ...data, startedAt: new Date(0).toISOString() });
    expect(s.adapter.customers).not.toHaveBeenCalled();
    s.stored.delete(42);
    await s.service.runImport(data);
    expect(s.adapter.customers).not.toHaveBeenCalled();
  });

  it("runs one at a time, unless the last one stopped long ago", async () => {
    const s = setup([stripe()]);
    await s.service.startImport("alice", 1, "stripe");
    await expect(s.service.startImport("alice", 1, "stripe")).rejects.toThrow("running already");
    s.stored.set(42, { ...s.stored.get(42)!, customerImport: { ...s.stored.get(42)!.customerImport!, startedAt: new Date(Date.now() - IMPORT_STALE_MS - 1) } });
    await expect(s.service.startImport("alice", 1, "stripe")).resolves.toMatchObject({ customerImport: { status: "running" } });
  });

  it("needs a usable key, and is closed to others", async () => {
    await expect(setup([stripe({ status: "pending" })]).service.startImport("alice", 1, "stripe")).rejects.toBeInstanceOf(ValidationError);
    await expect(setup([stripe()]).service.startImport("bob", 1, "stripe")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("notes a failure to queue it, and a reconnection does not import again", async () => {
    const s = setup([stripe()]);
    s.queue.add.mockRejectedValueOnce(new Error("redis down"));
    await expect(s.service.startImport("alice", 1, "stripe")).rejects.toThrow("redis down");
    expect(s.stored.get(42)!.customerImport).toMatchObject({ status: "failed" });

    s.queue.add.mockClear();
    await s.service.connect("alice", 1, "stripe", {});
    expect(s.queue.add).not.toHaveBeenCalled();
  });
});
