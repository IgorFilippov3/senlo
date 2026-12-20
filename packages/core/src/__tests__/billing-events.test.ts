// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { BILLING_EVENT_INFO, BILLING_EVENT_TYPES, billingMoney, monthlyAmount, type BillingEventType } from "../billing-events";
import { CreateEventDefinitionSchema } from "../event-definition-schema";
import { WORKFLOW_TEMPLATES } from "../workflow-templates";

const fieldNames = (name: BillingEventType) => BILLING_EVENT_INFO[name].fields.map((f) => f.name);
const isBilling = (name: string): name is BillingEventType => (BILLING_EVENT_TYPES as readonly string[]).includes(name);

describe("billing events", () => {
  it.each(BILLING_EVENT_TYPES)("%s can be described in the registry and carries the common fields", (name) => {
    const { description, fields } = BILLING_EVENT_INFO[name];
    expect(CreateEventDefinitionSchema.parse({ name, description, fields })).toMatchObject({ name, description, fields });
    expect(fieldNames(name)).toEqual(
      expect.arrayContaining(["amount", "currency", "plan", "interval", "interval_count", "provider"]),
    );
  });

  it("are the events the billing templates wait for, with the fields they read", () => {
    const used = WORKFLOW_TEMPLATES.flatMap((t) => t.events).filter((e) => isBilling(e.name));
    expect(new Set(used.map((e) => e.name))).toEqual(
      new Set(["trial_started", "subscription_started", "payment_failed", "payment_succeeded", "subscription_canceled"]),
    );
    for (const { name, payload } of used) {
      const types = new Map(BILLING_EVENT_INFO[name as BillingEventType].fields.map((f) => [f.name, f.type]));
      for (const [field, value] of Object.entries(payload ?? {})) {
        expect(types.has(field), `${name}.${field}`).toBe(true);
        expect(typeof value, `${name}.${field}`).toBe(types.get(field) === "number" ? "number" : "string");
      }
    }
  });
});

describe("billingMoney", () => {
  it("turns the smallest unit into the main one", () => {
    expect(billingMoney(2900, "usd")).toEqual({ amount: 29, currency: "USD" });
    expect(billingMoney(2999, "EUR")).toEqual({ amount: 29.99, currency: "EUR" });
    // Paddle sends strings.
    expect(billingMoney("1050", "USD")).toEqual({ amount: 10.5, currency: "USD" });
    expect(billingMoney(0, "USD")).toEqual({ amount: 0, currency: "USD" });
  });

  it("knows the currencies that do not have two decimals", () => {
    expect(billingMoney(500, "jpy")).toEqual({ amount: 500, currency: "JPY" });
    expect(billingMoney("1000", "CLP")).toEqual({ amount: 1000, currency: "CLP" });
    expect(billingMoney(5120, "kwd")).toEqual({ amount: 5.12, currency: "KWD" });
    // No decimals in life, two in Stripe's API.
    expect(billingMoney(500, "isk")).toEqual({ amount: 5, currency: "ISK" });
    expect(billingMoney(500, "ugx")).toEqual({ amount: 5, currency: "UGX" });
  });

  it("gives null rather than a wrong amount", () => {
    expect(billingMoney(null, "USD")).toEqual({ amount: null, currency: "USD" });
    expect(billingMoney("", "USD")).toEqual({ amount: null, currency: "USD" });
    expect(billingMoney("abc", "USD")).toEqual({ amount: null, currency: "USD" });
    expect(billingMoney(2900, null)).toEqual({ amount: null, currency: null });
  });
});

describe("monthlyAmount", () => {
  it("spreads a price over its billing period", () => {
    expect(monthlyAmount(29, "USD", "month")).toBe(29);
    expect(monthlyAmount(290, "USD", "year")).toBe(24.17);
    expect(monthlyAmount(87, "USD", "month", 3)).toBe(29);
    expect(monthlyAmount(10, "USD", "week")).toBe(43.33);
    expect(monthlyAmount(1, "USD", "day")).toBe(30.42);
  });

  it("rounds to what the currency has", () => {
    expect(monthlyAmount(10000, "JPY", "year")).toBe(833);
    expect(monthlyAmount(100, "KWD", "year")).toBe(8.333);
  });
});
