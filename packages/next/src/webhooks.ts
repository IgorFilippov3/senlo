// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { NextResponse } from "next/server";
import { logError } from "@senlo/core";
import type { IntegrationWebhookResult, WebhookProviderType, WebhookResult } from "@senlo/core/server";
import type { SenloHost } from "./host";

const REJECTION_STATUS: Record<Extract<WebhookResult, { status: "rejected" }>["reason"], number> = {
  invalid_payload: 400,
  secret_not_configured: 401,
  invalid_signature: 401,
};

/** Rate limit, hand the raw request to `WebhookService`, map the result to a response. */
export async function handleProviderWebhook(
  host: SenloHost,
  req: Request,
  providerType: WebhookProviderType,
): Promise<NextResponse> {
  const limited = await host.rateLimit.limitRequest(req, "webhook");
  if (limited) return limited;

  const rawBody = await req.text();
  // Not logged anywhere: the headers carry the signature or the shared secret.
  const headers = Object.fromEntries(req.headers.entries());
  // SES names its provider here (`?provider=<id>`): SNS's handshake carries no project.
  const query = Object.fromEntries(new URL(req.url).searchParams.entries());

  try {
    const result = await host.getServices().webhook.handle(providerType, rawBody, headers, query);
    if (result.status === "rejected") {
      return NextResponse.json({ error: result.reason }, { status: REJECTION_STATUS[result.reason] });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    logError(host.logger, "Error processing provider webhook", error, { provider: providerType });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * `POST /api/webhooks/twilio?m=<log id>`: Twilio's status callback for one
 * SMS, form-encoded and signed. A rejected one answers 4xx; anything else
 * 200, so Twilio does not report it again.
 */
export async function handleTwilioWebhook(host: SenloHost, req: Request): Promise<NextResponse> {
  const limited = await host.rateLimit.limitRequest(req, "webhook");
  if (limited) return limited;

  const rawBody = await req.text();
  // Not logged anywhere: the headers carry the signature.
  const headers = Object.fromEntries(req.headers.entries());

  try {
    const result = await host.getServices().smsStatus.handleTwilio(rawBody, headers, req.url);
    if (result.status === "rejected") {
      return NextResponse.json({ error: result.reason }, { status: REJECTION_STATUS[result.reason] });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    logError(host.logger, "Error processing provider webhook", error, { provider: "TWILIO" });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

const INTEGRATION_REJECTION_STATUS: Record<
  Extract<IntegrationWebhookResult, { status: "rejected" }>["reason"],
  number
> = { not_found: 404, ...REJECTION_STATUS };

/** Ids are Postgres integers: a larger one would be a database error, not a miss. */
const MAX_INTEGRATION_ID = 2 ** 31 - 1;

/**
 * One webhook of a connected service. 200 once it is dealt with, also when
 * it was of no use: the service would only send it again. 500 for a
 * temporary failure, which is when that helps.
 */
export async function handleIntegrationWebhook(
  host: SenloHost,
  req: Request,
  provider: string,
  rawId: string,
): Promise<NextResponse> {
  const limited = await host.rateLimit.limitRequest(req, "webhook");
  if (limited) return limited;

  const id = /^[1-9]\d*$/.test(rawId) ? Number(rawId) : NaN;
  if (!(id <= MAX_INTEGRATION_ID)) return NextResponse.json({ error: "not_found" }, { status: 404 });

  try {
    // The signature is of the body as it was sent: it must not be parsed and written again.
    const rawBody = await req.text();
    const headers = Object.fromEntries(req.headers.entries());
    const result = await host.getServices().integrationWebhooks.handle(provider, id, rawBody, headers);
    if (result.status === "rejected") {
      return NextResponse.json({ error: result.reason }, { status: INTEGRATION_REJECTION_STATUS[result.reason] });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    logError(host.logger, "Integration webhook failed", error, { provider, integrationId: id });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
