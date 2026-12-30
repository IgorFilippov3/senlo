// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { FormValidationError } from "../errors";
import { createPaddleAdapter, createPacer, INTEGRATION_ADAPTERS, PADDLE_API_VERSION, PADDLE_WEBHOOK_EVENTS } from "../services/integrations";

const URL_ = "https://senlo.io/api/integrations/paddle/42";
// Shorter than a real one: GitHub refuses a push with anything shaped like a Paddle key.
const KEY = "pdl_live_apikey_example_AQO";
const SANDBOX = KEY.replace("live", "sdbx");

/** A Paddle account with these destinations; `answer` overrides a request by `METHOD path`. */
function paddle({
  destinations = [] as Array<{ id: string; destination: string }>,
  answer = {} as Record<string, { status: number; code?: string; detail?: string } | "offline">,
} = {}) {
  const calls: string[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const call = `${init.method} ${new URL(url).pathname.slice(1)}`;
    calls.push(call);
    const special = answer[call];
    if (special === "offline") throw new TypeError("fetch failed");
    if (special) return Response.json({ error: { code: special.code, detail: special.detail } }, { status: special.status });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (call === "GET notification-settings") return Response.json({ data: destinations });
    if (call === "POST notification-settings") return Response.json({ data: { id: "ntfset_new", destination: URL_, endpoint_secret_key: "pdl_ntfset_new" } }, { status: 201 });
    return Response.json({ data: [] });
  });
  const adapter = createPaddleAdapter({ fetch });
  const refusal = async (input: unknown = { apiKey: KEY }, url = URL_) => {
    const error = await adapter.connect(input, url).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FormValidationError);
    const { fieldErrors, formErrors } = error as FormValidationError;
    return fieldErrors.apiKey?.[0] ?? formErrors[0];
  };
  return { adapter, calls, fetch, refusal };
}
const FORBIDDEN = { status: 403, code: "forbidden" };

describe("connecting Paddle", () => {
  it("creates a destination for the events and the version Senlo reads", async () => {
    const { adapter, fetch, calls } = paddle();
    expect(await adapter.connect({ apiKey: ` ${KEY} ` }, URL_)).toEqual({ apiKey: KEY, webhookSecret: "pdl_ntfset_new", destinationId: "ntfset_new" });

    expect(calls.slice(0, 4).sort()).toEqual(["GET customers", "GET notification-settings", "GET subscriptions", "GET transactions"]);
    expect(calls.slice(4)).toEqual(["POST notification-settings"]);
    const [url, init] = fetch.mock.calls[4]!;
    expect(url).toBe("https://api.paddle.com/notification-settings");
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toMatchObject({
      type: "url",
      destination: URL_,
      api_version: PADDLE_API_VERSION,
      subscribed_events: [...PADDLE_WEBHOOK_EVENTS],
    });
  });

  it("asks the sandbox with a key of the sandbox", async () => {
    const { adapter, fetch } = paddle();
    await adapter.connect({ apiKey: SANDBOX }, URL_);
    expect(fetch.mock.calls.every(([url]) => url.startsWith("https://sandbox-api.paddle.com/"))).toBe(true);
  });

  it("deletes what an earlier connection left at the same address, and nothing else", async () => {
    const { adapter, calls } = paddle({
      destinations: [{ id: "ntfset_old", destination: URL_ }, { id: "ntfset_other", destination: "https://senlo.io/api/integrations/paddle/4" }],
    });
    await adapter.connect({ apiKey: KEY }, URL_);
    expect(calls.slice(4)).toEqual(["POST notification-settings", "DELETE notification-settings/ntfset_old"]);
  });

  it("refuses what is not a key before asking Paddle", async () => {
    const { refusal, fetch } = paddle();
    expect(await refusal({})).toBe("Enter the API key");
    expect(await refusal({ apiKey: "  " })).toBe("Enter the API key");
    expect(await refusal({ apiKey: "live_7d279f61a3499fed520f7cd8c08" })).toContain("client-side token");
    expect(await refusal({ apiKey: "da3f01dbed7a549cf0d8eb454bf5fded90d021f9975eba5cae" })).toContain("old kind");
    expect(await refusal({ apiKey: "pdl_ntfset_123" })).toContain("not a Paddle API key");
    expect(await refusal({ apiKey: `${KEY}\r\nX: y` })).toContain("not a Paddle API key");
    expect(await refusal({ apiKey: KEY }, "http://localhost:3000/api/integrations/paddle/42")).toContain("http://localhost:3000");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("names every missing permission at once and creates nothing", async () => {
    const { refusal, calls } = paddle({ answer: { "GET customers": FORBIDDEN, "GET notification-settings": FORBIDDEN } });
    expect(await refusal()).toContain("Customers: Read, Notification settings: Write.");
    expect(calls).not.toContain("POST notification-settings");
    // Read is enough to list the destinations, not to create one.
    expect(await paddle({ answer: { "POST notification-settings": FORBIDDEN } }).refusal()).toContain("permissions: Notification settings: Write.");
    // IHO-108: who bought once, for the import.
    expect(await paddle({ answer: { "GET transactions": FORBIDDEN } }).refusal()).toContain("permissions: Transactions: Read.");
  });

  it("says why Paddle refused", async () => {
    const invalid = { status: 403, code: "invalid_token" };
    expect(await paddle({ answer: { "GET customers": invalid, "GET subscriptions": invalid } }).refusal()).toContain("does not accept this key");
    expect(await paddle({ answer: { "GET subscriptions": "offline" } }).refusal()).toContain("did not answer");
    expect(await paddle({ answer: { "POST notification-settings": "offline" } }).refusal()).toContain("did not answer");
    const full = { status: 400, code: "notification_maximum_active_settings_reached" };
    expect(await paddle({ answer: { "POST notification-settings": full } }).refusal()).toContain("allows 10 active");
    const other = { status: 400, code: "bad_request", detail: "Invalid destination." };
    expect(await paddle({ answer: { "POST notification-settings": other } }).refusal()).toBe("Paddle did not create the webhook: Invalid destination.");
  });
});

describe("disconnecting Paddle", () => {
  const config = { apiKey: KEY, webhookSecret: "pdl_ntfset_1", destinationId: "ntfset_1" };
  const DELETE = "DELETE notification-settings/ntfset_1";

  it("deletes the destination, and is content when it is gone already or never was", async () => {
    const { adapter, calls } = paddle();
    await adapter.disconnect(config);
    expect(calls).toEqual([DELETE]);
    await adapter.disconnect({});
    expect(calls).toHaveLength(1);
    await paddle({ answer: { [DELETE]: { status: 404 } } }).adapter.disconnect(config);
  });

  it("throws when Paddle did not delete it", async () => {
    await expect(paddle({ answer: { [DELETE]: { status: 403, detail: "Expired key" } } }).adapter.disconnect(config)).rejects.toThrow("Expired key");
    await expect(paddle({ answer: { [DELETE]: "offline" } }).adapter.disconnect(config)).rejects.toThrow("no answer");
  });
});

describe("the Paddle adapter", () => {
  it("shows the ends of the key and whether it is of a sandbox", () => {
    const { describe: show } = paddle().adapter;
    expect(show({ apiKey: KEY })).toEqual({ keyHint: "pdl_live_…_AQO", testMode: false });
    expect(show({ apiKey: SANDBOX })).toEqual({ keyHint: "pdl_sdbx_…_AQO", testMode: true });
    expect(show({})).toEqual({ keyHint: null, testMode: false });
  });

  it("is among the services, and promises no trial_ending, which Paddle does not tell of", () => {
    const events = INTEGRATION_ADAPTERS.map((a) => [a.provider, a.events.includes("trial_ending")]);
    expect(events).toEqual([["stripe", true], ["paddle", false]]);
  });
});

describe("the pace of the imports", () => {
  it("is shared by all of them", async () => {
    let clock = 0;
    const slept: number[] = [];
    const paced = createPacer(500, async (ms) => void slept.push(ms), () => clock);
    const request = vi.fn(async () => null);
    const one = paced(request);
    const two = paced(request);
    await Promise.all([one("GET", "customers"), two("GET", "customers"), one("GET", "customers")]);
    expect(slept).toEqual([500, 1000]);
    expect(request).toHaveBeenCalledTimes(3);
    clock = 5000;
    await two("GET", "customers");
    expect(slept).toHaveLength(2);
  });
});
