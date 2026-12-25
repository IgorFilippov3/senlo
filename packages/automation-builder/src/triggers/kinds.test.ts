// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { RESERVED_EVENT_NAMES, SYSTEM_EVENT_TYPES } from "@senlo/core";
import { describe, expect, it } from "vitest";
import { OFFERED_TRIGGER_KINDS, TRIGGER_KINDS, changeTriggerKind, chooseAppEvent, triggerKindOf } from "./kinds";

const contactRule = { source: "contact", path: "plan", operator: "eq", value: "pro" };
const eventRule = { source: "event", path: "amount", operator: "gte", value: 100 };

/** As the builder's store applies a change, and as it is saved: without what is undefined. */
const applied = (data: Record<string, unknown>, change: Record<string, unknown>) =>
  Object.fromEntries(Object.entries({ ...data, ...change }).filter(([, value]) => value !== undefined));

describe("triggerKindOf", () => {
  it("opens the settings of what is chosen, and the list when nothing is", () => {
    expect(triggerKindOf({})).toBeNull();
    expect(triggerKindOf({ event: "" })).toBeNull();
    for (const event of [...SYSTEM_EVENT_TYPES, ...RESERVED_EVENT_NAMES]) expect(triggerKindOf({ event })).toBe(event);
    expect(triggerKindOf({ event: "signed_up" })).toBe("custom");
  });

  it("tells a service's event from the same one sent by the user's app", () => {
    expect(triggerKindOf({ event: "payment_failed", provider: "stripe" })).toBe("external");
    expect(triggerKindOf({ event: "payment_failed" })).toBe("custom");
  });

  it("takes an event named like a kind, or like something every object has, for a custom one", () => {
    for (const event of ["external", "custom", "constructor"]) expect(triggerKindOf({ event })).toBe("custom");
  });
});

describe("the list of triggers", () => {
  it("offers each of Senlo's own events, a custom one and an app's, each once", () => {
    expect([...OFFERED_TRIGGER_KINDS].sort()).toEqual([...SYSTEM_EVENT_TYPES, ...RESERVED_EVENT_NAMES, "custom", "external"].sort());
    for (const kind of OFFERED_TRIGGER_KINDS) expect(TRIGGER_KINDS[kind].description).not.toBe("");
  });
});

describe("changeTriggerKind", () => {
  it("sets the new kind, whose settings then open", () => {
    for (const kind of OFFERED_TRIGGER_KINDS.filter((k) => k !== "external")) {
      const data = applied({ event: "signed_up" }, changeTriggerKind({ event: "signed_up" }, kind));
      expect(triggerKindOf(data)).toBe(kind === "custom" ? null : kind);
    }
  });

  it("leaves nothing of the kind before", () => {
    const change = (data: Record<string, unknown>, kind: Parameters<typeof changeTriggerKind>[1]) => applied(data, changeTriggerKind(data, kind));
    expect(change({ event: "tag_added", tag: "vip" }, "contact_added")).toEqual({ event: "contact_added" });
    expect(change({ event: "payment_failed", provider: "stripe" }, "custom")).toEqual({ event: "" });
    expect(change({ event: "segment_entered", segmentId: 5 }, "tag_added")).toEqual({ event: "tag_added" });
    expect(change({ event: "event_stopped", stoppedEvent: "logged_in", days: 30 }, "contact_added")).toEqual({ event: "contact_added" });
    expect(change({ event: "contact_added" }, "event_stopped")).toEqual({ event: "event_stopped", stoppedEvent: "", days: 14 });
  });

  it("keeps the segment between entering and leaving it, and the label", () => {
    const data = { event: "segment_entered", segmentId: 5, label: "Paying" };
    expect(applied(data, changeTriggerKind(data, "segment_exited"))).toEqual({ event: "segment_exited", segmentId: 5, label: "Paying" });
  });

  it("keeps filters about the contact, not those about the event before", () => {
    const filtersAfter = (rules: unknown[]) => changeTriggerKind({ event: "order_created", filters: { op: "and", rules } }, "tag_added").filters;
    expect(filtersAfter([contactRule])).toEqual({ op: "and", rules: [contactRule] });
    expect(filtersAfter([contactRule, eventRule])).toBeUndefined();
    expect(filtersAfter([contactRule, { op: "or", rules: [eventRule] }])).toBeUndefined();
  });
});

describe("chooseAppEvent", () => {
  it("names the app and its event, and leaves nothing of the trigger before", () => {
    const data = { event: "tag_added", tag: "vip", label: "Dunning" };
    const next = applied(data, chooseAppEvent(data, "stripe", "payment_failed"));
    expect(next).toEqual({ event: "payment_failed", provider: "stripe", label: "Dunning" });
    expect(triggerKindOf(next)).toBe("external");
  });

  it("keeps filters on what both events of an app carry", () => {
    const filtersAfter = (event: "payment_succeeded" | "refund_issued", path: string, provider?: string) =>
      chooseAppEvent({ event: "payment_failed", provider, filters: { op: "and", rules: [{ ...eventRule, path }] } }, "paddle", event).filters;
    expect(filtersAfter("payment_succeeded", "amount", "stripe")).toBeDefined();
    expect(filtersAfter("payment_succeeded", "update_url", "stripe")).toBeUndefined();
    // The user's own event may mean something else by the same name.
    expect(filtersAfter("refund_issued", "amount")).toBeUndefined();
  });
});
