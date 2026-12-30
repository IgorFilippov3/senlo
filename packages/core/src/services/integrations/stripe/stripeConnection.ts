// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import { FormValidationError } from "../../../errors";
import { parseInput } from "../../../validation";
import { STRIPE_API_VERSION, type StripeRequest, type StripeResponse } from "./stripeApi";
import type { StripeList } from "./types";

/** An integration's `config` for Stripe. */
export interface StripeConfig {
  apiKey?: string;
  webhookSecret?: string;
  /** The webhook endpoint Senlo created in the user's Stripe. */
  endpointId?: string;
}

const StripeInputSchema = z.object({
  apiKey: z
    .string({ required_error: "Enter the API key" })
    .trim()
    .min(1, "Enter the API key")
    .max(255, "This is not a Stripe API key")
    .refine((key) => !key.startsWith("pk_"), "This is a publishable key. Senlo needs a restricted or secret key: it starts with rk_ or sk_")
    .refine(
      (key) => /^(pk_|[rs]k_(test|live)_[A-Za-z0-9_]+$)/.test(key),
      "This is not a Stripe API key. It starts with rk_live_ or sk_live_, or the same with test",
    ),
});

/** What the key must be allowed, named as in Stripe's form for a restricted key. */
const READS = [
  ["customers", "Customers: Read"],
  ["subscriptions", "Subscriptions: Read"],
  ["products", "Products: Read"],
  // Which invoice a refund is for.
  ["invoice_payments", "Invoices: Read"],
  // One-time purchases: what was bought, and who bought it before (IHO-108).
  ["checkout/sessions", "Checkout Sessions: Read"],
  ["webhook_endpoints", "Webhook Endpoints: Write"],
] as const;

interface Endpoint {
  id: string;
  url: string;
  secret?: string;
}

const refuse = (message: string): never => {
  throw FormValidationError.field("apiKey", message);
};
const noPermission = (names: readonly string[]) =>
  refuse(`The key is missing permissions: ${names.join(", ")}. Add them to the key in Stripe, or create a new one.`);

/** Stripe's own words about a request it did not accept. */
const reasonOf = ({ status, body }: StripeResponse): string =>
  (body as { error?: { message?: string } } | null)?.error?.message ?? `error ${status}`;

/**
 * Checks the key and creates the webhook endpoint with it. Every missing
 * permission is named at once, and nothing is created until all are there.
 */
export async function connectStripe(
  input: unknown,
  webhookUrl: string,
  events: readonly string[],
  requestWith: (apiKey: string) => StripeRequest,
): Promise<StripeConfig> {
  const { apiKey } = parseInput(StripeInputSchema, input);
  const url = new URL(webhookUrl);
  if (url.protocol !== "https:") {
    throw new FormValidationError({}, [
      `Stripe sends webhooks only to a public https address, and this Senlo is at ${url.origin}.`,
    ]);
  }
  const request = requestWith(apiKey);

  const checks = await Promise.all(
    READS.map(async ([path, permission]) => ({
      permission,
      response: await request("GET", path, [["limit", path === "webhook_endpoints" ? "100" : "1"]]),
    })),
  );
  if (checks.some(({ response }) => response?.status === 401)) refuse("Stripe does not accept this key. It may have been deleted or expired.");
  const missing = checks.filter(({ response }) => response?.status === 403);
  if (missing.length > 0) noPermission(missing.map((c) => c.permission));
  const failed = checks.find(({ response }) => !response?.ok);
  if (failed) refuse(failed.response ? `Stripe answered: ${reasonOf(failed.response)}` : "Stripe did not answer. Try again in a minute.");

  const created = await request("POST", "webhook_endpoints", [
    ["url", webhookUrl],
    ["api_version", STRIPE_API_VERSION],
    ["description", "Senlo: billing events for automations"],
    ...events.map((event) => ["enabled_events[]", event] as const),
  ]);
  // The key could read the endpoints, which a Read permission allows too.
  if (created?.status === 403) noPermission(["Webhook Endpoints: Write"]);
  if (!created) return refuse("Stripe did not answer. Try again in a minute.");
  if (!created.ok) return refuse(`Stripe did not create the webhook: ${reasonOf(created)}`);
  const endpoint = created.body as Endpoint;

  // Left from an earlier connection of this workspace. Their secret is gone,
  // so each of their webhooks would be refused, also if one cannot be deleted.
  const before = (checks.find((c) => c.permission === "Webhook Endpoints: Write")!.response!.body as StripeList<Endpoint>).data;
  await Promise.all(before.filter((e) => e.url === webhookUrl).map((e) => request("DELETE", `webhook_endpoints/${e.id}`)));

  return { apiKey, webhookSecret: endpoint.secret, endpointId: endpoint.id };
}

/** Deletes the webhook endpoint; one that is already gone is fine. */
export async function disconnectStripe({ apiKey, endpointId }: StripeConfig, requestWith: (apiKey: string) => StripeRequest): Promise<void> {
  if (!apiKey || !endpointId) return;
  const response = await requestWith(apiKey)("DELETE", `webhook_endpoints/${encodeURIComponent(endpointId)}`);
  if (response?.ok || response?.status === 404) return;
  throw new Error(`Stripe did not delete the webhook: ${response ? reasonOf(response) : "no answer"}`);
}
