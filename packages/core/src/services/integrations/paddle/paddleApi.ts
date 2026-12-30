// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { IntegrationApiError, UnusableWebhookError, type IntegrationFetch } from "../types";

/** Of every request and of the webhooks. The shapes in `./types.ts` are of this one. */
export const PADDLE_API_VERSION = 1;

/** Paddle waits five seconds for the answer to a webhook; reading one takes up to two rounds of requests. */
const PADDLE_TIMEOUT_MS = 2000;

/** For what a person or the worker waits for, not Paddle. */
export const PADDLE_LONG_TIMEOUT_MS = 15_000;

/**
 * Between the requests of imports. Paddle counts requests by IP address, 240
 * a minute, and then refuses all of them for a minute: those of every
 * workspace on this server, webhooks being read included.
 */
export const PADDLE_PACE_MS = 500;

/** Sandbox and live are separate accounts, each with its own address; the key says which it is of. */
export const isSandboxKey = (apiKey: string): boolean => apiKey.startsWith("pdl_sdbx_");

export interface PaddleResponse {
  status: number;
  ok: boolean;
  /** Null when there is none, as after a DELETE. */
  body: unknown;
}

/** One request to Paddle's API; null when Paddle did not answer. */
export type PaddleRequest = (
  method: "GET" | "POST" | "DELETE",
  path: string,
  options?: { params?: Record<string, string>; json?: unknown },
) => Promise<PaddleResponse | null>;

export function paddleRequest(apiKey: string, fetchImpl: IntegrationFetch = fetch, timeoutMs = PADDLE_TIMEOUT_MS): PaddleRequest {
  const host = isSandboxKey(apiKey) ? "https://sandbox-api.paddle.com" : "https://api.paddle.com";
  return async (method, path, { params = {}, json } = {}) => {
    const query = new URLSearchParams(params).toString();
    try {
      const response = await fetchImpl(`${host}/${path}${query ? `?${query}` : ""}`, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Paddle-Version": String(PADDLE_API_VERSION),
          ...(json === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(json === undefined ? {} : { body: JSON.stringify(json) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      return { status: response.status, ok: response.ok, body: text ? JSON.parse(text) : null };
    } catch {
      return null;
    }
  };
}

/** Lets one request start every `everyMs`, whoever asks. */
export function createPacer(
  everyMs = PADDLE_PACE_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => number = () => Date.now(),
): (request: PaddleRequest) => PaddleRequest {
  let free = 0;
  return (request) =>
    async (...args) => {
      const start = Math.max(now(), free);
      free = start + everyMs;
      if (start > now()) await sleep(start - now());
      return request(...args);
    };
}

export type PaddleResource = "customers" | "subscriptions" | "transactions";

/** Reads a record by its id, or a list with `params`, as the user's key may read it. */
export type PaddleGet = <T>(resource: PaddleResource, id?: string, params?: Record<string, string>) => Promise<T>;

interface Page {
  data: unknown;
  meta?: { pagination?: { next?: string | null; has_more?: boolean } };
}

/** Error messages are shown to the user who connected Paddle. */
async function read(request: PaddleRequest, resource: PaddleResource, id?: string, params?: Record<string, string>): Promise<Page> {
  const response = await request("GET", id ? `${resource}/${encodeURIComponent(id)}` : resource, { params });
  if (!response) throw new IntegrationApiError("Paddle did not answer.");
  const { status, ok, body } = response;
  if (ok) return body as Page;
  if (status === 401 || status === 403) {
    const forbidden = errorCode(response) === "forbidden";
    throw new IntegrationApiError(
      forbidden
        ? `The Paddle API key is not allowed to read ${resource}.`
        : "Paddle refused the API key. It may have expired. Connect Paddle again with a new one.",
      forbidden,
    );
  }
  if (status === 404) throw new UnusableWebhookError(`Paddle has no such record in ${resource}.`);
  if (status === 429) throw new IntegrationApiError("Paddle limits how often Senlo may ask. Try again in a few minutes.");
  throw new IntegrationApiError(`Paddle answered with an error (${status}).`);
}

export function paddleGet(request: PaddleRequest): PaddleGet {
  return async <T>(resource: PaddleResource, id?: string, params?: Record<string, string>) =>
    (await read(request, resource, id, params)).data as T;
}

/** Every record of a list, page by page. */
export async function* paddleList<T>(request: PaddleRequest, resource: PaddleResource, params: Record<string, string>): AsyncGenerator<T> {
  let after: string | null = null;
  do {
    const page: Page = await read(request, resource, undefined, { ...params, per_page: "200", ...(after ? { after } : {}) });
    yield* page.data as T[];
    // Paddle gives the address of the next page also after the last one.
    const { has_more, next } = page.meta?.pagination ?? {};
    after = has_more && next ? new URL(next).searchParams.get("after") : null;
  } while (after);
}

/** `forbidden`: the key works but lacks a permission. A key that does not work has other codes, with the same status. */
export const errorCode = ({ body }: PaddleResponse): string | undefined => (body as { error?: { code?: string } } | null)?.error?.code;
