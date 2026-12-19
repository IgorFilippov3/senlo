// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, it, expect, vi } from "vitest";
import { defaultSenderOf, resolveSender, senderDomainOf, senderDomainWarning } from "../sender-domains";

describe("senderDomainOf", () => {
  it("takes the domain of a sender, with or without a name", () => {
    expect(senderDomainOf("Acme <hi@Acme.COM>")).toBe("acme.com");
    expect(senderDomainOf("hi@acme.com.")).toBe("acme.com");
    expect(senderDomainOf("nobody")).toBeNull();
  });
});

const DEFAULT = "hello@senlo.io";

describe("defaultSenderOf", () => {
  it("is the server's default where any sender goes, else hello@ the first verified domain", () => {
    expect(defaultSenderOf(DEFAULT, null)).toBe(DEFAULT);
    expect(defaultSenderOf(DEFAULT, ["acme.com", "beta.io"])).toBe("hello@acme.com");
    expect(defaultSenderOf(DEFAULT, [])).toBeNull();
  });
});

describe("resolveSender", () => {
  const options = (domains: string[] | null) => {
    const verifiedDomains = vi.fn(async () => domains);
    return { projectId: 7, defaultFromEmail: DEFAULT, senders: { verifiedDomains } };
  };

  it("keeps the email's own sender without looking up domains", async () => {
    const o = options(["acme.com"]);
    expect(await resolveSender("ada@acme.com", o)).toBe("ada@acme.com");
    expect(o.senders.verifiedDomains).not.toHaveBeenCalled();
  });

  it("fills a missing one from the workspace's domain, never with the host's address while there is one", async () => {
    const o = options(["acme.com"]);
    expect(await resolveSender(null, o)).toBe("hello@acme.com");
    expect(await resolveSender("", o)).toBe("hello@acme.com");
    expect(o.senders.verifiedDomains).toHaveBeenCalledWith(7);
  });

  it("falls back to the server's default", async () => {
    expect(await resolveSender(null, options([]))).toBe(DEFAULT);
    expect(await resolveSender(null, options(null))).toBe(DEFAULT);
    expect(await resolveSender(undefined, { projectId: 7, defaultFromEmail: DEFAULT })).toBe(DEFAULT);
  });
});

describe("senderDomainWarning", () => {
  it("says nothing where any sender goes, or when the sender is on a verified domain", () => {
    expect(senderDomainWarning("hi@other.com", null)).toBeNull();
    expect(senderDomainWarning("hi@Acme.com", ["acme.com"])).toBeNull();
  });

  it("says nothing about a missing sender once a domain is verified: the default is on it", () => {
    expect(senderDomainWarning(null, ["acme.com"])).toBeNull();
  });

  it("warns without a verified domain and for another domain", () => {
    expect(senderDomainWarning("hi@acme.com", [])).toMatch(/No sending domain is verified/);
    expect(senderDomainWarning(null, [])).toMatch(/No sending domain is verified/);
    expect(senderDomainWarning("hi@other.com", ["acme.com", "beta.io"])).toMatch(/hi@other\.com.*acme\.com, beta\.io/);
  });
});
