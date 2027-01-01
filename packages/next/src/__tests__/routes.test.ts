// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { ForbiddenError, NotFoundError, UnauthorizedError, type BearerRequest } from "@senlo/core";
import type { SenloHost } from "../host";
import type { SenloRateLimit } from "../rate-limit";
import { createSenloRoutes } from "../routes";

const API_KEY = {
  id: 1,
  projectId: 7,
  name: "test",
  prefix: "snl_abcdefgh",
  permissions: ["send", "manage"],
  createdAt: new Date(),
};

/** A host over fake services; only what a test touches needs to exist. */
function fakeHost(services: Record<string, unknown> = {}, overrides: Partial<SenloHost> = {}) {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const rateLimit = { limitRequest: vi.fn(async () => null) } as unknown as SenloRateLimit;
  const host: SenloHost = {
    getServices: () =>
      ({
        auth: { validateApiKey: vi.fn(async (token: string) => (token === "snl_good" ? API_KEY : null)) },
        ...services,
      }) as never,
    requireUserId: async () => "u1",
    currentUserId: async () => "u1",
    getConfig: () => ({ appUrl: "http://localhost:3000", defaultFromEmail: "hello@senlo.io" }),
    logger,
    rateLimit,
    ...overrides,
  };
  return { host, logger, rateLimit, routes: createSenloRoutes(host) };
}

const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const get = (path: string) => new NextRequest(`http://localhost${path}`);
const params = <P>(value: P) => ({ params: Promise.resolve(value) });
const bearer = { Authorization: "Bearer snl_good" };

describe("events and triggered", () => {
  it("refuses a request without a key or with a wrong one", async () => {
    const ingest = vi.fn();
    const { routes } = fakeHost({ events: { ingest } });

    expect((await routes.events.POST(post("/api/events", {}))).status).toBe(401);
    expect(
      (await routes.events.POST(post("/api/events", {}, { Authorization: "Bearer snl_bad" }))).status,
    ).toBe(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it("ingests for the key's project and logs the success", async () => {
    const ingest = vi.fn(async () => ({ event: { event: "signup" }, contact: { email: "a@b.c" }, duplicate: false }));
    const { routes, logger } = fakeHost({ events: { ingest } });

    const response = await routes.events.POST(post("/api/events", { event: "signup" }, bearer));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { email: "a@b.c" } });
    expect(ingest).toHaveBeenCalledWith(7, { event: "signup" }, { idempotencyKey: null });
    expect(logger.info).toHaveBeenCalledWith("Event processed via API", { event: "signup", projectId: 7 });
  });

  it("answers with the warnings of an event that was accepted in part, and without the field otherwise", async () => {
    const warnings = ["phone was not saved. Use the E.164 format."];
    const ingest = vi.fn(async () => ({ event: { event: "signup" }, contact: { email: "a@b.c" }, duplicate: false, warnings }));
    const { routes } = fakeHost({ events: { ingest } });
    const response = await routes.events.POST(post("/api/events", { event: "signup", phone: "555" }, bearer));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { email: "a@b.c" }, warnings });

    ingest.mockResolvedValueOnce({ event: { event: "signup" }, contact: { email: "a@b.c" }, duplicate: false, warnings: [] });
    const clean = await routes.events.POST(post("/api/events", { event: "signup" }, bearer));
    expect(await clean.json()).toEqual({ success: true, data: { email: "a@b.c" } });
  });

  it("passes the Idempotency-Key header and answers a repeat with 200", async () => {
    const ingest = vi.fn(async () => ({ event: { event: "signup" }, contact: { email: "a@b.c" }, duplicate: true }));
    const { routes, logger } = fakeHost({ events: { ingest } });

    const response = await routes.events.POST(
      post("/api/events", { event: "signup" }, { ...bearer, "Idempotency-Key": "k-1" }),
    );

    expect(response.status).toBe(200);
    expect(ingest).toHaveBeenCalledWith(7, { event: "signup" }, { idempotencyKey: "k-1" });
    expect(logger.info).toHaveBeenCalledWith("Event processed via API", {
      event: "signup",
      duplicate: true,
      projectId: 7,
    });
  });

  it("answers a service error with its status and logs it as a warning", async () => {
    const sendFromRequest = vi.fn(async () => {
      throw new NotFoundError("Trigger");
    });
    const { routes, logger } = fakeHost({ trigger: { sendFromRequest } });

    const response = await routes.triggered.POST(post("/api/triggered", { trigger: "x" }, bearer));

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "Trigger not found" });
    expect(logger.warn).toHaveBeenCalledWith(
      "Triggered email API error",
      expect.objectContaining({ code: "NOT_FOUND", projectId: 7 }),
    );
  });

  it("cancels runs for the key's project", async () => {
    const cancelFromRequest = vi.fn(async () => ({ cancelled: 2 }));
    const { routes, logger } = fakeHost({ automation: { cancelFromRequest } });

    const unauthorized = await routes.automationsCancel.POST(post("/api/automations/cancel", { email: "a@b.c" }));
    expect(unauthorized.status).toBe(401);

    const response = await routes.automationsCancel.POST(post("/api/automations/cancel", { email: "a@b.c" }, bearer));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { cancelled: 2 } });
    expect(cancelFromRequest).toHaveBeenCalledWith(7, { email: "a@b.c" });
    expect(logger.info).toHaveBeenCalledWith("Automation runs cancelled via API", { cancelled: 2, projectId: 7 });
  });

  it("returns the limiter's response before touching the key", async () => {
    const { routes, rateLimit, host } = fakeHost();
    vi.mocked(rateLimit.limitRequest).mockResolvedValueOnce(new Response(null, { status: 429 }) as never);
    const validate = vi.spyOn(host, "getServices");

    expect((await routes.events.POST(post("/api/events", {}, bearer))).status).toBe(429);
    expect(validate).not.toHaveBeenCalled();
  });
});

describe("tracking", () => {
  it("follows a signed click and records it", async () => {
    const trackClick = vi.fn(async () => ({ success: true }));
    const { routes } = fakeHost({
      tracking: {
        resolveClick: vi.fn(async () => ({ follow: true, campaignId: 3, email: "a@b.c" })),
        trackClick,
      },
      siteCollect: { clickDestination: vi.fn(async (_c: number, _e: string, url: string) => url) },
    });

    const response = await routes.trackClick.GET(
      get("/api/t/c/tok?url=https%3A%2F%2Fexample.com&s=sig"),
      params({ token: "tok" }),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://example.com/");
    // A token from before it carried the send: no send log id.
    expect(trackClick).toHaveBeenCalledWith(3, "a@b.c", "https://example.com", expect.any(Object), undefined);
  });

  it("passes the send from the token, so an automation step counts the click", async () => {
    const trackClick = vi.fn(async () => ({ success: true }));
    const { routes } = fakeHost({
      tracking: {
        resolveClick: vi.fn(async () => ({ follow: true, campaignId: 3, email: "a@b.c", sendLogId: 12 })),
        trackClick,
      },
      siteCollect: { clickDestination: vi.fn(async (_c: number, _e: string, url: string) => url) },
    });

    await routes.trackClick.GET(get("/api/t/c/tok?url=https%3A%2F%2Fexample.com&s=sig"), params({ token: "tok" }));
    expect(trackClick).toHaveBeenCalledWith(3, "a@b.c", "https://example.com", expect.any(Object), 12);
  });

  it("shows an altered destination instead of following it, and records nothing", async () => {
    const trackClick = vi.fn();
    const { routes } = fakeHost({
      tracking: { resolveClick: vi.fn(async () => ({ follow: false })), trackClick },
    });

    const response = await routes.trackClick.GET(
      get("/api/t/c/tok?url=https%3A%2F%2Fevil.example&s=forged"),
      params({ token: "tok" }),
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("This link could not be verified");
    expect(trackClick).not.toHaveBeenCalled();
  });

  it("redirects to the destination the site tracking gives, with the recipient's link token", async () => {
    const clickDestination = vi.fn(async () => "https://acme.com/pricing?_snl=TOKEN");
    const { routes } = fakeHost({
      tracking: {
        resolveClick: vi.fn(async () => ({ follow: true, campaignId: 3, email: "a@b.c" })),
        trackClick: vi.fn(async () => ({ success: true })),
      },
      siteCollect: { clickDestination },
    });

    const response = await routes.trackClick.GET(
      get("/api/t/c/tok?url=https%3A%2F%2Facme.com%2Fpricing&s=sig"),
      params({ token: "tok" }),
    );
    expect(clickDestination).toHaveBeenCalledWith(3, "a@b.c", "https://acme.com/pricing");
    expect(response.headers.get("location")).toBe("https://acme.com/pricing?_snl=TOKEN");
  });

  it("refuses a click without a destination", async () => {
    const { routes } = fakeHost({ tracking: {} });
    expect((await routes.trackClick.GET(get("/api/t/c/tok"), params({ token: "tok" }))).status).toBe(400);
  });

  it("always answers the open pixel with an uncached image", async () => {
    const { routes } = fakeHost({ tracking: { resolveOpen: vi.fn(async () => null) } });
    const response = await routes.trackOpen.GET(get("/api/t/o/forged"), params({ token: "forged" }));

    expect(response.headers.get("content-type")).toBe("image/gif");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("redirects a legacy click only to a destination from the campaign", async () => {
    const isLegacyClickTarget = vi.fn(async (_id: number, url: string) => url === "https://ok.example");
    const { routes } = fakeHost({ tracking: { isLegacyClickTarget } });
    const ctx = params({ campaignId: "5", email: "a@b.c" });

    const ok = await routes.legacyTrackClick.GET(get("/api/track/click/5/a?url=https%3A%2F%2Fok.example"), ctx);
    const other = await routes.legacyTrackClick.GET(get("/api/track/click/5/a?url=https%3A%2F%2Fevil.example"), ctx);

    expect(ok.status).toBe(307);
    expect(other.status).toBe(200);
    expect(isLegacyClickTarget).toHaveBeenCalledWith(5, "https://ok.example");
  });
});

describe("webhooks", () => {
  const webhookHost = (handle: () => Promise<unknown>) => fakeHost({ webhook: { handle: vi.fn(handle) } });

  it.each([
    ["invalid_payload", 400],
    ["secret_not_configured", 401],
    ["invalid_signature", 401],
  ])("answers a %s rejection with %i", async (reason, status) => {
    const { routes } = webhookHost(async () => ({ status: "rejected", reason }));
    expect((await routes.webhookResend.POST(post("/api/webhooks/resend", {}))).status).toBe(status);
  });

  it("accepts a handled webhook and passes the raw body to the service", async () => {
    const handle = vi.fn(async () => ({ status: "processed" }));
    const { routes } = fakeHost({ webhook: { handle } });

    const response = await routes.webhookPostmark.POST(post("/api/webhooks/postmark", { RecordType: "Delivery" }));

    expect(response.status).toBe(200);
    expect(handle).toHaveBeenCalledWith("POSTMARK", '{"RecordType":"Delivery"}', expect.any(Object), {});
  });

  it("passes Twilio's form body, headers and the request URL to the SMS status service", async () => {
    const handleTwilio = vi.fn(async () => ({ status: "processed" }));
    const { routes } = fakeHost({ smsStatus: { handleTwilio } });
    const req = new NextRequest("http://localhost/api/webhooks/twilio?m=31", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": "sig" },
      body: "MessageSid=SM1&MessageStatus=delivered",
    });

    const response = await routes.webhookTwilio.POST(req);

    expect(response.status).toBe(200);
    expect(handleTwilio).toHaveBeenCalledWith(
      "MessageSid=SM1&MessageStatus=delivered",
      expect.objectContaining({ "x-twilio-signature": "sig" }),
      "http://localhost/api/webhooks/twilio?m=31",
    );
  });

  it("answers Twilio 401 for a bad signature and 200 for a report it ignores", async () => {
    const twilio = (result: unknown) => {
      const { routes } = fakeHost({ smsStatus: { handleTwilio: vi.fn(async () => result) } });
      return routes.webhookTwilio.POST(new NextRequest("http://localhost/api/webhooks/twilio?m=1", { method: "POST", body: "x=1" }));
    };
    expect((await twilio({ status: "rejected", reason: "invalid_signature" })).status).toBe(401);
    expect((await twilio({ status: "rejected", reason: "invalid_payload" })).status).toBe(400);
    expect((await twilio({ status: "ignored", reason: "unknown_message" })).status).toBe(200);
  });

  it("passes Groundmail's raw body to the webhook service", async () => {
    const handle = vi.fn(async () => ({ status: "processed" }));
    const { routes } = fakeHost({ webhook: { handle } });

    const response = await routes.webhookGroundmail.POST(post("/api/webhooks/groundmail", { type: "email.delivered" }));

    expect(response.status).toBe(200);
    expect(handle).toHaveBeenCalledWith("GROUNDMAIL", '{"type":"email.delivered"}', expect.any(Object), {});
  });

  it("passes SNS's text/plain body and the URL query to the SES handler", async () => {
    const handle = vi.fn(async () => ({ status: "ignored", reason: "subscription_confirmed" }));
    const { routes } = fakeHost({ webhook: { handle } });
    const body = JSON.stringify({ Type: "SubscriptionConfirmation" });
    const req = new NextRequest("http://localhost/api/webhooks/ses?provider=12", {
      method: "POST",
      headers: { "content-type": "text/plain; charset=UTF-8", "x-amz-sns-message-type": "SubscriptionConfirmation" },
      body,
    });

    const response = await routes.webhookSes.POST(req);

    expect(response.status).toBe(200);
    expect(handle).toHaveBeenCalledWith("SES", body, expect.any(Object), { provider: "12" });
  });

  it("answers a failing service with a 500 and logs the fault", async () => {
    const { routes, logger } = webhookHost(async () => {
      throw new Error("db down");
    });
    expect((await routes.webhookResend.POST(post("/api/webhooks/resend", {}))).status).toBe(500);
    expect(logger.error).toHaveBeenCalled();
  });
});

describe("integration webhooks", () => {
  const send = async (result: unknown, { id = "42", body = '{ "id": "evt_1" }' } = {}) => {
    const handle = vi.fn(async () => {
      if (result instanceof Error) throw result;
      return result;
    });
    const { routes, logger, rateLimit } = fakeHost({ integrationWebhooks: { handle } });
    const req = new NextRequest(`http://localhost/api/integrations/stripe/${id}`, {
      method: "POST",
      headers: { "Stripe-Signature": "t=1,v1=abc" },
      body,
    });
    const response = await routes.integrationWebhook.POST(req, params({ provider: "stripe", id }));
    return { status: response.status, handle, logger, rateLimit };
  };

  it("passes the body as it was sent, which is what the signature covers", async () => {
    const { status, handle, rateLimit } = await send({ status: "processed" });
    expect(status).toBe(200);
    expect(handle).toHaveBeenCalledWith(
      "stripe",
      42,
      '{ "id": "evt_1" }',
      expect.objectContaining({ "stripe-signature": "t=1,v1=abc" }),
    );
    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "webhook");
  });

  it.each(["ignored", "duplicate", "failed"])("answers 200 to a webhook that was %s: sending it again would not help", async (status) => {
    expect((await send({ status })).status).toBe(200);
  });

  it.each([
    ["not_found", 404],
    ["secret_not_configured", 401],
    ["invalid_signature", 401],
    ["invalid_payload", 400],
  ])("answers a %s rejection with %i", async (reason, status) => {
    expect((await send({ status: "rejected", reason })).status).toBe(status);
  });

  it("answers 500 to a temporary failure, so that the service sends it again", async () => {
    const { status, logger } = await send(new Error("redis down"));
    expect(status).toBe(500);
    expect(logger.error).toHaveBeenCalled();
  });

  it.each(["0", "-1", "1.5", "1e3", "abc", "99999999999"])("a malformed id %s is a 404 without a lookup", async (id) => {
    const { status, handle } = await send({ status: "processed" }, { id });
    expect(status).toBe(404);
    expect(handle).not.toHaveBeenCalled();
  });
});

describe("one-click unsubscribe", () => {
  const unsubscribe = async (result: unknown) => {
    const { routes } = fakeHost({
      unsubscribe: {
        process: vi.fn(async () => {
          if (result instanceof Error) throw result;
          return result;
        }),
      },
    });
    const response = await routes.unsubscribeOneClick.POST(post("/api/unsubscribe/tok"), params({ token: "tok" }));
    return { status: response.status, text: await response.text() };
  };

  it("maps every outcome to its status", async () => {
    expect(await unsubscribe({ ok: true })).toEqual({ status: 200, text: "Unsubscribed" });
    expect((await unsubscribe({ ok: false, reason: "invalid" })).status).toBe(400);
    expect((await unsubscribe({ ok: false, reason: "not_found" })).status).toBe(404);
    expect(await unsubscribe({ ok: false, reason: "confirm_email" })).toEqual({
      status: 400,
      text: "Open the unsubscribe link in a browser to confirm",
    });
    expect((await unsubscribe(new Error("db down"))).status).toBe(500);
  });
});

describe("signed-in routes", () => {
  it("refuse upload without a session", async () => {
    const { routes } = fakeHost({}, { currentUserId: async () => null });
    expect((await routes.upload.POST(post("/api/upload"))).status).toBe(401);
  });

  it("have no AI generation route any more", () => {
    const { routes } = fakeHost();
    expect("aiGenerate" in routes).toBe(false);
  });
});

describe("debug check", () => {
  it("passes on the documented markers and fails otherwise", async () => {
    const { routes } = fakeHost();
    const check = async (body: unknown) => (await routes.debugCheck.POST(post("/api/debug/check", body))).status;

    expect(await check({ email: "pass@x.y" })).toBe(200);
    expect(await check({ email: "a@x.y", metadata: { test_check: true } })).toBe(200);
    expect(await check({ email: "a@x.y", meta: '{"tags":["test-pass"]}' })).toBe(200);
    expect(await check({ email: "a@x.y" })).toBe(400);
  });
});

describe("workflows API (deprecated, kept for old clients)", () => {
  const principal = expect.objectContaining({ projectId: 7, actor: { apiKeyId: 1 } });

  it("creates a draft from an export for the key's project, and points at the successor", async () => {
    const createFromApi = vi.fn(async () => ({ workflow: { id: 30, status: "DRAFT" }, warnings: ["ignored here"] }));
    const { routes } = fakeHost({ workflow: { createFromApi } });

    expect((await routes.workflows.POST(post("/api/workflows", { workflow: {} }))).status).toBe(401);
    const response = await routes.workflows.POST(post("/api/workflows", { workflow: { name: "W" } }, bearer));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ success: true, data: { id: 30, status: "DRAFT" } });
    expect(createFromApi).toHaveBeenCalledWith(principal, 7, { workflow: { name: "W" } });
    expect(response.headers.get("Deprecation")).toBe("true");
    expect(response.headers.get("Link")).toBe('</api/v1/automations>; rel="successor-version"');
  });

  it("exports and publishes by id; a malformed id or another project's workflow is a 404", async () => {
    const exportWorkflow = vi.fn(async (_p: unknown, id: number) => {
      if (id !== 30) throw new NotFoundError("Workflow");
      return { format: "senlo.workflow", version: 1, name: "W" };
    });
    const publish = vi.fn(async () => ({ id: 30, status: "ACTIVE" }));
    const { routes } = fakeHost({ workflow: { exportWorkflow, publish } });
    const authed = (path: string) => new NextRequest(`http://localhost${path}`, { headers: bearer });

    const exported = await routes.workflow.GET(authed("/api/workflows/30"), params({ id: "30" }));
    expect(exported.status).toBe(200);
    expect((await exported.json()).data).toMatchObject({ format: "senlo.workflow" });
    expect(exportWorkflow).toHaveBeenCalledWith(principal, 30);
    expect(exported.headers.get("Link")).toBe('</api/v1/automations/30>; rel="successor-version"');

    expect((await routes.workflow.GET(authed("/api/workflows/31"), params({ id: "31" }))).status).toBe(404);
    expect((await routes.workflow.GET(authed("/api/workflows/x"), params({ id: "x" }))).status).toBe(404);

    const published = await routes.workflowPublish.POST(post("/api/workflows/30/publish", undefined, bearer), params({ id: "30" }));
    expect(await published.json()).toEqual({ success: true, data: { id: 30, status: "ACTIVE" } });
    expect(publish).toHaveBeenCalledWith(principal, 30);
  });
});

describe("key permissions on the public API", () => {
  /** A host whose only key, `snl_good`, holds exactly `permissions`. */
  const hostWith = (permissions: string[], services: Record<string, unknown>) =>
    fakeHost({
      auth: { validateApiKey: vi.fn(async (t: string) => (t === "snl_good" ? { ...API_KEY, permissions } : null)) },
      ...services,
    });

  it("refuses sending with a manage-only key, in the old error shape", async () => {
    const ingest = vi.fn();
    const sendFromRequest = vi.fn();
    const cancelFromRequest = vi.fn();
    const { routes, logger } = hostWith(["manage"], {
      events: { ingest },
      trigger: { sendFromRequest },
      automation: { cancelFromRequest },
    });

    for (const response of [
      await routes.events.POST(post("/api/events", { event: "signup" }, bearer)),
      await routes.triggered.POST(post("/api/triggered", {}, bearer)),
      await routes.automationsCancel.POST(post("/api/automations/cancel", {}, bearer)),
    ]) {
      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body.error).toContain('"send"');
      expect(body.details).toEqual({ permission: "send" });
    }
    expect(ingest).not.toHaveBeenCalled();
    expect(sendFromRequest).not.toHaveBeenCalled();
    expect(cancelFromRequest).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("Event API error", expect.objectContaining({ code: "PERMISSION_REQUIRED" }));
  });

  it("refuses the workflow import with a send-only key: the key of an app cannot rewrite automations", async () => {
    const importForProject = vi.fn();
    const publishForProject = vi.fn();
    const { routes } = hostWith(["send"], { workflow: { createFromApi: importForProject, publish: publishForProject } });

    const imported = await routes.workflows.POST(post("/api/workflows", { workflow: { name: "W" } }, bearer));
    expect(imported.status).toBe(403);
    expect((await imported.json()).details).toEqual({ permission: "manage" });
    const published = await routes.workflowPublish.POST(
      post("/api/workflows/30/publish", undefined, bearer),
      params({ id: "30" }),
    );
    expect(published.status).toBe(403);
    expect(importForProject).not.toHaveBeenCalled();
    expect(publishForProject).not.toHaveBeenCalled();
  });

  it("lets a send-only key send", async () => {
    const ingest = vi.fn(async () => ({ event: { event: "signup" }, contact: { email: "a@b.c" }, duplicate: false }));
    const { routes } = hostWith(["send"], { events: { ingest } });
    expect((await routes.events.POST(post("/api/events", { event: "signup" }, bearer))).status).toBe(200);
  });
});

describe("API v1", () => {
  const principal = {
    projectId: 7,
    permissions: ["send", "manage"],
    source: "api_key",
    actor: { apiKeyId: 1 },
    client: null,
  };
  const me = {
    project: { id: 7, name: "My app" },
    permissions: ["send", "manage"],
    auth: { source: "api_key", apiKey: { id: 1, name: "test", prefix: "snl_abcdefgh" }, client: null },
  };

  function v1Host(overrides: Partial<SenloHost> = {}, p: unknown = principal) {
    const resolvePrincipal = vi.fn(async (token: string, request: BearerRequest) =>
      token === "snl_good" ? { ...(p as object), client: request.client } : null,
    );
    const describePrincipal = vi.fn(async () => me);
    return {
      resolvePrincipal,
      describePrincipal,
      ...fakeHost({ auth: { resolvePrincipal, describePrincipal } }, overrides),
    };
  }

  it("GET /me answers { data } with the instance and a request id", async () => {
    const { routes, resolvePrincipal, logger } = v1Host();
    const response = await routes.v1Me.GET(
      new NextRequest("http://localhost/api/v1/me", { headers: { ...bearer, "Senlo-Client": "mcp/1.0.0" } }),
    );

    expect(response.status).toBe(200);
    const requestId = response.headers.get("X-Request-Id");
    expect(requestId).toMatch(/^req_[0-9a-f]{32}$/);
    expect(await response.json()).toEqual({
      data: { ...me, instance: { edition: "self-hosted", apiVersion: "v1" } },
    });
    expect(resolvePrincipal).toHaveBeenCalledWith("snl_good", expect.objectContaining({ client: "mcp/1.0.0" }));
    expect(logger.info).toHaveBeenCalledWith("API v1 getMe", { requestId, projectId: 7, client: "mcp/1.0.0" });
  });

  it("reports the host's edition", async () => {
    const { routes } = v1Host({ edition: "cloud" });
    const body = await (await routes.v1Me.GET(new NextRequest("http://localhost/api/v1/me", { headers: bearer }))).json();
    expect(body.data.instance).toEqual({ edition: "cloud", apiVersion: "v1" });
  });

  it("refuses a missing or wrong key in the v1 shape and counts the failure per IP", async () => {
    const { routes, rateLimit } = v1Host();

    for (const headers of [{}, { Authorization: "Bearer snl_bad" }] as Record<string, string>[]) {
      const response = await routes.v1Me.GET(new NextRequest("http://localhost/api/v1/me", { headers }));
      expect(response.status).toBe(401);
      const body = await response.json();
      expect(body.error).toMatchObject({ code: "UNAUTHORIZED", requestId: response.headers.get("X-Request-Id") });
      expect(body.error.hint).toContain("Bearer");
    }
    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "apiAuthFailure");
    expect(rateLimit.limitRequest).not.toHaveBeenCalledWith(expect.anything(), "apiV1", expect.anything());
  });

  it("passes the request's headers to the token check", async () => {
    const { routes, resolvePrincipal } = v1Host();
    await routes.v1Me.GET(
      new NextRequest("http://localhost/api/v1/me", { headers: { ...bearer, "Senlo-Mcp-Secret": "shared" } }),
    );
    const request = resolvePrincipal.mock.calls[0]![1];
    expect(request.header("senlo-mcp-secret")).toBe("shared");
    expect(request.header("X-Missing")).toBeNull();
  });

  it("answers a token check's own refusal with its message and hint, counted per IP", async () => {
    const resolvePrincipal = vi.fn(async () => {
      throw new UnauthorizedError("The access token has expired.", "Reconnect Senlo in your AI app.");
    });
    const { routes, rateLimit } = fakeHost({ auth: { resolvePrincipal, describePrincipal: vi.fn() } });
    const response = await routes.v1Me.GET(new NextRequest("http://localhost/api/v1/me", { headers: bearer }));
    expect(response.status).toBe(401);
    expect((await response.json()).error).toMatchObject({
      code: "UNAUTHORIZED",
      message: "The access token has expired.",
      hint: "Reconnect Senlo in your AI app.",
    });
    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "apiAuthFailure");
  });

  it("answers a token check's 403 as is, without counting a failed sign-in", async () => {
    const resolvePrincipal = vi.fn(async () => {
      throw new ForbiddenError("Workspace", "You no longer have access to this workspace.", "Ask for the editor role.");
    });
    const { routes, rateLimit } = fakeHost({ auth: { resolvePrincipal, describePrincipal: vi.fn() } });
    const response = await routes.v1Me.GET(new NextRequest("http://localhost/api/v1/me", { headers: bearer }));
    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatchObject({ code: "FORBIDDEN", hint: "Ask for the editor role." });
    expect(rateLimit.limitRequest).not.toHaveBeenCalledWith(expect.anything(), "apiAuthFailure");
  });

  it("limits per key and per project, not per IP", async () => {
    const { routes, rateLimit } = v1Host();
    await routes.v1Me.GET(new NextRequest("http://localhost/api/v1/me", { headers: bearer }));
    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "apiV1", "key:1");
    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "apiV1Project", "project:7");
    // An ordinary route has no test-send limit.
    expect(rateLimit.limitRequest).not.toHaveBeenCalledWith(expect.anything(), "apiV1Test", expect.anything());
  });

  it("limits an OAuth user across all their projects", async () => {
    const { routes, rateLimit } = v1Host({}, { ...principal, source: "oauth", actor: { userId: "u9" } });
    await routes.v1Me.GET(new NextRequest("http://localhost/api/v1/me", { headers: bearer }));
    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "apiV1", "user:u9");
  });

  it("names the limit that was hit, and how long to wait", async () => {
    const limited = NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "20" } });
    const limitRequest = vi.fn(async (_req: unknown, bucket: string) => (bucket === "apiV1Project" ? limited : null));
    const rateLimit = {
      limitRequest,
      limits: { apiV1Project: { limit: 600, windowSeconds: 60 } },
    } as unknown as SenloRateLimit;
    const { routes } = v1Host({ rateLimit });

    const response = await routes.v1Me.GET(new NextRequest("http://localhost/api/v1/me", { headers: bearer }));
    expect(response.status).toBe(429);
    expect((await response.json()).error).toMatchObject({
      code: "RATE_LIMITED",
      message: "Too many API requests in this workspace, all keys and users together (600 a minute).",
      hint: "Wait 20 seconds, then retry.",
      details: { retryAfter: 20 },
    });
  });

  it("answers the limiter's 429 in the v1 shape, with Retry-After", async () => {
    const limited = NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "12" } });
    const rateLimit = { limitRequest: vi.fn(async () => limited) } as unknown as SenloRateLimit;
    const { routes, describePrincipal } = v1Host({ rateLimit });

    const response = await routes.v1Me.GET(new NextRequest("http://localhost/api/v1/me", { headers: bearer }));
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("12");
    expect((await response.json()).error.code).toBe("RATE_LIMITED");
    expect(describePrincipal).not.toHaveBeenCalled();
  });

  it("refuses a key without the manage permission", async () => {
    const { routes, describePrincipal } = v1Host({}, { ...principal, permissions: ["send"] });
    const response = await routes.v1Me.GET(new NextRequest("http://localhost/api/v1/me", { headers: bearer }));

    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatchObject({
      code: "PERMISSION_REQUIRED",
      details: { permission: "manage" },
    });
    expect(describePrincipal).not.toHaveBeenCalled();
  });

  it("hides an unexpected failure behind INTERNAL_ERROR and logs it with the request id", async () => {
    const { routes, describePrincipal, logger } = v1Host();
    describePrincipal.mockRejectedValueOnce(new Error("connection refused at 10.0.0.5"));

    const response = await routes.v1Me.GET(new NextRequest("http://localhost/api/v1/me", { headers: bearer }));
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(body)).not.toContain("10.0.0.5");
    expect(logger.error).toHaveBeenCalledWith(
      "API v1 getMe failed",
      expect.objectContaining({ requestId: body.error.requestId, projectId: 7 }),
    );
  });

  it("serves the OpenAPI document without a key", async () => {
    const { routes } = v1Host();
    const response = await routes.v1OpenApi.GET();
    expect(response.status).toBe(200);
    const doc = await response.json();
    expect(doc.openapi).toBe("3.0.3");
    expect(doc.paths["/api/v1/me"].get).toBeDefined();
  });
});

describe("API v1 templates", () => {
  const principal = { projectId: 7, permissions: ["manage"], source: "api_key", actor: { apiKeyId: 1 }, client: null };
  const at = new Date("2026-11-27T10:00:00Z");
  const template = {
    id: 5,
    projectId: 7,
    name: "Reset",
    subject: "Reset your password",
    preheader: null,
    html: "<html/>",
    designJson: { version: 1, rows: [], settings: {} },
    status: "draft",
    locale: "en",
    createdAt: at,
    updatedAt: at,
  };
  const asJson = {
    id: 5,
    name: "Reset",
    format: "design",
    subject: "Reset your password",
    preheader: null,
    locale: "en",
    status: "draft",
    createdAt: at.toISOString(),
    updatedAt: at.toISOString(),
  };

  function templatesHost(templateService: Record<string, unknown>) {
    return fakeHost({
      auth: { resolvePrincipal: vi.fn(async (t: string) => (t === "snl_good" ? principal : null)) },
      idempotency: { begin: vi.fn(async () => ({ run: true, id: 1 })), complete: vi.fn(), release: vi.fn() },
      template: templateService,
    });
  }
  const call = (method: string, path: string, body?: unknown) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: { ...bearer, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it("lists a page without designs, passing limit and cursor", async () => {
    const listPage = vi.fn(async () => ({ items: [template], nextCursor: "abc" }));
    const { routes } = templatesHost({ listPage });

    const response = await routes.v1Templates.GET(call("GET", "/api/v1/templates?limit=1"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { items: [asJson], nextCursor: "abc" } });
    expect(listPage).toHaveBeenCalledWith(principal, 7, { limit: 1, beforeId: null });

    const bad = await routes.v1Templates.GET(call("GET", "/api/v1/templates?limit=500"));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.issues[0].path).toBe("limit");
  });

  it("creates with 201 and the design, or checks only on dryRun", async () => {
    const createFromApi = vi.fn(async (_p: unknown, _id: number, _b: unknown, o: { dryRun: boolean }) => (o.dryRun ? null : template));
    const { routes } = templatesHost({ createFromApi });
    const body = { name: "Reset", subject: "Reset your password", design: { rows: [] } };

    const created = await routes.v1Templates.POST(call("POST", "/api/v1/templates", body));
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ data: { ...asJson, design: template.designJson, html: null, warnings: [] } });
    expect(createFromApi).toHaveBeenCalledWith(principal, 7, body, { dryRun: false });

    const checked = await routes.v1Templates.POST(call("POST", "/api/v1/templates?dryRun=true", body));
    expect(checked.status).toBe(200);
    expect(await checked.json()).toEqual({ data: { valid: true, warnings: [] } });
  });

  it("warns about the design on create, change and their dry runs", async () => {
    const homeButton = {
      version: 4,
      settings: {},
      rows: [
        {
          id: "r",
          type: "row",
          settings: {},
          columns: [{ id: "c", width: 100, blocks: [{ id: "b", type: "button", data: { text: "Reactivate", href: "https://senlo.io" } }] }],
        },
      ],
    };
    const stored = { ...template, designJson: homeButton };
    const createFromApi = vi.fn(async (_p: unknown, _id: number, _b: unknown, o: { dryRun: boolean }) => (o.dryRun ? null : stored));
    const updateFromApi = vi.fn(async (_p: unknown, _id: number, _b: unknown, o: { dryRun: boolean }) => (o.dryRun ? null : stored));
    const { routes } = templatesHost({ createFromApi, updateFromApi });
    const body = { name: "Win-back", subject: "Come back", design: homeButton };
    const homeWarning = expect.stringContaining('Button "b" ("Reactivate") links to https://senlo.io');

    const created = await (await routes.v1Templates.POST(call("POST", "/api/v1/templates", body))).json();
    expect(created.data.warnings).toEqual([homeWarning]);
    const dry = await (await routes.v1Templates.POST(call("POST", "/api/v1/templates?dryRun=true", body))).json();
    expect(dry).toEqual({ data: { valid: true, warnings: [homeWarning] } });

    // Reading it answers the same warnings, for an agent asked to review the template.
    const getWithDesign = vi.fn(async () => ({ template: stored, design: homeButton }));
    const read = templatesHost({ getWithDesign }).routes;
    const got = await (await read.v1Template.GET(call("GET", "/api/v1/templates/5"), params({ id: "5" }))).json();
    expect(got.data.warnings).toEqual([homeWarning]);

    // A change answers for the whole stored design, even when only the subject was sent.
    const patched = await (await routes.v1Template.PATCH(call("PATCH", "/api/v1/templates/5", { subject: "New" }), params({ id: "5" }))).json();
    expect(patched.data.warnings).toEqual([homeWarning]);
    // A dry run checks the design it was sent; without one, there is nothing new.
    const dryDesign = await routes.v1Template.PATCH(call("PATCH", "/api/v1/templates/5?dryRun=true", { design: homeButton }), params({ id: "5" }));
    expect((await dryDesign.json()).data.warnings).toEqual([homeWarning]);
    const drySubject = await routes.v1Template.PATCH(call("PATCH", "/api/v1/templates/5?dryRun=true", { subject: "x" }), params({ id: "5" }));
    expect((await drySubject.json()).data).toEqual({ valid: true, warnings: [] });
  });

  it("reads an HTML template as its code, with no design and no design warnings", async () => {
    const imported = { ...template, designJson: null, html: "<p>Hi {{FNAME}}</p>" };
    const getWithDesign = vi.fn(async () => ({ template: imported, design: { version: 1, rows: [], settings: {} } }));
    const listPage = vi.fn(async () => ({ items: [imported], nextCursor: null }));
    const { routes } = templatesHost({ getWithDesign, listPage });

    const got = await (await routes.v1Template.GET(call("GET", "/api/v1/templates/5"), params({ id: "5" }))).json();
    expect(got.data).toMatchObject({ id: 5, format: "html", design: null, html: "<p>Hi {{FNAME}}</p>", warnings: [] });
    const list = await (await routes.v1Templates.GET(call("GET", "/api/v1/templates"))).json();
    expect(list.data.items[0]).toMatchObject({ format: "html" });
    expect(list.data.items[0]).not.toHaveProperty("html");
  });

  it("reads and changes one template; a malformed id is a 404 that never reaches the service", async () => {
    const getWithDesign = vi.fn(async () => ({ template, design: template.designJson }));
    const updateFromApi = vi.fn(async () => template);
    const { routes } = templatesHost({ getWithDesign, updateFromApi });

    const got = await routes.v1Template.GET(call("GET", "/api/v1/templates/5"), params({ id: "5" }));
    expect((await got.json()).data).toMatchObject({ id: 5, design: { rows: [] }, warnings: [] });
    expect(getWithDesign).toHaveBeenCalledWith(principal, 5);

    const patched = await routes.v1Template.PATCH(call("PATCH", "/api/v1/templates/5", { subject: "New" }), params({ id: "5" }));
    expect(patched.status).toBe(200);
    expect(updateFromApi).toHaveBeenCalledWith(principal, 5, { subject: "New" }, { dryRun: false });

    for (const raw of ["x", "0", "-1", "1.5", "5e2"]) {
      const response = await routes.v1Template.GET(call("GET", `/api/v1/templates/${raw}`), params({ id: raw }));
      expect(response.status).toBe(404);
    }
    expect(getWithDesign).toHaveBeenCalledTimes(1);
  });

  it("previews and sends a test", async () => {
    const previewFromApi = vi.fn(async () => ({ subject: "Hi", html: "<html/>", text: "Hi" }));
    const sendTestFromApi = vi.fn(async () => ({ to: "a@x.io", messageId: "m-1" }));
    const { routes } = templatesHost({ previewFromApi, sendTestFromApi });

    const preview = await routes.v1TemplatePreview.POST(call("POST", "/api/v1/templates/preview", { templateId: 5 }));
    expect(await preview.json()).toEqual({ data: { subject: "Hi", html: "<html/>", text: "Hi" } });
    expect(previewFromApi).toHaveBeenCalledWith(principal, 7, { templateId: 5 });

    const sent = await routes.v1TemplateTestSend.POST(
      call("POST", "/api/v1/templates/5/test-send", { to: "a@x.io" }),
      params({ id: "5" }),
    );
    expect(await sent.json()).toEqual({ data: { sent: true, to: "a@x.io", messageId: "m-1" } });
    expect(sendTestFromApi).toHaveBeenCalledWith(principal, 5, { to: "a@x.io" });
  });

  it("limits test sends per project, by the minute and by the hour", async () => {
    const sendTestFromApi = vi.fn(async () => ({ to: "a@x.io", messageId: "m-1" }));
    const { routes, rateLimit } = templatesHost({ sendTestFromApi });
    await routes.v1TemplateTestSend.POST(call("POST", "/api/v1/templates/5/test-send", { to: "a@x.io" }), params({ id: "5" }));
    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "apiV1Test", "project:7");
    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "apiV1TestHourly", "project:7");
  });

  it("sends no test once the test-send limit is hit", async () => {
    const sendTestFromApi = vi.fn(async () => ({ to: "a@x.io", messageId: "m-1" }));
    const { routes, rateLimit } = templatesHost({ sendTestFromApi });
    const limited = NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "40" } });
    vi.mocked(rateLimit.limitRequest).mockImplementation((async (_req: unknown, bucket: string) =>
      bucket === "apiV1Test" ? limited : null) as never);

    const response = await routes.v1TemplateTestSend.POST(
      call("POST", "/api/v1/templates/5/test-send", { to: "a@x.io" }),
      params({ id: "5" }),
    );
    expect(response.status).toBe(429);
    expect((await response.json()).error.message).toContain("Each one is a real email.");
    expect(sendTestFromApi).not.toHaveBeenCalled();
  });
});

describe("API v1 triggers", () => {
  const principal = { projectId: 7, permissions: ["manage"], source: "api_key", actor: { apiKeyId: 1 }, client: null };
  const at = new Date("2026-11-27T10:00:00Z");
  const trigger = {
    id: 9,
    projectId: 7,
    name: "Password reset",
    description: null,
    type: "TRIGGERED",
    status: "DRAFT",
    templateId: 5,
    localeTemplates: null,
    fromName: null,
    fromEmail: "hi@x.io",
    variablesSchema: { userName: "Ada" },
    createdAt: at,
    updatedAt: at,
  };
  const asJson = {
    id: 9,
    name: "Password reset",
    description: null,
    templateId: 5,
    localeTemplates: null,
    fromName: null,
    fromEmail: "hi@x.io",
    variablesSchema: { userName: "Ada" },
    createdAt: at.toISOString(),
    updatedAt: at.toISOString(),
  };
  const host = (campaign: Record<string, unknown>) =>
    fakeHost({
      auth: { resolvePrincipal: vi.fn(async (t: string) => (t === "snl_good" ? principal : null)) },
      idempotency: { begin: vi.fn(async () => ({ run: true, id: 1 })), complete: vi.fn(), release: vi.fn() },
      campaign,
    });
  const call = (method: string, path: string, body?: unknown) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: { ...bearer, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it("lists, creates and dry-runs", async () => {
    const listPage = vi.fn(async () => ({ items: [trigger], nextCursor: null }));
    const check = { valid: true, warnings: ["variablesSchema lists name, which the template does not use."] };
    const createFromApi = vi.fn(async (_p: unknown, _id: number, _b: unknown, o: { dryRun: boolean }) => (o.dryRun ? check : trigger));
    const { routes } = host({ listPage, createFromApi });

    expect(await (await routes.v1Triggers.GET(call("GET", "/api/v1/triggers"))).json()).toEqual({
      data: { items: [asJson], nextCursor: null },
    });
    expect(listPage).toHaveBeenCalledWith(principal, 7, { limit: 50, beforeId: null });

    const created = await routes.v1Triggers.POST(call("POST", "/api/v1/triggers", { name: "Password reset", templateId: 5 }));
    expect(created.status).toBe(201);
    expect((await created.json()).data).toEqual(asJson);

    const checked = await routes.v1Triggers.POST(call("POST", "/api/v1/triggers?dryRun=true", { name: "x", templateId: 5 }));
    expect(checked.status).toBe(200);
    expect(await checked.json()).toEqual({ data: check });
  });

  it("reads and changes one trigger", async () => {
    const getTrigger = vi.fn(async () => trigger);
    const updateFromApi = vi.fn(async () => trigger);
    const { routes } = host({ getTrigger, updateFromApi });

    expect((await (await routes.v1Trigger.GET(call("GET", "/api/v1/triggers/9"), params({ id: "9" }))).json()).data).toEqual(asJson);
    expect(getTrigger).toHaveBeenCalledWith(principal, 9);

    await routes.v1Trigger.PATCH(call("PATCH", "/api/v1/triggers/9", { templateId: 6 }), params({ id: "9" }));
    expect(updateFromApi).toHaveBeenCalledWith(principal, 9, { templateId: 6 }, { dryRun: false });

    updateFromApi.mockResolvedValueOnce({ valid: true, warnings: ["w"] } as never);
    const checked = await routes.v1Trigger.PATCH(call("PATCH", "/api/v1/triggers/9?dryRun=true", { name: "x" }), params({ id: "9" }));
    expect(await checked.json()).toEqual({ data: { valid: true, warnings: ["w"] } });

    expect((await routes.v1Trigger.GET(call("GET", "/api/v1/triggers/abc"), params({ id: "abc" }))).status).toBe(404);
  });
});

describe("API v1 automations", () => {
  const principal = { projectId: 7, permissions: ["manage"], source: "api_key", actor: { apiKeyId: 1 }, client: null };
  const at = new Date("2026-11-27T10:00:00Z");
  const workflow = { id: 30, projectId: 7, name: "Onboarding", description: null, status: "DRAFT", createdAt: at, updatedAt: at };
  const exp = { format: "senlo.workflow", version: 1, name: "Onboarding", settings: {}, nodes: [], edges: [] };
  const asJson = {
    id: 30,
    name: "Onboarding",
    description: null,
    status: "DRAFT",
    triggerEvent: null,
    activeVersionId: null,
    createdAt: at.toISOString(),
    updatedAt: at.toISOString(),
  };
  const host = (services: Record<string, unknown>) =>
    fakeHost({
      auth: { resolvePrincipal: vi.fn(async (t: string) => (t === "snl_good" ? principal : null)) },
      idempotency: { begin: vi.fn(async () => ({ run: true, id: 1 })), complete: vi.fn(), release: vi.fn() },
      ...services,
    });
  const call = (method: string, path: string, body?: unknown) =>
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: { ...bearer, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const workflowService = (over: Record<string, unknown> = {}) => ({
    requireWorkflow: vi.fn(async () => workflow),
    exportWorkflow: vi.fn(async () => exp),
    ...over,
  });

  it("lists, creates (201 with the export) and dry-runs", async () => {
    const listPage = vi.fn(async () => ({ items: [workflow], nextCursor: null }));
    const createFromApi = vi.fn(async (_p: unknown, _id: number, _b: unknown, o: { dryRun: boolean }) => ({
      workflow: o.dryRun ? null : workflow,
      warnings: ['The event "x" has never come to this workspace'],
    }));
    const { routes } = host({ workflow: workflowService({ listPage, createFromApi }) });

    expect(await (await routes.v1Automations.GET(call("GET", "/api/v1/automations"))).json()).toEqual({
      data: { items: [asJson], nextCursor: null },
    });
    const created = await routes.v1Automations.POST(call("POST", "/api/v1/automations", { workflow: exp }));
    expect(created.status).toBe(201);
    expect((await created.json()).data).toEqual({ ...asJson, workflow: exp, warnings: ['The event "x" has never come to this workspace'] });
    expect(createFromApi).toHaveBeenCalledWith(principal, 7, { workflow: exp }, { dryRun: false });

    const checked = await routes.v1Automations.POST(call("POST", "/api/v1/automations?dryRun=true", { workflow: exp }));
    expect(await checked.json()).toEqual({ data: { valid: true, warnings: ['The event "x" has never come to this workspace'] } });
  });

  it("reads, replaces, publishes and pauses one automation", async () => {
    const replaceFromApi = vi.fn(async (_p: unknown, _id: number, _b: unknown, o: { dryRun: boolean }) => ({
      workflow: o.dryRun ? null : workflow,
      warnings: ["w"],
    }));
    const publish = vi.fn(async () => ({ ...workflow, status: "ACTIVE" }));
    const pause = vi.fn(async () => ({ ...workflow, status: "PAUSED" }));
    const savedWarnings = vi.fn(async () => ['Step "w" waits for "paid", the goal\'s event.']);
    const { routes } = host({ workflow: workflowService({ replaceFromApi, publish, pause, savedWarnings }) });

    const got = await routes.v1Automation.GET(call("GET", "/api/v1/automations/30"), params({ id: "30" }));
    expect((await got.json()).data).toEqual({ ...asJson, workflow: exp, warnings: ['Step "w" waits for "paid", the goal\'s event.'] });
    expect(savedWarnings).toHaveBeenCalledWith(principal, 30);

    const replaced = await routes.v1Automation.PUT(call("PUT", "/api/v1/automations/30", { workflow: exp }), params({ id: "30" }));
    expect((await replaced.json()).data).toEqual({ ...asJson, workflow: exp, warnings: ["w"] });
    expect(replaceFromApi).toHaveBeenCalledWith(principal, 30, { workflow: exp }, { dryRun: false });
    const dry = await routes.v1Automation.PUT(call("PUT", "/api/v1/automations/30?dryRun=true", { workflow: exp }), params({ id: "30" }));
    expect(await dry.json()).toEqual({ data: { valid: true, warnings: ["w"] } });

    const live = await routes.v1AutomationPublish.POST(call("POST", "/api/v1/automations/30/publish"), params({ id: "30" }));
    expect((await live.json()).data.status).toBe("ACTIVE");
    const paused = await routes.v1AutomationPause.POST(call("POST", "/api/v1/automations/30/pause"), params({ id: "30" }));
    expect((await paused.json()).data.status).toBe("PAUSED");
  });

  it("lists the project's events, and describes one (201), or checks it on a dry run", async () => {
    const paid = {
      name: "order_paid",
      kind: "described",
      source: "server",
      description: "An order was paid",
      fields: [{ name: "total", type: "number" }],
      lastSeenAt: at,
      last7Days: 1,
      last30Days: null,
      usedBy: [{ workflowId: 30, name: "Receipt", status: "ACTIVE", roles: ["trigger"] }],
    };
    const asJson = {
      ...paid,
      lastSeenAt: at.toISOString(),
      usedBy: [{ automationId: 30, name: "Receipt", status: "ACTIVE", roles: ["trigger"] }],
    };
    const listForApi = vi.fn(async () => [paid]);
    const createFromApi = vi.fn(async (_c: unknown, _p: number, _b: unknown, o: { dryRun: boolean }) =>
      o.dryRun ? { valid: true, warnings: [] } : paid,
    );
    const { routes } = host({ eventRegistry: { listForApi, createFromApi } });

    const listed = await routes.v1Events.GET(call("GET", "/api/v1/events"));
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ data: { items: [asJson] } });
    expect(listForApi).toHaveBeenCalledWith(principal, 7);

    const body = { name: "order_paid", description: "An order was paid" };
    const created = await routes.v1Events.POST(call("POST", "/api/v1/events", body));
    expect(created.status).toBe(201);
    expect((await created.json()).data).toEqual(asJson);
    expect(createFromApi).toHaveBeenCalledWith(principal, 7, body, { dryRun: false });

    const checked = await routes.v1Events.POST(call("POST", "/api/v1/events?dryRun=true", body));
    expect(checked.status).toBe(200);
    expect(await checked.json()).toEqual({ data: { valid: true, warnings: [] } });
  });

  it("lists, reads and creates segments, and says on a dry run how many match", async () => {
    const segment = { id: 5, projectId: 7, name: "On trial", rules: { op: "and", rules: [] }, status: "ready", memberCount: 12, createdAt: at, updatedAt: at };
    const asJson = { id: 5, name: "On trial", status: "ready", contacts: 12, rules: segment.rules, createdAt: at.toISOString(), updatedAt: at.toISOString() };
    const list = vi.fn(async () => [segment]);
    const get = vi.fn(async () => segment);
    const createFromApi = vi.fn(async (_c: unknown, _p: number, _b: unknown, o: { dryRun: boolean }) =>
      o.dryRun
        ? { segment: null, preview: { matching: 3, checked: 9, complete: true }, warnings: ["w"] }
        : { segment: { ...segment, status: "building", memberCount: 0 }, preview: null, warnings: ["w"] },
    );
    const { routes } = host({ segment: { list, get, createFromApi } });

    expect(await (await routes.v1Segments.GET(call("GET", "/api/v1/segments"))).json()).toEqual({ data: { items: [asJson] } });
    expect(list).toHaveBeenCalledWith(principal, 7);
    expect(await (await routes.v1Segment.GET(call("GET", "/api/v1/segments/5"), params({ id: "5" }))).json()).toEqual({ data: asJson });
    expect(get).toHaveBeenCalledWith(principal, 5);

    const created = await routes.v1Segments.POST(call("POST", "/api/v1/segments", { name: "On trial" }));
    expect(created.status).toBe(201);
    expect((await created.json()).data).toMatchObject({ status: "building", contacts: null, warnings: ["w"] });
    const checked = await routes.v1Segments.POST(call("POST", "/api/v1/segments?dryRun=true", { name: "On trial" }));
    expect(checked.status).toBe(200);
    expect(await checked.json()).toEqual({ data: { valid: true, warnings: ["w"], matching: 3, checked: 9, complete: true } });
  });

  it("answers a draft that cannot go live with 409 and the reasons", async () => {
    const { NotPublishableError } = await import("@senlo/core");
    const publish = vi.fn(async () => {
      throw new NotPublishableError("This automation cannot go live yet.", ["Add a trigger before going live."]);
    });
    const { routes } = host({ workflow: workflowService({ publish }) });
    const response = await routes.v1AutomationPublish.POST(call("POST", "/api/v1/automations/30/publish"), params({ id: "30" }));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatchObject({
      code: "NOT_PUBLISHABLE",
      details: { reasons: ["Add a trigger before going live."] },
    });
  });

  it("starts a test run (201) and shows a run with its steps typed from the graph", async () => {
    const startTestRun = vi.fn(async () => ({ runId: 5 }));
    const getRun = vi.fn(async () => ({
      run: {
        id: 5,
        workflowId: 30,
        contactId: 3,
        contactEmail: "a@x.io",
        status: "COMPLETED",
        exitReason: null,
        currentNodeId: null,
        isTest: true,
        versionId: 2,
        startedAt: at,
        completedAt: at,
        context: {},
        wakeAt: null,
        waitingEvent: null,
        generation: 0,
      },
      steps: [{ id: 1, executionId: 5, nodeId: "m1", status: "FAILED", result: { error: "No variable" }, startedAt: at, completedAt: at }],
      graph: { nodes: [{ id: "m1", type: "action", data: {} }], edges: [] },
    }));
    const { routes, rateLimit } = host({ automationRuns: { startTestRun, getRun } });

    const started = await routes.v1AutomationTestRuns.POST(
      call("POST", "/api/v1/automations/30/test-runs", { email: "a@x.io" }),
      params({ id: "30" }),
    );
    expect(started.status).toBe(201);
    expect(await started.json()).toEqual({ data: { runId: 5 } });
    expect(startTestRun).toHaveBeenCalledWith(principal, 30, { email: "a@x.io" });
    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "apiV1Test", "project:7");

    const run = await routes.v1AutomationRun.GET(call("GET", "/api/v1/automation-runs/5"), params({ id: "5" }));
    expect((await run.json()).data).toMatchObject({
      id: 5,
      automationId: 30,
      status: "COMPLETED",
      isTest: true,
      steps: [{ nodeId: "m1", type: "action", status: "FAILED", result: { error: "No variable" }, completedAt: at.toISOString() }],
    });
  });

  it("answers each A/B test's state and variant results with their rates", async () => {
    const abTests = vi.fn(async () => [
      {
        nodeId: "ab",
        state: { workflowId: 30, nodeId: "ab", startedAt: at, winner: "B", winnerAt: at },
        variants: [
          { id: "A", entered: 10, converted: 1, sent: 10, delivered: 8, uniqueOpened: 4, uniqueClicked: 2, unsubscribed: 0 },
          { id: "B", entered: 0, converted: 0, sent: 0, delivered: 0, uniqueOpened: 0, uniqueClicked: 0, unsubscribed: 0 },
        ],
      },
      { nodeId: "ab2", state: null, variants: [] },
    ]);
    const { routes } = host({ automationRuns: { abTests } });
    const response = await routes.v1AutomationAbTests.GET(call("GET", "/api/v1/automations/30/ab-tests"), params({ id: "30" }));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      automationId: 30,
      items: [
        {
          nodeId: "ab",
          status: "winner",
          startedAt: at.toISOString(),
          winner: "B",
          winnerAt: at.toISOString(),
          variants: [
            { id: "A", entered: 10, converted: 1, sent: 10, delivered: 8, uniqueOpened: 4, uniqueClicked: 2, unsubscribed: 0, openRate: 0.5, clickRate: 0.25, conversionRate: 0.1 },
            { id: "B", entered: 0, converted: 0, sent: 0, delivered: 0, uniqueOpened: 0, uniqueClicked: 0, unsubscribed: 0, openRate: 0, clickRate: 0, conversionRate: 0 },
          ],
        },
        { nodeId: "ab2", status: "not_started", startedAt: null, winner: null, winnerAt: null, variants: [] },
      ],
    });
    expect(abTests).toHaveBeenCalledWith(principal, 30);
  });

  it("passes the period from the query and answers the report", async () => {
    const messages = { sent: 2, delivered: 2, bounced: 0, complained: 0, failed: 0, opened: 1, clicked: 0, uniqueOpened: 1, uniqueClicked: 0, unsubscribed: 0 };
    const usd = [{ currency: "USD", amountMinor: 2950, payments: 1 }];
    const report = vi.fn(async () => ({
      period: { days: 7, interval: "day" },
      runs: { started: 3, running: 1, completed: 1, goal: 1, failed: 0, cancelled: 0 },
      nodes: [
        { nodeId: "m1", total: 2, active: 0, completed: 2, failed: 0, skipped: 0, messages: { channel: "email", ...messages }, revenue: usd },
        { nodeId: "d1", total: 2, active: 1, completed: 1, failed: 0, skipped: 0, exited: 1 },
      ],
      series: [{ timestamp: "2026-12-11T00:00:00.000Z", entered: 3, sent: 2, converted: 1, opened: 1, clicked: 0 }],
      sent: 2,
      messages,
      revenue: { amounts: usd, testMode: false, connected: true },
    }));
    const { routes } = host({ automationRuns: { report } });
    const response = await routes.v1AutomationStats.GET(
      call("GET", "/api/v1/automations/30/stats?days=7"),
      params({ id: "30" }),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      automationId: 30,
      days: 7,
      interval: "day",
      channel: null,
      runs: { started: 3, running: 1, completed: 1, goal: 1, failed: 0, cancelled: 0 },
      sent: 2,
      messages,
      steps: [
        { nodeId: "m1", total: 2, active: 0, completed: 2, skipped: 0, failed: 0, exited: 0, messages: { channel: "email", ...messages }, revenue: [{ currency: "USD", amount: 29.5, payments: 1 }] },
        { nodeId: "d1", total: 2, active: 1, completed: 1, skipped: 0, failed: 0, exited: 1, messages: null, revenue: [] },
      ],
      revenue: { amounts: [{ currency: "USD", amount: 29.5, payments: 1 }], testMode: false, connected: true },
      series: [{ timestamp: "2026-12-11T00:00:00.000Z", entered: 3, sent: 2, converted: 1, opened: 1, clicked: 0 }],
    });
    expect(report).toHaveBeenCalledWith(principal, 30, { days: "7" });
  });
});

describe("API v1 guide", () => {
  it("serves the guide without a key", async () => {
    const { routes } = fakeHost();
    const response = await routes.v1Guide.GET();
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.guide).toContain("# Senlo for coding agents");
    expect(data.blocks.length).toBeGreaterThan(5);
  });
});

describe("tracker script", () => {
  it("serves s.js as cacheable JavaScript", async () => {
    const { routes } = fakeHost();
    const response = await routes.trackerScript.GET();
    expect(response.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
    expect(response.headers.get("cache-control")).toContain("public");
    expect(await response.text()).toContain("/api/collect");
  });
});

describe("site collect", () => {
  const collect = (body: string, origin = "https://acme.com") =>
    new NextRequest("http://localhost/api/collect", {
      method: "POST",
      headers: { "content-type": "text/plain", origin },
      body,
    });
  const KEY = "pk_aaaaaaaaaaaaaaaaaaaaaaaa";

  it("answers an accepted request with the visitor token and CORS for that origin only", async () => {
    const collectFn = vi.fn(async () => ({ status: "ok", allowOrigin: "https://acme.com", visitor: "V", stored: 1 }));
    const { routes } = fakeHost({ siteCollect: { collect: collectFn } });

    const response = await routes.siteCollect.POST(collect(JSON.stringify({ key: KEY, views: [{ path: "/" }] })));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ visitor: "V" });
    expect(response.headers.get("access-control-allow-origin")).toBe("https://acme.com");
    expect(response.headers.get("vary")).toBe("Origin");
    expect(collectFn).toHaveBeenCalledWith({ key: KEY, views: [{ path: "/" }] }, "https://acme.com");
  });

  it("refuses a forbidden key or origin without CORS headers, and junk with 400", async () => {
    const collectFn = vi.fn(async () => ({ status: "forbidden" }));
    const { routes } = fakeHost({ siteCollect: { collect: collectFn } });

    const forbidden = await routes.siteCollect.POST(collect(JSON.stringify({ key: KEY })));
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("access-control-allow-origin")).toBeNull();

    expect((await routes.siteCollect.POST(collect("not json"))).status).toBe(400);
    expect((await routes.siteCollect.POST(collect("x".repeat(17 * 1024)))).status).toBe(413);
    expect(collectFn).toHaveBeenCalledTimes(1);
  });

  it("is limited per IP and per site key", async () => {
    const { routes, rateLimit } = fakeHost({ siteCollect: { collect: vi.fn(async () => ({ status: "invalid" })) } });

    await routes.siteCollect.POST(collect(JSON.stringify({ key: KEY })));

    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "siteCollect");
    expect(rateLimit.limitRequest).toHaveBeenCalledWith(expect.anything(), "siteCollectKey", `site:${KEY}`);
  });

  it("answers a preflight for the asking origin", async () => {
    const { routes } = fakeHost();
    const response = await routes.siteCollect.OPTIONS(
      new NextRequest("http://localhost/api/collect", { method: "OPTIONS", headers: { origin: "https://acme.com" } }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
  });
});
