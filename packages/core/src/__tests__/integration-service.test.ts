// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { BILLING_EVENT_TYPES } from "../billing-events";
import type { Integration, Project } from "../domain";
import { FormValidationError, NotFoundError } from "../errors";
import { ServiceHooks } from "../hooks";
import type { Logger } from "../logger";
import { IntegrationService, RECENT_WEBHOOKS, type IntegrationAdapter } from "../services/integrations";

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
    listWebhooks: vi.fn(async () => []),
  };
  const adapter = {
    provider: "stripe",
    connect: vi.fn(async (_input: unknown, _url: string): Promise<Record<string, unknown>> => ({ apiKey: "new-secret", endpointId: "we_new" })),
    disconnect: vi.fn(async (_config: Record<string, unknown>) => {}),
    describe: (config: Record<string, unknown>) => ({ keyHint: config.apiKey ? "…cret" : null, testMode: true }),
    verify: () => true,
    identify: () => null,
    read: async () => null,
  } satisfies IntegrationAdapter;
  const registry = { describeIntegrationEvents: vi.fn(async () => {}) };
  const record = vi.fn(async (_entry: unknown) => {});
  const projects = { findById: async (id: number) => (id === 1 ? ({ id: 1, userId: "alice" } as Project) : null) };
  const service = new IntegrationService(
    { projects, integrations },
    registry,
    "https://senlo.io/",
    undefined,
    new ServiceHooks({ audit: { record } }),
    silent,
    [adapter],
  );
  return { service, stored, integrations, adapter, registry, record };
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
      createdAt: AT,
      keyHint: "…cret",
      testMode: true,
    });
    // Ready for an automation before the first event comes.
    expect(s.registry.describeIntegrationEvents).toHaveBeenCalledWith(1, BILLING_EVENT_TYPES);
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
