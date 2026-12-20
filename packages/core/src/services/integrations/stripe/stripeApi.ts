// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { IntegrationApiError, UnusableWebhookError } from "../types";

/**
 * The version of every request and of the webhook endpoint Senlo creates:
 * without it both follow the account's default, and each user's webhooks
 * would have fields of their own. The shapes in `./types.ts` are of this one.
 */
export const STRIPE_API_VERSION = "2025-08-27.basil";

/** Stripe gives a webhook some ten seconds; reading one takes up to three requests in a row. */
const STRIPE_TIMEOUT_MS = 5000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** What Senlo asks Stripe for, as the user's key may read it. */
export type StripeGet = <T>(resource: StripeResource, id?: string, params?: Record<string, string>) => Promise<T>;
export type StripeResource = "customers" | "subscriptions" | "products";

/** Stripe's REST API with one user's key. Error messages are shown to that user. */
export function stripeGet(apiKey: string, fetchImpl: FetchLike = fetch): StripeGet {
  return async <T>(resource: StripeResource, id?: string, params: Record<string, string> = {}) => {
    const query = new URLSearchParams(params).toString();
    const path = id ? `${resource}/${encodeURIComponent(id)}` : resource;
    let response: Response;
    try {
      response = await fetchImpl(`https://api.stripe.com/v1/${path}${query ? `?${query}` : ""}`, {
        headers: { Authorization: `Bearer ${apiKey}`, "Stripe-Version": STRIPE_API_VERSION },
        signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS),
      });
      if (response.ok) return (await response.json()) as T;
    } catch {
      throw new IntegrationApiError("Stripe did not answer.");
    }
    if (response.status === 401) throw new IntegrationApiError("Stripe refused the API key. Connect Stripe again with a new one.");
    if (response.status === 403) throw new IntegrationApiError(`The Stripe API key is not allowed to read ${resource}.`);
    if (response.status === 404) throw new UnusableWebhookError(`Stripe has no such record in ${resource}.`);
    throw new IntegrationApiError(`Stripe answered with an error (${response.status}).`);
  };
}
