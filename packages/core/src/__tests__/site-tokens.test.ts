import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sealTrackingToken } from "../tracking-token";
import {
  openSiteLinkToken,
  openVisitorToken,
  SITE_LINK_PARAM,
  SITE_LINK_TOKEN_DAYS,
  sealSiteLinkToken,
  sealVisitorToken,
  siteIdentitySecret,
  siteIdentityToken,
  VISITOR_TOKEN_DAYS,
  verifySiteIdentity,
  withSiteLinkToken,
} from "../site-tokens";

const SECRET = "server-secret";
const NOW = new Date("2027-01-01T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const later = (ms: number) => new Date(NOW.getTime() + ms);
const anna = { projectId: 1, contactId: 7 };

describe("visitor and link tokens", () => {
  it("open to what was sealed, until they expire", async () => {
    const visitor = await sealVisitorToken(anna, SECRET, NOW);
    expect(await openVisitorToken(visitor, SECRET, later(VISITOR_TOKEN_DAYS * DAY - 1))).toEqual(anna);
    expect(await openVisitorToken(visitor, SECRET, later(VISITOR_TOKEN_DAYS * DAY))).toBeNull();

    const link = await sealSiteLinkToken(anna, SECRET, NOW);
    expect(await openSiteLinkToken(link, SECRET, later(SITE_LINK_TOKEN_DAYS * DAY - 1))).toEqual(anna);
    expect(await openSiteLinkToken(link, SECRET, later(SITE_LINK_TOKEN_DAYS * DAY))).toBeNull();
  });

  it("are not taken for each other, nor for an email's tracking token", async () => {
    const visitor = await sealVisitorToken(anna, SECRET, NOW);
    const link = await sealSiteLinkToken(anna, SECRET, NOW);
    expect(await openSiteLinkToken(visitor, SECRET, NOW)).toBeNull();
    expect(await openVisitorToken(link, SECRET, NOW)).toBeNull();
    const email = await sealTrackingToken({ campaignId: 1, email: "anna@x.io" }, SECRET);
    expect(await openVisitorToken(email, SECRET, NOW)).toBeNull();
    expect(await openSiteLinkToken(email, SECRET, NOW)).toBeNull();
  });

  it("are refused when altered, sealed with another secret, or not strings", async () => {
    const visitor = await sealVisitorToken(anna, SECRET, NOW);
    expect(await openVisitorToken(visitor, "other", NOW)).toBeNull();
    expect(await openVisitorToken(`${visitor.slice(0, -2)}AA`, SECRET, NOW)).toBeNull();
    expect(await openVisitorToken(42, SECRET, NOW)).toBeNull();
    expect(await openVisitorToken("x".repeat(600), SECRET, NOW)).toBeNull();
  });
});

describe("identify tokens", () => {
  it("is what the user's server computes with Node's createHmac", async () => {
    const identity = await siteIdentitySecret("salt", SECRET);
    expect(identity).toMatch(/^sid_[0-9a-f]{64}$/);
    const theirs = createHmac("sha256", identity).update("anna@acme.com").digest("hex");
    expect(await siteIdentityToken(" Anna@Acme.com ", identity)).toBe(theirs);
    expect(await verifySiteIdentity("ANNA@acme.com", theirs, identity)).toBe(true);
    expect(await verifySiteIdentity("anna@acme.com", theirs.toUpperCase(), identity)).toBe(true);
  });

  it("is refused for another address, another secret, or a malformed token", async () => {
    const identity = await siteIdentitySecret("salt", SECRET);
    const token = await siteIdentityToken("anna@acme.com", identity);
    expect(await verifySiteIdentity("bob@acme.com", token, identity)).toBe(false);
    expect(await verifySiteIdentity("anna@acme.com", token, await siteIdentitySecret("other-salt", SECRET))).toBe(false);
    expect(await verifySiteIdentity("anna@acme.com", "abc", identity)).toBe(false);
    expect(await verifySiteIdentity(undefined, token, identity)).toBe(false);
  });

  it("changes with the salt and with the server secret", async () => {
    const base = await siteIdentitySecret("salt", SECRET);
    expect(await siteIdentitySecret("salt2", SECRET)).not.toBe(base);
    expect(await siteIdentitySecret("salt", "other")).not.toBe(base);
  });
});

describe("withSiteLinkToken", () => {
  it("adds the parameter, keeps the rest and replaces an old one", () => {
    expect(withSiteLinkToken("https://acme.com/pricing?plan=pro#faq", "TOKEN")).toBe(
      `https://acme.com/pricing?plan=pro&${SITE_LINK_PARAM}=TOKEN#faq`,
    );
    expect(withSiteLinkToken(`https://acme.com/?${SITE_LINK_PARAM}=old`, "new")).toBe(`https://acme.com/?${SITE_LINK_PARAM}=new`);
  });
});
