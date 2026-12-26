// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import type { Contact, Integration, IntegrationSubscription } from "../domain";
import { QuotaExceededError } from "../errors";
import type { Logger } from "../logger";
import {
  IntegrationApiError,
  IntegrationWebhookService,
  UnusableWebhookError,
  type BillingUpdate,
  type IntegrationAdapter,
} from "../services/integrations";

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };

const PAID: BillingUpdate = {
  customer: { email: "Bob@X.co", name: "Bob" },
  event: {
    name: "payment_succeeded",
    payload: { amount: 29, amount_formatted: "$29.00", currency: "USD", plan: "Pro", interval: "month", interval_count: 1, provider: "stripe", payment_kind: "first" },
  },
  attributes: { billing_status: "active", billing_mrr: 29, billing_plan: undefined },
};

function setup({
  integration = {},
  contact = null,
  seen = false,
  declined = false,
  read = async () => PAID,
  handleEvent = async () => ({ event: null, duplicate: false }),
}: {
  integration?: Partial<Integration>;
  contact?: Partial<Contact> | null;
  seen?: boolean | "payment";
  declined?: boolean;
  read?: () => Promise<BillingUpdate | null>;
  handleEvent?: () => Promise<{ event: null; duplicate: boolean }>;
} = {}) {
  const order: string[] = [];
  const stored = { id: 42, projectId: 1, provider: "stripe", config: { secret: "s" }, status: "active", ...integration } as Integration;
  const integrations = {
    findById: vi.fn(async (id: number) => (id === stored.id ? stored : null)),
    update: vi.fn(async (_id: number, _data: Record<string, unknown>) => stored),
    recordWebhook: vi.fn(async (_data: Record<string, unknown>) => ({}) as never),
    findSubscription: vi.fn(async (_id: number, _externalId: string) => null as IntegrationSubscription | null),
    saveSubscription: vi.fn(async (_id: number, _subscription: IntegrationSubscription) => void order.push("remembered")),
  };
  const contacts = {
    findByEmailAnyCase: vi.fn(async () => contact as Contact | null),
    update: vi.fn(async (id: number, data: Partial<Contact>) => ({ ...contact, id, ...data }) as Contact),
    mergeAttributes: vi.fn(async () => void order.push("attributes")),
  };
  const contactEvents = {
    findByIdempotencyKey: vi.fn(async () => (seen ? ({ id: 5, name: seen === "payment" ? "payment_succeeded" : "trial_started" } as never) : null)),
    existsSince: vi.fn(async (_contactId: number, _name: string, _since: Date) => declined),
  };
  const audience = {
    addContactQuietly: vi.fn(async (d: { email: string }) => {
      order.push("contact");
      return { id: 7, ...d } as Contact;
    }),
  };
  const automation = {
    handleEvent: vi.fn(async (_options: Record<string, unknown>) => {
      order.push("event");
      return handleEvent();
    }),
  };
  const registry = {
    describeIntegrationEvents: vi.fn(async (_projectId: number, _names: readonly string[]) => void order.push("described")),
  };
  const revenue = { record: vi.fn(async (_event: unknown, _source?: unknown) => {}) };
  const adapter = {
    provider: "stripe",
    events: ["payment_succeeded"],
    verify: vi.fn(({ headers }: { headers: Record<string, string> }, config: Record<string, unknown>) => headers.signature === config.secret),
    identify: (body: any) => (body?.id ? { id: body.id, type: body.type } : null),
    read: vi.fn(read),
    connect: async () => ({}),
    disconnect: async () => {},
    describe: () => ({ keyHint: null, testMode: false }),
  } satisfies IntegrationAdapter;
  const service = new IntegrationWebhookService(
    { integrations, contacts, contactEvents },
    audience,
    automation as never,
    registry,
    silent,
    [adapter],
    null,
    revenue,
  );
  const send = ({ provider = "stripe", id = 42, body = JSON.stringify({ id: "evt_1", type: "invoice.paid" }), signature = "s" } = {}) =>
    service.handle(provider, id, body, { Signature: signature });
  return { send, order, integrations, contacts, contactEvents, audience, automation, registry, adapter, revenue };
}

describe("IntegrationWebhookService", () => {
  it("creates the contact quietly, updates its billing, then passes the event on", async () => {
    const s = setup();
    expect(await s.send()).toEqual({ status: "processed" });

    expect(s.order).toEqual(["contact", "attributes", "described", "event"]);
    expect(s.audience.addContactQuietly).toHaveBeenCalledWith({ projectId: 1, email: "bob@x.co", name: "Bob" });
    // What the adapter does not know is not written over what is there.
    expect(s.contacts.mergeAttributes).toHaveBeenCalledWith(7, { billing_status: "active", billing_mrr: 29 });
    expect(s.automation.handleEvent).toHaveBeenCalledWith({
      projectId: 1,
      contactId: 7,
      name: "payment_succeeded",
      payload: PAID.event!.payload,
      idempotencyKey: "stripe:evt_1",
    });
    expect(s.integrations.recordWebhook).toHaveBeenCalledWith({
      integrationId: 42,
      externalId: "evt_1",
      type: "invoice.paid",
      outcome: "processed",
      event: "payment_succeeded",
      detail: null,
    });
    expect(s.integrations.update).toHaveBeenCalledWith(42, { lastEventAt: expect.any(Date), status: "active", lastError: null });
  });

  it("a renewal the customer paid after a decline is recovered", async () => {
    const billedAt = new Date("2026-12-20T00:00:00Z");
    const sent = async (declined: boolean, payment_kind: "renewal" | "first", renewalBilledAt?: Date) => {
      const event = { name: "payment_succeeded" as const, payload: { ...PAID.event!.payload, payment_kind } };
      const s = setup({ declined, read: async () => ({ ...PAID, event, renewalBilledAt }) });
      await s.send();
      return { ...s, payload: s.automation.handleEvent.mock.calls[0]![0].payload };
    };

    const recovered = await sent(true, "renewal", billedAt);
    expect(recovered.payload).toMatchObject({ amount: 29, payment_kind: "recovered" });
    expect(recovered.contactEvents.existsSince).toHaveBeenCalledWith(7, "payment_failed", billedAt);
    expect((await sent(false, "renewal", billedAt)).payload).toMatchObject({ payment_kind: "renewal" });
    // The service has said it all.
    expect((await sent(true, "renewal")).payload).toMatchObject({ payment_kind: "renewal" });
    expect((await sent(true, "first", billedAt)).payload).toMatchObject({ payment_kind: "first" });
  });

  it("puts the event into the registry, and goes on when that fails", async () => {
    const s = setup();
    s.registry.describeIntegrationEvents.mockRejectedValueOnce(new Error("db down"));
    expect(await s.send()).toEqual({ status: "processed" });
    expect(s.registry.describeIntegrationEvents).toHaveBeenCalledWith(1, ["payment_succeeded"]);
    expect(s.automation.handleEvent).toHaveBeenCalled();
  });

  it("uses the contact that is there and only fills in a missing name", async () => {
    const named = setup({ contact: { id: 3, name: "Robert" } });
    await named.send();
    expect(named.contacts.findByEmailAnyCase).toHaveBeenCalledWith(1, "bob@x.co");
    expect(named.audience.addContactQuietly).not.toHaveBeenCalled();
    expect(named.contacts.update).not.toHaveBeenCalled();
    expect(named.automation.handleEvent).toHaveBeenCalledWith(expect.objectContaining({ contactId: 3 }));

    const unnamed = setup({ contact: { id: 3, name: null } });
    await unnamed.send();
    expect(unnamed.contacts.update).toHaveBeenCalledWith(3, { name: "Bob" });
  });

  it("writes nothing at all for a wrong signature", async () => {
    const s = setup();
    expect(await s.send({ signature: "forged" })).toEqual({ status: "rejected", reason: "invalid_signature" });
    expect(s.adapter.read).not.toHaveBeenCalled();
    expect(s.integrations.recordWebhook).not.toHaveBeenCalled();
    expect(s.integrations.update).not.toHaveBeenCalled();
    expect(s.automation.handleEvent).not.toHaveBeenCalled();
  });

  it("rejects what it cannot place or read", async () => {
    const notFound = { status: "rejected", reason: "not_found" };
    const s = setup();
    expect(await s.send({ id: 43 })).toEqual(notFound);
    expect(await s.send({ provider: "paddle" })).toEqual(notFound);
    expect(await setup({ integration: { provider: "paddle" } }).send()).toEqual(notFound);
    expect(await s.send({ body: "not json" })).toEqual({ status: "rejected", reason: "invalid_payload" });
    expect(await s.send({ body: "{}" })).toEqual({ status: "rejected", reason: "invalid_payload" });

    const unreadable = setup({ integration: { config: {}, configUnreadable: true } });
    expect(await unreadable.send()).toEqual({ status: "rejected", reason: "secret_not_configured" });
    expect(unreadable.adapter.verify).not.toHaveBeenCalled();
  });

  it("does nothing for a webhook that came before", async () => {
    const s = setup({ seen: true });
    expect(await s.send()).toEqual({ status: "duplicate" });
    expect(s.contactEvents.findByIdempotencyKey).toHaveBeenCalledWith(1, "stripe:evt_1");
    expect(s.adapter.read).not.toHaveBeenCalled();
    expect(s.integrations.recordWebhook).not.toHaveBeenCalled();

    // Two copies at once: the event log decides.
    const raced = setup({ handleEvent: async () => ({ event: null, duplicate: true }) });
    expect(await raced.send()).toEqual({ status: "duplicate" });
    expect(raced.integrations.recordWebhook).not.toHaveBeenCalled();
  });

  it("passes on which payment it was, and in which mode", async () => {
    const payment = { paymentIds: ["in_1"], at: new Date("2026-12-20T12:00:00Z") };
    const s = setup({ read: async () => ({ ...PAID, payment }) });
    await s.send();
    expect(s.automation.handleEvent).toHaveBeenCalledWith(
      expect.objectContaining({ source: { provider: "stripe", testMode: false, ...payment } }),
    );
  });

  it("a payment that came before is only counted, in case the first time failed at that", async () => {
    const payment = { paymentIds: ["in_1"], at: new Date("2026-12-20T12:00:00Z") };
    const s = setup({ seen: "payment", read: async () => ({ ...PAID, payment }) });
    expect(await s.send()).toEqual({ status: "duplicate" });
    expect(s.revenue.record).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }), { provider: "stripe", testMode: false, ...payment });
    expect(s.automation.handleEvent).not.toHaveBeenCalled();
    expect(s.contacts.mergeAttributes).not.toHaveBeenCalled();

    // Failed again: it has to come once more.
    s.revenue.record.mockRejectedValueOnce(new Error("db down"));
    await expect(s.send()).rejects.toThrow("db down");
  });

  it("notes a webhook it has no use for, without clearing an error", async () => {
    const s = setup({ read: async () => null, integration: { status: "error" } });
    expect(await s.send()).toEqual({ status: "ignored" });
    expect(s.integrations.recordWebhook).toHaveBeenCalledWith(expect.objectContaining({ outcome: "ignored" }));
    expect(s.integrations.update).toHaveBeenCalledWith(42, { lastEventAt: expect.any(Date) });
    expect(s.audience.addContactQuietly).not.toHaveBeenCalled();

    const pending = setup({ read: async () => null, integration: { status: "pending" } });
    await pending.send();
    expect(pending.integrations.update).toHaveBeenCalledWith(42, expect.objectContaining({ status: "active" }));
  });

  it("updates the contact alone when there is no event", async () => {
    const s = setup({ read: async () => ({ ...PAID, event: null }) });
    expect(await s.send()).toEqual({ status: "processed" });
    expect(s.order).toEqual(["contact", "attributes"]);
    expect(s.integrations.recordWebhook).toHaveBeenCalledWith(expect.objectContaining({ outcome: "processed", event: null }));
  });

  it("a customer without a usable email fails for good, and the address is not logged", async () => {
    for (const [email, detail] of [
      [null, "The customer has no email address."],
      ["nonsense@", "The customer's email address is not valid."],
    ] as const) {
      const s = setup({ read: async () => ({ ...PAID, customer: { email } }) });
      expect(await s.send()).toEqual({ status: "failed" });
      expect(s.integrations.recordWebhook).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed", detail }));
      expect(s.integrations.update).toHaveBeenCalledWith(42, expect.objectContaining({ status: "error", lastError: detail }));
      expect(s.automation.handleEvent).not.toHaveBeenCalled();
    }
    const unusable = setup({ read: async () => { throw new UnusableWebhookError("The subscription has no price."); } });
    expect(await unusable.send()).toEqual({ status: "failed" });
  });

  it("answers with success when the plan's limit stops the automations, and says so in the log", async () => {
    const s = setup({ handleEvent: async () => { throw new QuotaExceededError("The Free plan allows 1,000 runs"); } });
    expect(await s.send()).toEqual({ status: "processed" });
    expect(s.integrations.recordWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "processed", event: "payment_succeeded", detail: "The Free plan allows 1,000 runs" }),
    );
    expect(s.integrations.update).toHaveBeenCalledWith(42, expect.objectContaining({ status: "active" }));
  });

  it("throws on a temporary failure, so that the webhook is sent again, and keeps its message out of the log", async () => {
    const s = setup({ handleEvent: async () => { throw new Error("redis at 10.0.0.1 is down"); } });
    await expect(s.send()).rejects.toThrow("redis");
    const [logged] = s.integrations.recordWebhook.mock.calls[0]!;
    expect(logged).toMatchObject({ outcome: "failed" });
    expect(JSON.stringify(logged)).not.toContain("redis");
  });

  it("says in the log what the service's API refused, and has the webhook sent again", async () => {
    const s = setup({ read: async () => { throw new IntegrationApiError("The Stripe API key is not allowed to read products."); } });
    await expect(s.send()).rejects.toBeInstanceOf(IntegrationApiError);
    expect(s.integrations.update).toHaveBeenCalledWith(
      42,
      expect.objectContaining({ status: "error", lastError: "The Stripe API key is not allowed to read products." }),
    );
  });

  describe("a subscription to remember", () => {
    const subscription: IntegrationSubscription = {
      externalId: "sub_1",
      items: "pri_1:1",
      plan: "Pro",
      amountMinor: 2900,
      currency: "USD",
      changedAt: new Date("2026-12-20T12:00:00Z"),
    };
    const update: BillingUpdate = { ...PAID, subscription, eventKey: "sub_1:after:x" };

    it("is saved after the event, whose own key replaces the webhook's id", async () => {
      const s = setup({ read: async () => update });
      expect(await s.send()).toEqual({ status: "processed" });
      expect(s.order).toEqual(["contact", "attributes", "described", "event", "remembered"]);
      expect(s.integrations.saveSubscription).toHaveBeenCalledWith(42, subscription);
      expect(s.automation.handleEvent).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: "stripe:sub_1:after:x" }));
    });

    it("is saved without an event and for a second webhook of one change", async () => {
      const quiet = setup({ read: async () => ({ ...update, event: null }) });
      await quiet.send();
      expect(quiet.integrations.saveSubscription).toHaveBeenCalled();

      const second = setup({ read: async () => update, handleEvent: async () => ({ event: null, duplicate: true }) });
      expect(await second.send()).toEqual({ status: "duplicate" });
      expect(second.integrations.saveSubscription).toHaveBeenCalled();
    });

    it("is not saved while the event could not be stored: the retry has to see the change", async () => {
      const s = setup({ read: async () => update, handleEvent: async () => { throw new Error("redis is down"); } });
      await expect(s.send()).rejects.toThrow();
      expect(s.integrations.saveSubscription).not.toHaveBeenCalled();
    });

    it("does not undo the event when it cannot be saved", async () => {
      const s = setup({ read: async () => update });
      s.integrations.saveSubscription.mockRejectedValueOnce(new Error("db down"));
      expect(await s.send()).toEqual({ status: "processed" });
    });
  });

  it("gives the adapter what is remembered of this integration", async () => {
    const s = setup();
    await s.send();
    const [, , known] = s.adapter.read.mock.calls[0] as unknown as [unknown, unknown, (id: string) => Promise<unknown>];
    await known("sub_1");
    expect(s.integrations.findSubscription).toHaveBeenCalledWith(42, "sub_1");
  });

  it("a webhook that was processed stays so when the log cannot be written", async () => {
    const s = setup();
    s.integrations.recordWebhook.mockRejectedValueOnce(new Error("the integration is gone"));
    expect(await s.send()).toEqual({ status: "processed" });
  });
});
