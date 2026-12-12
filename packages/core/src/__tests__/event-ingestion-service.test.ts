import { describe, it, expect, vi } from "vitest";
import { EventIngestionService, idleAutomationsWarning } from "../services/eventIngestionService";
import { FormValidationError, NotFoundError } from "../errors";
import type { Contact, ContactEvent } from "../domain";

function contact(over: Partial<Contact>): Contact {
  return { id: 1, projectId: 1, email: "bob@x.co", name: null, locale: null, meta: null, createdAt: new Date(), updatedAt: new Date(), ...over } as Contact;
}

function fakes(seed: Contact[] = [], seen: ContactEvent[] = []) {
  const rows = new Map(seed.map((c) => [`${c.projectId}:${c.email}`, c]));
  const contacts = {
    findByEmail: async (projectId: number, email: string) => rows.get(`${projectId}:${email}`) ?? null,
    findById: async (id: number) => [...rows.values()].find((c) => c.id === id) ?? null,
    update: vi.fn(async (id: number, data: Partial<Contact>) => {
      const c = [...rows.values()].find((x) => x.id === id);
      if (!c) return null;
      const u = { ...c, ...data } as Contact;
      rows.set(`${u.projectId}:${u.email}`, u);
      return u;
    }),
  };
  const events = {
    findByIdempotencyKey: vi.fn(
      async (projectId: number, key: string) => seen.find((e) => e.projectId === projectId && e.idempotencyKey === key) ?? null,
    ),
  };
  const audience = {
    createContact: vi.fn(async (d: { projectId: number; email: string; name?: string | null; phone?: string | null; locale?: string | null; meta?: Record<string, unknown> | null }) => {
      const c = contact({ id: 50, projectId: d.projectId, email: d.email, name: d.name ?? null, phone: d.phone ?? null, locale: d.locale ?? null, meta: d.meta ?? null });
      rows.set(`${c.projectId}:${c.email}`, c);
      return c;
    }),
  };
  const automation = { handleEvent: vi.fn(async () => ({ event: null, duplicate: false })) };
  return { service: new EventIngestionService(contacts, events, audience, automation), contacts, events, audience, automation };
}

describe("EventIngestionService.ingest", () => {
  it("validates the body", async () => {
    const { service } = fakes();
    const e1 = await service.ingest(1, {}).catch((x) => x);
    expect(e1).toBeInstanceOf(FormValidationError);
    expect(Object.keys(e1.fieldErrors).sort()).toEqual(["email", "event"]);
  });

  it("accepts any lowercase event name and refuses malformed ones", async () => {
    const { service } = fakes([contact({ id: 7 })]);
    for (const event of ["trial_started", "invoice.paid", "billing:failed", "a", "x-1", "9lives"]) {
      await expect(service.ingest(1, { event, email: "bob@x.co" })).resolves.toBeDefined();
    }
    for (const event of ["Trial", "_x", "has space", "", "x".repeat(65), "é"]) {
      const e = await service.ingest(1, { event, email: "bob@x.co" }).catch((x) => x);
      expect(e, event).toBeInstanceOf(FormValidationError);
      expect(e.fieldErrors.event, event).toBeDefined();
    }
  });

  it("succeeds with a warning when the automations on the event are drafts or paused", async () => {
    const { service, automation } = fakes([contact({ id: 7 })]);
    automation.handleEvent.mockResolvedValueOnce({
      event: null,
      duplicate: false,
      idleAutomations: [{ id: 2, name: "Onboarding", status: "DRAFT" }],
    } as never);
    const result = await service.ingest(1, { event: "test-ab", email: "bob@x.co" });
    expect(result.warnings).toEqual([
      'No live automation starts on "test-ab": "Onboarding" is a draft. Go live to run it on this event.',
    ]);
    expect((await service.ingest(1, { event: "test-ab", email: "bob@x.co" })).warnings).toEqual([]);
  });

  it("words the warning for one paused automation and for several", () => {
    expect(idleAutomationsWarning("x", [{ name: "W", status: "PAUSED" }])).toBe(
      'No live automation starts on "x": "W" is paused. Resume it to run it on this event.',
    );
    expect(idleAutomationsWarning("x", [{ name: "A", status: "DRAFT" }, { name: "B", status: "PAUSED" }])).toBe(
      'No live automation starts on "x": "A" (draft), "B" (paused). Go live to run them on this event.',
    );
  });

  it("refuses a payload over 32 KB", async () => {
    const { service } = fakes([contact({ id: 7 })]);
    const big = { blob: "x".repeat(33 * 1024) };
    const e = await service.ingest(1, { event: "x", email: "bob@x.co", payload: big }).catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors.payload).toBeDefined();
    await expect(service.ingest(1, { event: "x", email: "bob@x.co", payload: { blob: "x".repeat(1000) } })).resolves.toBeDefined();
  });

  it("contact_added goes through the audience service with its payload and key", async () => {
    const { service, audience, automation } = fakes();
    const { contact: c } = await service.ingest(1, {
      event: "contact_added",
      email: "bob@x.co",
      name: "Bob",
      metadata: { plan: "pro" },
      payload: { source: "landing" },
      idempotencyKey: "k1",
    });
    expect(audience.createContact).toHaveBeenCalledWith(
      { projectId: 1, email: "bob@x.co", name: "Bob", phone: undefined, locale: undefined, meta: { plan: "pro" } },
      { payload: { source: "landing" }, idempotencyKey: "k1" },
    );
    expect(c.id).toBe(50);
    expect(automation.handleEvent).not.toHaveBeenCalled();
  });

  it("contact_updated needs an existing contact, merges metadata and dispatches the payload, not the metadata", async () => {
    const { service, automation } = fakes([contact({ id: 7, projectId: 1, meta: { a: 1, b: 1 } })]);
    await expect(service.ingest(2, { event: "contact_updated", email: "bob@x.co" })).rejects.toBeInstanceOf(NotFoundError);
    const { contact: c } = await service.ingest(1, { event: "contact_updated", email: "bob@x.co", name: "B", metadata: { b: 2 } });
    expect(c.meta).toEqual({ a: 1, b: 2 });
    expect(c.name).toBe("B");
    expect(automation.handleEvent).toHaveBeenCalledWith({
      projectId: 1,
      contactId: 7,
      name: "contact_updated",
      payload: {},
      idempotencyKey: undefined,
    });
  });

  it("tag_added takes tags from payload.tags, unions them and dispatches them", async () => {
    const { service, automation } = fakes([contact({ id: 7, meta: { tags: ["a", "b"], x: 1 } })]);
    const { contact: c } = await service.ingest(1, { event: "tag_added", email: "bob@x.co", payload: { tags: ["b", " c "] } });
    expect(c.meta).toEqual({ tags: ["a", "b", "c"], x: 1 });
    expect(automation.handleEvent).toHaveBeenLastCalledWith(expect.objectContaining({ name: "tag_added", payload: { tags: ["b", "c"] } }));

    for (const payload of [undefined, {}, { tags: [] }, { tags: "a" }, { tags: [1] }, { tags: [""] }]) {
      const e = await service.ingest(1, { event: "tag_added", email: "bob@x.co", payload }).catch((x) => x);
      expect(e, JSON.stringify(payload)).toBeInstanceOf(FormValidationError);
      expect(e.fieldErrors.payload).toBeDefined();
    }
    // metadata.tags is a contact attribute now, not a tag list.
    const e = await service.ingest(1, { event: "tag_added", email: "bob@x.co", metadata: { tags: ["z"] } }).catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
  });

  it("a custom event creates a missing contact, merges attributes of a known one and dispatches its payload", async () => {
    const { service, audience, automation, contacts } = fakes([contact({ id: 7, meta: { a: 1 } })]);

    await service.ingest(1, { event: "order_created", email: "bob@x.co", metadata: { vip: true }, payload: { total: 5 } });
    expect(audience.createContact).not.toHaveBeenCalled();
    expect(contacts.update).toHaveBeenCalledWith(7, { name: undefined, locale: undefined, meta: { a: 1, vip: true } });
    expect(automation.handleEvent).toHaveBeenLastCalledWith({
      projectId: 1,
      contactId: 7,
      name: "order_created",
      payload: { total: 5 },
      idempotencyKey: undefined,
    });

    contacts.update.mockClear();
    await service.ingest(1, { event: "trial_started", email: "bob@x.co" });
    expect(contacts.update).not.toHaveBeenCalled();

    await service.ingest(1, { event: "trial_started", email: "new@x.co", metadata: { plan: "pro" } });
    expect(audience.createContact).toHaveBeenCalledWith({ projectId: 1, email: "new@x.co", name: undefined, locale: undefined, meta: { plan: "pro" } });
    expect(automation.handleEvent).toHaveBeenLastCalledWith(expect.objectContaining({ contactId: 50, name: "trial_started", payload: {} }));
  });

  it("a repeated idempotency key changes and dispatches nothing and returns the contact", async () => {
    const seen = [{ id: 1, projectId: 1, contactId: 7, name: "x", payload: {}, idempotencyKey: "k1", createdAt: new Date() }];
    const { service, automation, contacts } = fakes([contact({ id: 7 })], seen);

    const r = await service.ingest(1, { event: "x", email: "bob@x.co", metadata: { a: 1 } }, { idempotencyKey: "k1" });
    expect(r.duplicate).toBe(true);
    expect(r.contact.id).toBe(7);
    expect(contacts.update).not.toHaveBeenCalled();
    expect(automation.handleEvent).not.toHaveBeenCalled();

    // Another key: a new event.
    const other = await service.ingest(1, { event: "x", email: "bob@x.co", idempotencyKey: "k2" });
    expect(other.duplicate).toBe(false);
    expect(automation.handleEvent).toHaveBeenCalledTimes(1);
  });

  it("the header key wins over the body key and is length-checked", async () => {
    const { service, automation } = fakes([contact({ id: 7 })]);
    await service.ingest(1, { event: "x", email: "bob@x.co", idempotencyKey: "body" }, { idempotencyKey: "header" });
    expect(automation.handleEvent).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: "header" }));

    const e = await service.ingest(1, { event: "x", email: "bob@x.co" }, { idempotencyKey: "k".repeat(256) }).catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors.idempotencyKey).toBeDefined();
  });

  it("reports a duplicate found only at insert time (two requests racing with one key)", async () => {
    const { service, automation } = fakes([contact({ id: 7 })]);
    automation.handleEvent.mockResolvedValueOnce({ event: null, duplicate: true });
    const r = await service.ingest(1, { event: "x", email: "bob@x.co", idempotencyKey: "k1" });
    expect(r.duplicate).toBe(true);
  });
});

describe("EventIngestionService.ingest: phone", () => {
  it("a new contact gets the number in E.164, from contact_added and from a custom event", async () => {
    const a = fakes();
    const added = await a.service.ingest(1, { event: "contact_added", email: "bob@x.co", phone: "+1 (415) 555-2671" });
    expect(a.audience.createContact).toHaveBeenCalledWith(
      expect.objectContaining({ email: "bob@x.co", phone: "+14155552671" }),
      expect.anything(),
    );
    expect(added.contact.phone).toBe("+14155552671");
    expect(added.warnings).toEqual([]);

    const b = fakes();
    const custom = await b.service.ingest(1, { event: "signed_up", email: "bob@x.co", phone: "+380501234567" });
    expect(b.audience.createContact).toHaveBeenCalledWith(expect.objectContaining({ phone: "+380501234567" }));
    expect(custom.contact.phone).toBe("+380501234567");
  });

  it("a known contact's number is set by any event that carries one, and cleared by null", async () => {
    for (const event of ["contact_updated", "order_paid"]) {
      const { service, contacts } = fakes([contact({ id: 7 })]);
      const set = await service.ingest(1, { event, email: "bob@x.co", phone: "+14155552671" });
      expect(set.contact.phone, event).toBe("+14155552671");
      expect(contacts.update.mock.calls[0][1], event).toMatchObject({ phone: "+14155552671" });
      const cleared = await service.ingest(1, { event, email: "bob@x.co", phone: null });
      expect(cleared.contact.phone, event).toBeNull();
    }

    const { service } = fakes([contact({ id: 7, meta: { tags: ["a"] } })]);
    const tagged = await service.ingest(1, { event: "tag_added", email: "bob@x.co", phone: "+14155552671", payload: { tags: ["b"] } });
    expect(tagged.contact).toMatchObject({ phone: "+14155552671", meta: { tags: ["a", "b"] } });
  });

  it("an event without a phone leaves the stored number and writes nothing for it", async () => {
    const { service, contacts } = fakes([contact({ id: 7, phone: "+14155552671" })]);
    const { contact: same } = await service.ingest(1, { event: "order_paid", email: "bob@x.co" });
    expect(contacts.update).not.toHaveBeenCalled();
    expect(same.phone).toBe("+14155552671");

    const { contact: renamed } = await service.ingest(1, { event: "contact_updated", email: "bob@x.co", name: "B" });
    expect(contacts.update.mock.calls[0][1]).not.toHaveProperty("phone");
    expect(renamed.phone).toBe("+14155552671");
  });

  it("a phone that is not a number never fails the event: it is skipped with a warning", async () => {
    for (const phone of ["555-2671", "4155552671", 14155552671, { n: 1 }]) {
      const { service, automation } = fakes([contact({ id: 7, phone: "+14155552671" })]);
      const result = await service.ingest(1, { event: "order_paid", email: "bob@x.co", name: "B", phone, payload: { total: 5 } });
      expect(result.warnings, String(phone)).toEqual([expect.stringMatching(/^phone was not saved/)]);
      // The rest of the contact is saved, the stored number stays, the event is dispatched.
      expect(result.contact).toMatchObject({ name: "B", phone: "+14155552671" });
      expect(automation.handleEvent).toHaveBeenCalledWith(expect.objectContaining({ name: "order_paid", payload: { total: 5 } }));
    }

    const { service, audience } = fakes();
    const created = await service.ingest(1, { event: "contact_added", email: "new@x.co", phone: "nope" });
    expect(audience.createContact).toHaveBeenCalledWith(expect.objectContaining({ email: "new@x.co", phone: undefined }), expect.anything());
    expect(created.warnings).toHaveLength(1);
  });

  it("a repeated idempotency key answers with the same warning and changes nothing", async () => {
    const seen = [{ id: 1, projectId: 1, contactId: 7, name: "order_paid", idempotencyKey: "k1" } as ContactEvent];
    const { service, contacts } = fakes([contact({ id: 7 })], seen);
    const result = await service.ingest(1, { event: "order_paid", email: "bob@x.co", phone: "555", idempotencyKey: "k1" });
    expect(result).toMatchObject({ duplicate: true, warnings: [expect.stringMatching(/^phone was not saved/)] });
    expect(contacts.update).not.toHaveBeenCalled();
  });
});

describe("EventIngestionService.ingest: SMS opt-out", () => {
  const withSuppressions = (seed: Contact[]) => {
    const f = fakes(seed);
    const remove = vi.fn(async () => true);
    const service = new EventIngestionService(f.contacts, f.events, f.audience, f.automation, { remove });
    return { ...f, service, remove };
  };

  it("opts a known contact out, with the time of the choice, and back in", async () => {
    const { service, remove } = withSuppressions([contact({ id: 7, phone: "+14155552671" })]);
    const out = await service.ingest(1, { event: "contact_updated", email: "bob@x.co", smsOptedOut: true });
    expect(out.contact.smsOptedOut).toBe(true);
    expect(out.contact.smsOptedOutAt).toBeInstanceOf(Date);
    expect(remove).not.toHaveBeenCalled();

    const back = await service.ingest(1, { event: "order_paid", email: "bob@x.co", smsOptedOut: false });
    expect(back.contact).toMatchObject({ smsOptedOut: false, smsOptedOutAt: null });
    // Opting back in lifts a block left by a STOP, not one for an invalid number.
    expect(remove).toHaveBeenCalledWith(1, "+14155552671", "OPT_OUT");
  });

  it("repeating the same choice does not move its time, and an event without one changes nothing", async () => {
    const since = new Date("2026-12-01T00:00:00Z");
    const { service, contacts, remove } = withSuppressions([contact({ id: 7, smsOptedOut: true, smsOptedOutAt: since })]);
    const again = await service.ingest(1, { event: "contact_updated", email: "bob@x.co", smsOptedOut: true });
    expect(again.contact.smsOptedOutAt).toEqual(since);
    await service.ingest(1, { event: "order_paid", email: "bob@x.co" });
    expect(contacts.update).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it("a new contact can be created opted out", async () => {
    const { service, audience } = withSuppressions([]);
    await service.ingest(1, { event: "contact_added", email: "new@x.co", phone: "+14155552671", smsOptedOut: true });
    expect(audience.createContact).toHaveBeenCalledWith(
      expect.objectContaining({ smsOptedOut: true, smsOptedOutAt: expect.any(Date) }),
      expect.anything(),
    );
  });

  it("refuses a value that is not true or false", async () => {
    const { service } = withSuppressions([contact({ id: 7 })]);
    const e = await service.ingest(1, { event: "contact_updated", email: "bob@x.co", smsOptedOut: "yes" }).catch((x) => x);
    expect(e).toBeInstanceOf(FormValidationError);
    expect(e.fieldErrors.smsOptedOut).toBeDefined();
  });
});
