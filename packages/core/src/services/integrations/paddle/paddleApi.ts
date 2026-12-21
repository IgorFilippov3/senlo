// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { IntegrationApiError, UnusableWebhookError, type IntegrationFetch } from "../types";

/** Of every request, and of the webhooks once Senlo creates the destination. The shapes in `./types.ts` are of this one. */
export const PADDLE_API_VERSION = 1;

/** Paddle waits five seconds for the answer to a webhook; reading one takes up to two rounds of requests. */
const PADDLE_TIMEOUT_MS = 2000;

/** Sandbox and live are separate accounts, each with its own address; the key says which it is of. */
export const isSandboxKey = (apiKey: string): boolean => apiKey.startsWith("pdl_sdbx_");

export type PaddleResource = "customers" | "subscriptions";

/** Reads a record, or a list with `params`, as the user's key may read it. */
export type PaddleGet = <T>(resource: PaddleResource, id?: string, params?: Record<string, string>) => Promise<T>;

/** Error messages are shown to the user who connected Paddle. */
export function paddleGet(apiKey: string, fetchImpl: IntegrationFetch = fetch): PaddleGet {
  const host = isSandboxKey(apiKey) ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  return async <T>(resource: PaddleResource, id?: string, params: Record<string, string> = {}) => {
    const query = new URLSearchParams(params).toString();
    let response: Response;
    let body: unknown;
    try {
      response = await fetchImpl(`${host}/${resource}${id ? `/${encodeURIComponent(id)}` : ""}${query ? `?${query}` : ""}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}`, "Paddle-Version": String(PADDLE_API_VERSION) },
        signal: AbortSignal.timeout(PADDLE_TIMEOUT_MS),
      });
      body = response.ok ? await response.json() : null;
    } catch {
      throw new IntegrationApiError("Paddle did not answer.");
    }
    if (response.ok) return (body as { data: T }).data;
    if (response.status === 401) {
      throw new IntegrationApiError("Paddle refused the API key. It may have expired. Connect Paddle again with a new one.");
    }
    if (response.status === 403) {
      throw new IntegrationApiError(`Paddle does not let this API key read ${resource}. It may have expired, or lack the permission.`);
    }
    if (response.status === 404) throw new UnusableWebhookError(`Paddle has no such record in ${resource}.`);
    throw new IntegrationApiError(`Paddle answered with an error (${response.status}).`);
  };
}
