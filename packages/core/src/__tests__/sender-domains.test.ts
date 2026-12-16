// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, it, expect } from "vitest";
import { senderDomainOf, senderDomainWarning } from "../sender-domains";

describe("senderDomainOf", () => {
  it("takes the domain of a sender, with or without a name", () => {
    expect(senderDomainOf("Acme <hi@Acme.COM>")).toBe("acme.com");
    expect(senderDomainOf("hi@acme.com.")).toBe("acme.com");
    expect(senderDomainOf("nobody")).toBeNull();
  });
});

describe("senderDomainWarning", () => {
  const DEFAULT = "hello@senlo.io";

  it("says nothing where any sender goes, or when the sender is on a verified domain", () => {
    expect(senderDomainWarning("hi@other.com", DEFAULT, null)).toBeNull();
    expect(senderDomainWarning("hi@Acme.com", DEFAULT, ["acme.com"])).toBeNull();
  });

  it("warns without a verified domain, without a sender and for another domain", () => {
    expect(senderDomainWarning("hi@acme.com", DEFAULT, [])).toMatch(/No sending domain is verified/);
    expect(senderDomainWarning(null, DEFAULT, ["acme.com"])).toMatch(/no sender address.*hello@senlo\.io.*acme\.com/);
    expect(senderDomainWarning("hi@other.com", DEFAULT, ["acme.com", "beta.io"])).toMatch(/hi@other\.com.*acme\.com, beta\.io/);
  });
});
