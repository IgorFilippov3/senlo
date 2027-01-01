// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { identifyExamples, trackingStatus } from "@senlo/features";

const at = new Date("2027-01-01T12:00:00Z");

describe("trackingStatus", () => {
  it("goes from not set up to receiving page views", () => {
    expect(trackingStatus({ domains: [], scriptSeenAt: null, firstViewAt: null })).toEqual({ label: "Not set up", variant: "outline" });
    expect(trackingStatus({ domains: ["acme.com"], scriptSeenAt: null, firstViewAt: null }).label).toBe("Waiting for the script");
    expect(trackingStatus({ domains: ["acme.com"], scriptSeenAt: at, firstViewAt: null })).toEqual({ label: "Script found", variant: "warning" });
    expect(trackingStatus({ domains: ["acme.com"], scriptSeenAt: at, firstViewAt: at })).toEqual({ label: "Receiving page views", variant: "success" });
  });
});

describe("identifyExamples", () => {
  it("sign the lower-cased, trimmed address with the secret from the environment, in every language", () => {
    for (const { code } of identifyExamples()) {
      expect(code).toContain("SENLO_IDENTITY_SECRET");
      expect(code).toMatch(/sha256/);
      expect(code).toMatch(/lower/i);
      expect(code).toMatch(/trim|strip/);
    }
  });
});
