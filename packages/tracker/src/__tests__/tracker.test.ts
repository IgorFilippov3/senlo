import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRACKER_FUNCTION, TRACKER_SCRIPT, trackerSnippet } from "../index";

const KEY = "pk_aaaaaaaaaaaaaaaaaaaaaaaa";

interface Sent {
  url: string;
  body: Record<string, any>;
}

/** A page the script can run on: location, history, storage, fetch and beacons, all in memory. */
function page({
  url = "https://acme.com/pricing",
  key = KEY as string | null,
  consent = null as string | null,
  stored = null as string | null,
  queued = undefined as unknown,
  visitor = "V1" as string | null,
  ok = true,
} = {}) {
  let href = url;
  const storage = new Map<string, string>(stored ? [["senlo_visitor", stored]] : []);
  const sent: Sent[] = [];
  const beacons: Sent[] = [];
  const on: Record<string, Array<() => void>> = {};
  const listen = (type: string, fn: () => void) => ((on[type] ??= []).push(fn), undefined);
  const go = (_state: unknown, _title: string, next: string) => {
    href = new URL(next, href).toString();
  };
  const w: Record<string, any> = {
    location: {
      get href() {
        return href;
      },
      get pathname() {
        return new URL(href).pathname;
      },
    },
    history: { state: null, pushState: go, replaceState: go },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
    fetch: vi.fn(async (u: string, init: { body: string }) => {
      sent.push({ url: u, body: JSON.parse(init.body) });
      return { ok, json: async () => ({ visitor }) };
    }),
    navigator: {
      sendBeacon: vi.fn((u: string, blob: Blob) => {
        void blob.text().then((t) => beacons.push({ url: u, body: JSON.parse(t) }));
        return true;
      }),
    },
    addEventListener: listen,
    senlo: queued,
  };
  const attrs: Record<string, string | null> = { "data-key": key, "data-consent": consent };
  const d: Record<string, any> = {
    currentScript: { src: "https://senlo.io/s.js?v=1", getAttribute: (n: string) => attrs[n] ?? null },
    visibilityState: "visible",
    addEventListener: listen,
  };
  new Function("w", "d", `(${TRACKER_FUNCTION})(w, d);`)(w, d);
  const fire = (type: string) => (on[type] ?? []).forEach((fn) => fn());
  return { w, d, sent, beacons, storage, fire, href: () => href };
}

const settle = () => vi.runAllTimersAsync();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the tracking script", () => {
  it("does nothing without a site key", async () => {
    const { w, sent } = page({ key: null });
    await settle();
    expect(sent).toHaveLength(0);
    expect(w.senlo).toBeUndefined();
  });

  it("tells the host it runs with the key alone, and sends no paths for a stranger", async () => {
    const { w, sent, storage } = page({ visitor: null });
    await settle();
    w.history.pushState(null, "", "/docs");
    await settle();
    expect(sent).toEqual([{ url: "https://senlo.io/api/collect", body: { key: KEY } }]);
    expect(storage.size).toBe(0);
  });

  it("takes the link token out of the address bar, sends it with the page, and keeps the visitor token it gets", async () => {
    const { sent, storage, href, w } = page({ url: "https://acme.com/pricing?plan=pro&_snl=LINK#faq" });
    expect(href()).toBe("https://acme.com/pricing?plan=pro#faq");
    await settle();
    expect(sent[0].body).toEqual({ key: KEY, link: "LINK", views: [{ path: "/pricing", at: Date.now() }] });
    expect(storage.get("senlo_visitor")).toBe("V1");

    vi.advanceTimersByTime(5000);
    w.history.pushState(null, "", "/docs");
    await settle();
    expect(sent[1].body).toMatchObject({ key: KEY, visitor: "V1", views: [{ path: "/docs" }] });
    expect(sent[1].body.link).toBeUndefined();
  });

  it("sends the stored visitor token with every page, on load and on SPA navigation", async () => {
    const { w, sent, fire } = page({ stored: "V0", visitor: "V0" });
    await settle();
    vi.advanceTimersByTime(5000);
    w.history.pushState(null, "", "/a");
    await settle();
    vi.advanceTimersByTime(5000);
    w.history.pushState(null, "", "/b");
    fire("popstate");
    await settle();
    expect(sent.map((s) => s.body.views?.map((v: { path: string }) => v.path))).toEqual([["/pricing"], ["/a"], ["/b"]]);
    expect(sent.every((s) => s.body.visitor === "V0")).toBe(true);
  });

  it("counts a replaceState to the same page within a second once", async () => {
    const { w, sent } = page({ stored: "V0", visitor: "V0" });
    w.history.replaceState(null, "", "/pricing?tab=2");
    await settle();
    expect(sent[0].body.views).toHaveLength(1);
  });

  it("runs calls queued before it loaded, and identify() after", async () => {
    const { w, sent } = page({ queued: [["identify", "anna@acme.com", "T1"]], visitor: "V1" });
    await settle();
    expect(sent[0].body).toMatchObject({ identify: { email: "anna@acme.com", token: "T1" }, views: [{ path: "/pricing" }] });

    w.senlo.identify("bob@acme.com", "T2");
    await settle();
    expect(sent[1].body).toMatchObject({ visitor: "V1", identify: { email: "bob@acme.com", token: "T2" } });
    w.senlo.push(["identify", 1, 2]);
    await settle();
    expect(sent).toHaveLength(2);
  });

  it("sends the current page once a stranger is identified", async () => {
    const { w, sent } = page({ visitor: null });
    await settle();
    w.senlo.identify("anna@acme.com", "T1");
    await settle();
    expect(sent[1].body).toMatchObject({ identify: { email: "anna@acme.com" }, views: [{ path: "/pricing" }] });
  });

  it("forgets its visitor token when the host recognises nobody, and on reset()", async () => {
    const first = page({ stored: "OLD", visitor: null });
    await settle();
    expect(first.storage.has("senlo_visitor")).toBe(false);

    const second = page({ stored: "V0", visitor: "V0" });
    await settle();
    second.w.senlo.reset();
    expect(second.storage.has("senlo_visitor")).toBe(false);
  });

  it("keeps the token it had when the host answers with an error", async () => {
    const { storage } = page({ stored: "V0", ok: false });
    await settle();
    expect(storage.get("senlo_visitor")).toBe("V0");
  });

  it("with consent required sends and reads nothing until consent()", async () => {
    const { w, sent } = page({ consent: "required", stored: "V0", visitor: "V0" });
    await settle();
    w.history.pushState(null, "", "/a");
    await settle();
    expect(sent).toHaveLength(0);

    w.senlo.consent();
    await settle();
    expect(sent[0].body).toMatchObject({ visitor: "V0", views: [{ path: "/a" }] });
  });

  it("sends what is left with a beacon when the page is hidden, only for a recognised visitor", async () => {
    const known = page({ stored: "V0", visitor: "V0" });
    await settle();
    vi.advanceTimersByTime(5000);
    known.w.history.pushState(null, "", "/leaving");
    known.d.visibilityState = "hidden";
    known.fire("visibilitychange");
    await vi.waitFor(() => expect(known.beacons).toHaveLength(1));
    expect(known.beacons[0].body).toMatchObject({ visitor: "V0", views: [{ path: "/leaving" }] });

    const stranger = page({ visitor: null });
    await settle();
    stranger.fire("pagehide");
    expect(stranger.w.navigator.sendBeacon).not.toHaveBeenCalled();
  });

  it("does not run twice on one page", async () => {
    const { w, sent } = page({ visitor: null });
    const again = new Function("w", "d", `(${TRACKER_FUNCTION})(w, d);`);
    again(w, { currentScript: null, addEventListener: () => {} });
    await settle();
    expect(sent).toHaveLength(1);
  });
});

describe("TRACKER_SCRIPT", () => {
  it("is valid JavaScript that calls the function with the page", () => {
    expect(() => new Function(TRACKER_SCRIPT)).not.toThrow();
    expect(TRACKER_SCRIPT).toContain("})(window, document);");
  });
});

describe("trackerSnippet", () => {
  it("queues calls first and loads the script async from the host", () => {
    expect(trackerSnippet({ baseUrl: "https://senlo.io/", siteKey: KEY })).toBe(
      `<script>window.senlo = window.senlo || [];</script>\n<script async src="https://senlo.io/s.js" data-key="${KEY}"></script>`,
    );
  });

  it("asks for consent when told to, and escapes what goes in attributes", () => {
    const tag = trackerSnippet({ baseUrl: 'https://x.io/"><b', siteKey: KEY, consentRequired: true });
    expect(tag).toContain('data-consent="required"');
    expect(tag).toContain("https://x.io/&quot;>&lt;b/s.js");
  });
});
