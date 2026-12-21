// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { eventNameFrom, fieldDetail, matchByName, type BuilderEvent } from "./options";

const event = (name: string, description: string | null = null): BuilderEvent => ({
  name,
  description,
  fields: [],
  received: false,
  described: description !== null,
});

describe("matchByName", () => {
  const events = [event("plan_upgraded", "Moved off the trial"), event("free_trial_ended"), event("trial_started"), event("paid")];
  const names = (typed: string) => matchByName(events, typed).map((e) => e.name);

  it("offers everything in the given order before anything is typed", () => {
    expect(names("  ")).toEqual(["plan_upgraded", "free_trial_ended", "trial_started", "paid"]);
  });

  it("puts names that start with the text first, then those that have it, then descriptions", () => {
    expect(names("Trial")).toEqual(["trial_started", "free_trial_ended", "plan_upgraded"]);
    expect(names("nothing")).toEqual([]);
  });

  it("finds a field whatever its case: payload keys may have capitals", () => {
    expect(matchByName([{ name: "trialEndsAt", description: null }], "trialends")).toHaveLength(1);
  });
});

describe("eventNameFrom", () => {
  it("makes a valid name of what was typed", () => {
    expect(eventNameFrom("Trial started!")).toBe("trial_started");
    expect(eventNameFrom("invoice.paid")).toBe("invoice.paid");
    expect(eventNameFrom("__x")).toBe("x");
    expect(eventNameFrom("!!!")).toBe("");
    expect(eventNameFrom("a".repeat(80))).toHaveLength(64);
  });
});

describe("fieldDetail", () => {
  it("says the type, and what the field is when it is described", () => {
    expect(fieldDetail({ type: "number", description: "How many days" })).toBe("Number · How many days");
    expect(fieldDetail({ type: "boolean" })).toBe("Yes / no");
  });
});
