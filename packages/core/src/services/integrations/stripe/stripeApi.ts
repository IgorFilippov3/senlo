// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { IntegrationApiError, UnusableWebhookError, type IntegrationFetch } from "../types";

/**
 * The version of every request and of the webhook endpoint Senlo creates:
 * without it both follow the account's default, and each user's webhooks
 * would have fields of their own. The shapes in `./types.ts` are of this one.
 */
export const STRIPE_API_VERSION = "2025-08-27.basil";

/** Stripe gives a webhook some ten seconds; reading one takes up to three requests in a row. */
const STRIPE_TIMEOUT_MS = 5000;

export interface StripeResponse {
  status: number;
  ok: boolean;
  body: unknown;
}

/** One request to Stripe's REST API; null when Stripe did not answer. `params` go into the query, or into the form of a POST. */
export type StripeRequest = (
  method: "GET" | "POST" | "DELETE",
  path: string,
  params?: ReadonlyArray<readonly [string, string]>,
) => Promise<StripeResponse | null>;

export function stripeRequest(apiKey: string, fetchImpl: IntegrationFetch = fetch): StripeRequest {
  return async (method, path, params = []) => {
    const encoded = new URLSearchParams(params.map(([key, value]) => [key, value])).toString();
    const inBody = method === "POST";
    try {
      const response = await fetchImpl(`https://api.stripe.com/v1/${path}${!inBody && encoded ? `?${encoded}` : ""}`, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Stripe-Version": STRIPE_API_VERSION,
          ...(inBody ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        },
        ...(inBody ? { body: encoded } : {}),
        signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS),
      });
      return { status: response.status, ok: response.ok, body: await response.json() };
    } catch {
      return null;
    }
  };
}

/** What Senlo reads while it handles a webhook, as the user's key may read it. */
export type StripeGet = <T>(resource: StripeResource, id?: string, params?: Record<string, string>) => Promise<T>;
export type StripeResource = "customers" | "subscriptions" | "products" | "invoice_payments" | "checkout/sessions";

/** Error messages are shown to the user who connected Stripe. */
export function stripeGet(request: StripeRequest): StripeGet {
  return async <T>(resource: StripeResource, id?: string, params: Record<string, string> = {}) => {
    // An id may name a list under the record (`<session id>/line_items`): each part is encoded on its own.
    const path = id ? `${resource}/${id.split("/").map(encodeURIComponent).join("/")}` : resource;
    const response = await request("GET", path, Object.entries(params));
    if (!response) throw new IntegrationApiError("Stripe did not answer.");
    if (response.ok) return response.body as T;
    if (response.status === 401) throw new IntegrationApiError("Stripe refused the API key. Connect Stripe again with a new one.");
    if (response.status === 403) throw new IntegrationApiError(`The Stripe API key is not allowed to read ${resource}.`, true);
    if (response.status === 404) throw new UnusableWebhookError(`Stripe has no such record in ${resource}.`);
    throw new IntegrationApiError(`Stripe answered with an error (${response.status}).`);
  };
}
