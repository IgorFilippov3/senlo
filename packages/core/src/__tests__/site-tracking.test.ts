import { describe, expect, it, vi } from "vitest";
import type { Project } from "../domain";
import { FormValidationError, NotFoundError } from "../errors";
import { generateSiteKey, SiteTrackingService } from "../services/siteTrackingService";
import {
  isSiteKey,
  MAX_PAGE_PATH_LENGTH,
  MAX_SITE_DOMAINS,
  normalizePagePath,
  normalizeSiteDomain,
  siteOriginAllowed,
  type SiteTracking,
} from "../site-tracking";

describe("normalizeSiteDomain", () => {
  it.each([
    ["example.com", "example.com"],
    ["  Example.COM ", "example.com"],
    ["https://app.example.com/pricing?x=1", "app.example.com"],
    ["http://example.com:8080", "example.com"],
    ["example.com.", "example.com"],
    ["*.example.com", "*.example.com"],
    ["https://*.Example.com/", "*.example.com"],
    ["localhost:3000", "localhost"],
    ["xn--80ak6aa92e.com", "xn--80ak6aa92e.com"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeSiteDomain(input)).toBe(expected);
  });

  it.each(["", "   ", "com", "*.com", "*", "exa mple.com", "-bad.com", "bad-.com", "a..com", "ex_ample.com", "*.*.example.com"])(
    "refuses %j",
    (input) => {
      expect(normalizeSiteDomain(input)).toBeNull();
    },
  );
});

describe("normalizePagePath", () => {
  it.each([
    ["https://acme.com/Pricing/?ref=x#plans", "/Pricing"],
    ["https://acme.com", "/"],
    ["https://acme.com/", "/"],
    ["/docs/intro", "/docs/intro"],
    ["/docs//intro///", "/docs/intro"],
    ["/?token=secret", "/"],
    ["http://localhost:3000/app", "/app"],
    ["  /pricing  ", "/pricing"],
  ])("%s → %s", (input, expected) => {
    expect(normalizePagePath(input)).toBe(expected);
  });

  it.each(["", "pricing", "javascript:alert(1)", "ftp://acme.com/x", "mailto:a@b.c", 42, null])("refuses %j", (input) => {
    expect(normalizePagePath(input)).toBeNull();
  });

  it("cuts a very long path", () => {
    expect(normalizePagePath(`/${"a".repeat(MAX_PAGE_PATH_LENGTH + 100)}`)).toHaveLength(MAX_PAGE_PATH_LENGTH);
  });
});

describe("siteOriginAllowed", () => {
  const domains = ["example.com", "*.acme.io", "localhost"];

  it("matches an exact host, a subdomain of a wildcard, and localhost on any port", () => {
    expect(siteOriginAllowed("https://example.com", domains)).toBe(true);
    expect(siteOriginAllowed("https://app.acme.io", domains)).toBe(true);
    expect(siteOriginAllowed("https://a.b.acme.io", domains)).toBe(true);
    expect(siteOriginAllowed("http://localhost:5173", domains)).toBe(true);
  });

  it("refuses what is not on the list", () => {
    expect(siteOriginAllowed("https://www.example.com", domains)).toBe(false);
    expect(siteOriginAllowed("https://acme.io", domains)).toBe(false);
    expect(siteOriginAllowed("https://evilacme.io", domains)).toBe(false);
    expect(siteOriginAllowed("https://example.com.evil.net", domains)).toBe(false);
  });

  it("refuses a missing, opaque or non-web origin", () => {
    expect(siteOriginAllowed(null, domains)).toBe(false);
    expect(siteOriginAllowed("null", domains)).toBe(false);
    expect(siteOriginAllowed("file:///tmp/x.html", domains)).toBe(false);
    expect(siteOriginAllowed("https://example.com", [])).toBe(false);
  });
});

describe("site keys", () => {
  it("are pk_ and 24 base32 characters, different each time", () => {
    const a = generateSiteKey();
    expect(isSiteKey(a)).toBe(true);
    expect(a).toHaveLength(27);
    expect(generateSiteKey()).not.toBe(a);
  });

  it("are told apart from secret keys and junk", () => {
    expect(isSiteKey("snl_abcdefghijklmnopqrstuvwx")).toBe(false);
    expect(isSiteKey("pk_ABCDEFGHIJKLMNOPQRSTUVWX")).toBe(false);
    expect(isSiteKey("pk_short")).toBe(false);
    expect(isSiteKey(42)).toBe(false);
  });
});

describe("SiteTrackingService", () => {
  function setup() {
    const rows = new Map<number, SiteTracking>();
    const at = new Date("2027-01-01T12:00:00Z");
    const siteTracking = {
      findByProject: vi.fn(async (id: number) => rows.get(id) ?? null),
      findByKey: vi.fn(async (key: string) => [...rows.values()].find((r) => r.key === key) ?? null),
      create: vi.fn(async (projectId: number, key: string, identitySalt: string) => {
        if (!rows.has(projectId)) {
          rows.set(projectId, { projectId, key, identitySalt, domains: [], scriptSeenAt: null, firstViewAt: null, createdAt: at, updatedAt: at });
        }
        return rows.get(projectId)!;
      }),
      setKey: vi.fn(async (id: number, key: string) => (rows.has(id) ? (rows.set(id, { ...rows.get(id)!, key }), rows.get(id)!) : null)),
      setIdentitySalt: vi.fn(async (id: number, identitySalt: string) =>
        rows.has(id) ? (rows.set(id, { ...rows.get(id)!, identitySalt }), rows.get(id)!) : null,
      ),
      setDomains: vi.fn(async (id: number, domains: string[]) =>
        rows.has(id) ? (rows.set(id, { ...rows.get(id)!, domains }), rows.get(id)!) : null,
      ),
      markScriptSeen: vi.fn(async () => {}),
      markFirstView: vi.fn(async () => {}),
    };
    const projects = { findById: async (id: number) => (id === 1 ? ({ id: 1, userId: "alice" } as Project) : null) };
    let n = 0;
    let m = 0;
    const keys = ["pk_aaaaaaaaaaaaaaaaaaaaaaaa", "pk_bbbbbbbbbbbbbbbbbbbbbbbb", "pk_cccccccccccccccccccccccc"];
    const service = new SiteTrackingService(
      { projects, siteTracking },
      { linkSigningSecret: "server-secret", appUrl: "https://app.example.com" },
      undefined,
      { generate: { key: () => keys[n++], salt: () => `salt-${m++}` }, resolveBaseUrl: async (id) => `https://ws${id}.example.com/` },
    );
    return { service, siteTracking, rows };
  }

  it("makes the settings on first look and returns the same ones after, with the secret instead of the salt", async () => {
    const { service, siteTracking } = setup();
    const first = await service.get("alice", 1);
    expect(first).toMatchObject({ projectId: 1, key: "pk_aaaaaaaaaaaaaaaaaaaaaaaa", domains: [] });
    expect(first.identitySecret).toMatch(/^sid_[0-9a-f]{64}$/);
    expect(first).not.toHaveProperty("identitySalt");
    expect(first.scriptUrl).toBe("https://ws1.example.com/s.js");
    expect((await service.get("alice", 1)).identitySecret).toBe(first.identitySecret);
    expect((await service.get("alice", 1)).key).toBe(first.key);
    expect(siteTracking.create).toHaveBeenCalledTimes(1);
  });

  it("keeps other users and unknown workspaces out", async () => {
    const { service } = setup();
    await expect(service.get("bob", 1)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.get("alice", 2)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.setDomains("bob", 1, { domains: ["example.com"] })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("saves domains normalized and without duplicates", async () => {
    const { service } = setup();
    const saved = await service.setDomains("alice", 1, {
      domains: ["https://Example.com/", "example.com", "", "*.acme.io"],
    });
    expect(saved.domains).toEqual(["example.com", "*.acme.io"]);
  });

  it("refuses a list with a bad domain, or too many", async () => {
    const { service } = setup();
    await expect(service.setDomains("alice", 1, { domains: ["example.com", "not a domain"] })).rejects.toBeInstanceOf(
      FormValidationError,
    );
    const many = Array.from({ length: MAX_SITE_DOMAINS + 1 }, (_, i) => `s${i}.example.com`);
    await expect(service.setDomains("alice", 1, { domains: many })).rejects.toBeInstanceOf(FormValidationError);
  });

  it("rotates the key, and the old one no longer resolves", async () => {
    const { service } = setup();
    const before = await service.get("alice", 1);
    const after = await service.rotateKey("alice", 1);
    expect(after.key).not.toBe(before.key);
    expect(await service.resolveKey(before.key)).toBeNull();
    expect(await service.resolveKey(after.key)).toMatchObject({ projectId: 1 });
  });

  it("rotates the identity secret without touching the key", async () => {
    const { service } = setup();
    const before = await service.get("alice", 1);
    const after = await service.rotateIdentitySecret("alice", 1);
    expect(after.identitySecret).not.toBe(before.identitySecret);
    expect(after.key).toBe(before.key);
    await expect(service.rotateIdentitySecret("bob", 1)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("resolves only well-formed site keys, without looking up anything else", async () => {
    const { service, siteTracking } = setup();
    expect(await service.resolveKey("snl_secret")).toBeNull();
    expect(await service.resolveKey(undefined)).toBeNull();
    expect(siteTracking.findByKey).not.toHaveBeenCalled();
  });
});
