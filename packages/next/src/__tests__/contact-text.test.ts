// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { ContactTimelineEntry } from "@senlo/core";
import { contactFacts, groupByDay, planText, runOutcome } from "@senlo/features";

describe("planText", () => {
  it("says the plan, and the subscription's state when it is not simply active", () => {
    expect(planText({ billing_plan: "Pro", billing_status: "active" })).toBe("Pro");
    expect(planText({ billing_plan: "Pro", billing_status: "trialing" })).toBe("Pro, on trial");
    expect(planText({ billing_status: "canceled" })).toBe("Canceled");
    expect(planText({ billing_plan: null, billing_status: null })).toBeNull();
    expect(planText(null)).toBeNull();
  });
});

describe("contactFacts", () => {
  it("splits what the billing service says from the app's own attributes", () => {
    const { billing, attributes } = contactFacts({
      role: "admin",
      billing_mrr: 29.5,
      billing_currency: "USD",
      billing_plan: "Pro",
      billing_customer_since: "2026-01-05T23:30:00Z",
      tags: ["beta", "vip"],
      address: { city: "Budva" },
      empty: "",
    });
    expect(billing.map((f) => [f.label, f.value])).toEqual([
      ["Plan", "Pro"],
      ["Monthly revenue", "29.5 USD"],
      ["Customer since", "Jan 5, 2026"],
    ]);
    expect(attributes.map((f) => [f.label, f.value])).toEqual([
      ["address", '{"city":"Budva"}'],
      ["role", "admin"],
      ["tags", "beta, vip"],
    ]);
  });

  it("shows a value it does not understand as it is", () => {
    expect(contactFacts({ billing_status: "weird", billing_customer_since: "soon" }).billing.map((f) => f.value)).toEqual(["weird", "soon"]);
    expect(contactFacts(null)).toEqual({ billing: [], attributes: [] });
  });
});

describe("the timeline's text", () => {
  it("says why a run ended, or how it stands", () => {
    expect(runOutcome({ status: "COMPLETED", exitReason: "goal" })).toBe("reached the goal");
    expect(runOutcome({ status: "RUNNING", exitReason: null })).toBe("in progress");
  });

  it("groups entries by day in their order", () => {
    const at = (day: number, hour: number): ContactTimelineEntry => ({
      kind: "event",
      id: day * 100 + hour,
      at: new Date(2026, 11, day, hour),
      name: "e",
      payload: {},
    });
    expect(groupByDay([at(24, 12), at(24, 9), at(22, 9)]).map((d) => [d.day, d.entries.length])).toEqual([
      ["December 24, 2026", 2],
      ["December 22, 2026", 1],
    ]);
  });
});
