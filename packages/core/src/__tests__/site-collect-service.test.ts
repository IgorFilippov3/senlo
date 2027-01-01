import { describe, expect, it, vi } from "vitest";
import type { Campaign, Contact } from "../domain";
import { MAX_COLLECT_VIEWS, SiteCollectService } from "../services/siteCollectService";
import { LAST_SEEN_INTERVAL_MS, type SiteTracking } from "../site-tracking";
import {
  openSiteLinkToken,
  openVisitorToken,
  SITE_LINK_PARAM,
  sealSiteLinkToken,
  sealVisitorToken,
  siteIdentitySecret,
  siteIdentityToken,
} from "../site-tokens";

const SECRET = "server-secret";
const KEY = "pk_aaaaaaaaaaaaaaaaaaaaaaaa";
const NOW = new Date("2027-01-01T12:00:00Z");
const ORIGIN = "https://acme.com";
const HOUR = 60 * 60 * 1000;

const contact = (id: number, email: string, projectId = 1): Contact =>
  ({ id, projectId, email, unsubscribed: false, createdAt: NOW }) as Contact;

function setup(over: Partial<SiteTracking> = {}) {
  const tracking: SiteTracking = {
    projectId: 1,
    key: KEY,
    identitySalt: "salt",
    domains: ["acme.com", "*.acme.com"],
    scriptSeenAt: null,
    firstViewAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
  const people = [contact(7, "anna@acme.com"), contact(8, "bob@acme.com"), contact(9, "eve@other.com", 2)];
  const siteTracking = {
    findByProject: vi.fn(async (id: number) => (id === 1 ? tracking : null)),
    findByKey: vi.fn(async (key: string) => (key === KEY ? tracking : null)),
    create: vi.fn(),
    setKey: vi.fn(),
    setIdentitySalt: vi.fn(),
    setDomains: vi.fn(),
    markScriptSeen: vi.fn(async () => {}),
    markFirstView: vi.fn(async () => {}),
  };
  const pageViews = {
    record: vi.fn(async (views: unknown[]) => views.length),
    touchLastSeen: vi.fn(async () => {}),
  };
  const contacts = {
    findById: vi.fn(async (id: number) => people.find((p) => p.id === id) ?? null),
    findByEmailAnyCase: vi.fn(
      async (projectId: number, email: string) =>
        people.find((p) => p.projectId === projectId && p.email === email.toLowerCase()) ?? null,
    ),
  };
  const campaigns = {
    findById: vi.fn(async (id: number) => (id === 5 ? ({ id: 5, projectId: 1 } as Campaign) : null)),
  };
  const service = new SiteCollectService({ siteTracking, pageViews, contacts, campaigns }, { linkSigningSecret: SECRET });
  return { service, siteTracking, pageViews, contacts };
}

const identify = async (email: string) => ({
  email,
  token: await siteIdentityToken(email, await siteIdentitySecret("salt", SECRET)),
});

describe("SiteCollectService.collect", () => {
  it("refuses what is not a collect request, an unknown key, or a site off the list", async () => {
    const { service, siteTracking } = setup();
    expect(await service.collect(null, ORIGIN, NOW)).toEqual({ status: "invalid" });
    expect(await service.collect({ key: "snl_secret" }, ORIGIN, NOW)).toEqual({ status: "invalid" });
    expect(await service.collect({ key: "pk_bbbbbbbbbbbbbbbbbbbbbbbb" }, ORIGIN, NOW)).toEqual({ status: "forbidden" });
    expect(await service.collect({ key: KEY }, "https://evil.com", NOW)).toEqual({ status: "forbidden" });
    expect(await service.collect({ key: KEY }, null, NOW)).toEqual({ status: "forbidden" });
    expect(siteTracking.markScriptSeen).not.toHaveBeenCalled();
  });

  it("notes the script on the first request from an allowed site, and stores nothing for a stranger", async () => {
    const { service, siteTracking, pageViews } = setup();
    const result = await service.collect({ key: KEY, views: [{ path: "/pricing" }] }, "https://app.acme.com", NOW);
    expect(result).toEqual({ status: "ok", allowOrigin: "https://app.acme.com", visitor: null, stored: 0 });
    expect(siteTracking.markScriptSeen).toHaveBeenCalledWith(1, NOW);
    expect(pageViews.record).not.toHaveBeenCalled();
  });

  it("does not take an address on its own, nor one that does not match the token", async () => {
    const { service, pageViews } = setup();
    const anna = await identify("anna@acme.com");
    expect(await service.collect({ key: KEY, identify: { email: "anna@acme.com" } }, ORIGIN, NOW)).toMatchObject({ visitor: null });
    expect(await service.collect({ key: KEY, identify: { ...anna, email: "bob@acme.com" } }, ORIGIN, NOW)).toMatchObject({ visitor: null });
    expect(pageViews.record).not.toHaveBeenCalled();
  });

  it("recognises identify(), stores the views and hands out a visitor token", async () => {
    const { service, pageViews, siteTracking } = setup();
    const result = await service.collect(
      { key: KEY, identify: await identify("Anna@Acme.com"), views: [{ path: "https://acme.com/pricing/?ref=x", at: NOW.getTime() - HOUR }, { path: "/" }] },
      ORIGIN,
      NOW,
    );
    expect(result).toMatchObject({ status: "ok", stored: 2 });
    expect(await openVisitorToken((result as { visitor: string }).visitor, SECRET, NOW)).toEqual({ projectId: 1, contactId: 7 });
    expect(pageViews.record).toHaveBeenCalledWith([
      { projectId: 1, contactId: 7, path: "/pricing", createdAt: new Date(NOW.getTime() - HOUR) },
      { projectId: 1, contactId: 7, path: "/", createdAt: NOW },
    ]);
    expect(pageViews.touchLastSeen).toHaveBeenCalledWith(7, NOW, LAST_SEEN_INTERVAL_MS);
    expect(siteTracking.markFirstView).toHaveBeenCalledWith(1, NOW);
  });

  it("never creates a contact: an identified address that is not one is a stranger", async () => {
    const { service } = setup();
    expect(await service.collect({ key: KEY, identify: await identify("new@acme.com") }, ORIGIN, NOW)).toMatchObject({ visitor: null });
  });

  it("keeps the visitor token it was sent, and forgets one whose contact is gone or in another workspace", async () => {
    const { service } = setup();
    const visitor = await sealVisitorToken({ projectId: 1, contactId: 7 }, SECRET, NOW);
    expect(await service.collect({ key: KEY, visitor, views: [{ path: "/a" }] }, ORIGIN, NOW)).toMatchObject({ visitor, stored: 1 });

    const gone = await sealVisitorToken({ projectId: 1, contactId: 99 }, SECRET, NOW);
    expect(await service.collect({ key: KEY, visitor: gone }, ORIGIN, NOW)).toMatchObject({ visitor: null });
    const elsewhere = await sealVisitorToken({ projectId: 2, contactId: 9 }, SECRET, NOW);
    expect(await service.collect({ key: KEY, visitor: elsewhere }, ORIGIN, NOW)).toMatchObject({ visitor: null });
  });

  it("lets identify() win over the visitor token, and the visitor token over a link", async () => {
    const { service } = setup();
    const annaVisitor = await sealVisitorToken({ projectId: 1, contactId: 7 }, SECRET, NOW);
    const bobLink = await sealSiteLinkToken({ projectId: 1, contactId: 8 }, SECRET, NOW);

    const switched = await service.collect({ key: KEY, visitor: annaVisitor, identify: await identify("bob@acme.com") }, ORIGIN, NOW);
    expect(await openVisitorToken((switched as { visitor: string }).visitor, SECRET, NOW)).toMatchObject({ contactId: 8 });

    // A forwarded email does not take over Anna's browser.
    expect(await service.collect({ key: KEY, visitor: annaVisitor, link: bobLink }, ORIGIN, NOW)).toMatchObject({ visitor: annaVisitor });

    const fromLink = await service.collect({ key: KEY, link: bobLink }, ORIGIN, NOW);
    expect(await openVisitorToken((fromLink as { visitor: string }).visitor, SECRET, NOW)).toMatchObject({ contactId: 8 });
  });

  it("ignores an expired link", async () => {
    const { service } = setup();
    const old = await sealSiteLinkToken({ projectId: 1, contactId: 8 }, SECRET, new Date(NOW.getTime() - 8 * 24 * HOUR));
    expect(await service.collect({ key: KEY, link: old }, ORIGIN, NOW)).toMatchObject({ visitor: null });
  });

  it("keeps bad paths out, caps the batch and trusts a view's time only near now", async () => {
    const { service, pageViews, siteTracking } = setup({ firstViewAt: NOW, scriptSeenAt: NOW });
    const visitor = await sealVisitorToken({ projectId: 1, contactId: 7 }, SECRET, NOW);
    const views = [
      { path: "javascript:alert(1)" },
      { path: "/old", at: NOW.getTime() - 48 * HOUR },
      { path: "/future", at: NOW.getTime() + HOUR },
      ...Array.from({ length: MAX_COLLECT_VIEWS }, (_, i) => ({ path: `/p${i}` })),
    ];
    const result = await service.collect({ key: KEY, visitor, views }, ORIGIN, NOW);
    const stored = pageViews.record.mock.calls[0][0] as Array<{ path: string; createdAt: Date }>;
    expect(stored).toHaveLength(MAX_COLLECT_VIEWS - 1);
    expect(stored.slice(0, 2)).toEqual([
      expect.objectContaining({ path: "/old", createdAt: NOW }),
      expect.objectContaining({ path: "/future", createdAt: NOW }),
    ]);
    expect(result).toMatchObject({ stored: MAX_COLLECT_VIEWS - 1 });
    expect(siteTracking.markFirstView).not.toHaveBeenCalled();
    expect(siteTracking.markScriptSeen).not.toHaveBeenCalled();
  });
});

describe("SiteCollectService.clickDestination", () => {
  it("adds a link token to a link to the workspace's site", async () => {
    const { service } = setup();
    const url = await service.clickDestination(5, "anna@acme.com", "https://www.acme.com/pricing?x=1", NOW);
    const token = new URL(url).searchParams.get(SITE_LINK_PARAM);
    expect(new URL(url).searchParams.get("x")).toBe("1");
    expect(await openSiteLinkToken(token, SECRET, NOW)).toEqual({ projectId: 1, contactId: 7 });
  });

  it("leaves the link alone elsewhere, for a stranger, or when anything is missing", async () => {
    const { service } = setup();
    expect(await service.clickDestination(5, "anna@acme.com", "https://docs.other.com/x", NOW)).toBe("https://docs.other.com/x");
    expect(await service.clickDestination(5, "nobody@acme.com", "https://acme.com/", NOW)).toBe("https://acme.com/");
    expect(await service.clickDestination(404, "anna@acme.com", "https://acme.com/", NOW)).toBe("https://acme.com/");
    expect(await service.clickDestination(5, "anna@acme.com", "not a url", NOW)).toBe("not a url");
  });
});

describe("SiteCollectService and segments", () => {
  it("tells segments about the contact after storing views, and not for a stranger or an empty batch", async () => {
    const contactChanged = vi.fn(async () => {});
    const { service: plain } = setup();
    const service = new SiteCollectService((plain as unknown as { repos: never }).repos, { linkSigningSecret: SECRET }, contactChanged);
    const visitor = await sealVisitorToken({ projectId: 1, contactId: 7 }, SECRET, NOW);

    await service.collect({ key: KEY, visitor, views: [{ path: "/pricing" }] }, ORIGIN, NOW);
    expect(contactChanged).toHaveBeenCalledWith(1, 7);

    contactChanged.mockClear();
    await service.collect({ key: KEY, visitor }, ORIGIN, NOW);
    await service.collect({ key: KEY, views: [{ path: "/pricing" }] }, ORIGIN, NOW);
    expect(contactChanged).not.toHaveBeenCalled();
  });
});
