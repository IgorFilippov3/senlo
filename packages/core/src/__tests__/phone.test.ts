// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { normalizePhone, readPhoneField } from "../phone";
import { validateWorkflowGraph } from "../workflow-graph";

describe("normalizePhone", () => {
  it.each([
    ["+14155552671", "+14155552671"],
    ["+1 (415) 555-2671", "+14155552671"],
    [" +380 50 123 45 67 ", "+380501234567"],
    ["+44.20.7946.0958", "+442079460958"],
    ["+38267 123456", "+38267123456"],
    ["+1234567", "+1234567"], // 7 digits, the shortest
    ["+123456789012345", "+123456789012345"], // 15, the longest
  ])("%s is %s", (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each([
    "4155552671", // no + and country code: nothing to assume
    "0038267123456",
    "+0123456789", // a country code never starts with 0
    "+123456", // too short
    "+1234567890123456", // too long
    "+1415555CALL",
    "+1 415 555 2671 ext. 5",
    "++14155552671",
    "",
    "+",
  ])("%s is refused", (input) => {
    expect(normalizePhone(input)).toBeNull();
  });

  it("refuses anything that is not text", () => {
    for (const input of [14155552671, null, undefined, {}, ["+14155552671"], true]) {
      expect(normalizePhone(input)).toBeNull();
    }
  });
});

describe("readPhoneField", () => {
  it("absent: nothing to do", () => {
    expect(readPhoneField(undefined)).toEqual({});
  });

  it("null or empty text clears the number", () => {
    expect(readPhoneField(null)).toEqual({ phone: null });
    expect(readPhoneField("")).toEqual({ phone: null });
    expect(readPhoneField("   ")).toEqual({ phone: null });
  });

  it("a number comes back in E.164", () => {
    expect(readPhoneField("+1 415 555 2671")).toEqual({ phone: "+14155552671" });
  });

  it("anything else is a warning and no phone", () => {
    for (const value of ["555-2671", 14155552671, {}, "{{event.phone}}"]) {
      const read = readPhoneField(value);
      expect(read.phone).toBeUndefined();
      expect(read.warning).toMatch(/phone was not saved.*E\.164/);
    }
  });
});

describe("go-live check of an Update contact step's phone", () => {
  const reasons = (updates: unknown) => {
    const check = validateWorkflowGraph(
      [
        { id: "t", type: "trigger", data: { event: "x" } },
        { id: "u", type: "update_contact", data: { updates } },
      ],
      [{ source: "t", target: "u" }],
    );
    // Only this check's reasons: the graph is not a complete automation.
    return check.valid ? [] : check.reasons.filter((r) => r.includes("phone"));
  };

  it("passes a number, a cleared number and a step without one", () => {
    expect(reasons({ phone: "+1 415 555 2671" })).toEqual([]);
    expect(reasons({ phone: null })).toEqual([]);
    expect(reasons({ plan: "pro" })).toEqual([]);
    expect(reasons(undefined)).toEqual([]);
  });

  it("refuses a phone that is not E.164", () => {
    expect(reasons({ phone: "555-2671" })).toEqual([expect.stringMatching(/^An Update contact step has a phone that is not a number/)]);
  });
});
