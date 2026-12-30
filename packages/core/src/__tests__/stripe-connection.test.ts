// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { FormValidationError } from "../errors";
import { createStripeAdapter, STRIPE_API_VERSION, STRIPE_WEBHOOK_EVENTS } from "../services/integrations";

const URL_ = "https://senlo.io/api/integrations/stripe/42";
const KEY = "rk_test_51AbCdEfGh";

/** A Stripe account with these webhook endpoints; `answer` overrides a request by `METHOD path`. */
function stripe({
  endpoints = [] as Array<{ id: string; url: string }>,
  answer = {} as Record<string, { status: number; message?: string } | "offline">,
} = {}) {
  const calls: string[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const call = `${init.method} ${new URL(url).pathname.replace("/v1/", "")}`;
    calls.push(call);
    const special = answer[call];
    if (special === "offline") throw new TypeError("fetch failed");
    if (special) return Response.json({ error: { message: special.message } }, { status: special.status });
    if (call === "GET webhook_endpoints") return Response.json({ data: endpoints });
    if (call === "POST webhook_endpoints") return Response.json({ id: "we_new", url: URL_, secret: "whsec_new" });
    return Response.json({ data: [] });
  });
  const adapter = createStripeAdapter({ fetch });
  const refusal = async (input: unknown = { apiKey: KEY }, url = URL_) => {
    const error = await adapter.connect(input, url).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FormValidationError);
    const { fieldErrors, formErrors } = error as FormValidationError;
    return fieldErrors.apiKey?.[0] ?? formErrors[0];
  };
  return { adapter, calls, fetch, refusal };
}

describe("connecting Stripe", () => {
  it("creates a webhook for the events and the version Senlo reads", async () => {
    const { adapter, fetch, calls } = stripe();
    expect(await adapter.connect({ apiKey: ` ${KEY} ` }, URL_)).toEqual({ apiKey: KEY, webhookSecret: "whsec_new", endpointId: "we_new" });

    expect(calls.slice(0, 6).sort()).toEqual([
      "GET checkout/sessions",
      "GET customers",
      "GET invoice_payments",
      "GET products",
      "GET subscriptions",
      "GET webhook_endpoints",
    ]);
    expect(calls.slice(6)).toEqual(["POST webhook_endpoints"]);
    const [url, init] = fetch.mock.calls[6]!;
    expect(url).toBe("https://api.stripe.com/v1/webhook_endpoints");
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${KEY}`, "Content-Type": "application/x-www-form-urlencoded" });
    const form = new URLSearchParams(init.body as string);
    expect(form.get("url")).toBe(URL_);
    expect(form.get("api_version")).toBe(STRIPE_API_VERSION);
    expect(form.getAll("enabled_events[]")).toEqual([...STRIPE_WEBHOOK_EVENTS]);
  });

  it("deletes what an earlier connection left at the same address, and nothing else", async () => {
    const { adapter, calls } = stripe({
      endpoints: [{ id: "we_old", url: URL_ }, { id: "we_other", url: "https://senlo.io/api/integrations/stripe/4" }],
    });
    await adapter.connect({ apiKey: KEY }, URL_);
    expect(calls.slice(6)).toEqual(["POST webhook_endpoints", "DELETE webhook_endpoints/we_old"]);
  });

  it("refuses what is not a key before asking Stripe", async () => {
    const { refusal, fetch } = stripe();
    expect(await refusal({})).toBe("Enter the API key");
    expect(await refusal({ apiKey: "  " })).toBe("Enter the API key");
    expect(await refusal({ apiKey: "pk_live_123" })).toContain("publishable key");
    expect(await refusal({ apiKey: "whsec_123" })).toContain("not a Stripe API key");
    expect(await refusal({ apiKey: "rk_live_1\r\nX: y" })).toContain("not a Stripe API key");
    expect(await refusal({ apiKey: KEY }, "http://localhost:3000/api/integrations/stripe/42")).toContain("http://localhost:3000");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("names every missing permission at once and creates nothing", async () => {
    const { refusal, calls } = stripe({ answer: { "GET customers": { status: 403 }, "GET webhook_endpoints": { status: 403 } } });
    expect(await refusal()).toContain("Customers: Read, Webhook Endpoints: Write.");
    expect(await stripe({ answer: { "GET invoice_payments": { status: 403 } } }).refusal()).toContain("permissions: Invoices: Read.");
    // IHO-108: what a one-time purchase sold, and who bought before.
    expect(await stripe({ answer: { "GET checkout/sessions": { status: 403 } } }).refusal()).toContain("permissions: Checkout Sessions: Read.");
    expect(calls).not.toContain("POST webhook_endpoints");

    // Read is enough to list the endpoints, not to create one.
    const readOnly = stripe({ answer: { "POST webhook_endpoints": { status: 403 } } });
    expect(await readOnly.refusal()).toContain("permissions: Webhook Endpoints: Write.");
  });

  it("says why Stripe refused", async () => {
    expect(await stripe({ answer: { "GET customers": { status: 401 } } }).refusal()).toContain("does not accept this key");
    expect(await stripe({ answer: { "GET products": "offline" } }).refusal()).toContain("did not answer");
    expect(await stripe({ answer: { "POST webhook_endpoints": "offline" } }).refusal()).toContain("did not answer");
    expect(
      await stripe({ answer: { "POST webhook_endpoints": { status: 400, message: "You have reached the maximum of 16 test webhook endpoints." } } }).refusal(),
    ).toBe("Stripe did not create the webhook: You have reached the maximum of 16 test webhook endpoints.");
  });
});

describe("disconnecting Stripe", () => {
  const config = { apiKey: KEY, webhookSecret: "whsec_1", endpointId: "we_1" };

  it("deletes the webhook, and is content when it is gone already or never was", async () => {
    const { adapter, calls } = stripe();
    await adapter.disconnect(config);
    expect(calls).toEqual(["DELETE webhook_endpoints/we_1"]);
    await adapter.disconnect({});
    expect(calls).toHaveLength(1);
    await stripe({ answer: { "DELETE webhook_endpoints/we_1": { status: 404 } } }).adapter.disconnect(config);
  });

  it("throws when Stripe did not delete it", async () => {
    await expect(stripe({ answer: { "DELETE webhook_endpoints/we_1": { status: 401, message: "Expired key" } } }).adapter.disconnect(config)).rejects.toThrow("Expired key");
    await expect(stripe({ answer: { "DELETE webhook_endpoints/we_1": "offline" } }).adapter.disconnect(config)).rejects.toThrow("no answer");
  });
});

describe("what the user sees of the key", () => {
  it("is its ends and its mode", () => {
    const { describe: show } = stripe().adapter;
    expect(show({ apiKey: KEY })).toEqual({ keyHint: "rk_test_…EfGh", testMode: true });
    expect(show({ apiKey: "rk_live_51AbCdEfGh" })).toEqual({ keyHint: "rk_live_…EfGh", testMode: false });
    expect(show({})).toEqual({ keyHint: null, testMode: false });
  });
});
