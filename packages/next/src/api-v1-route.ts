// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { NextResponse, type NextRequest } from "next/server";
import {
  NotFoundError,
  RateLimitedError,
  UnauthorizedError,
  ValidationError,
  bearerToken,
  clientLabel,
  logError,
  requirePermission,
  type ApiPermission,
  type ApiPrincipal,
  type RateLimitRule,
} from "@senlo/core";
import { REQUEST_ID_HEADER, newRequestId, v1ErrorResponse, v1Json } from "./api-v1";
import type { SenloHost } from "./host";
import type { RateLimitBucket } from "./rate-limit";

/** What Next passes as the second argument to a handler of a dynamic route. */
export interface V1RouteContext<P> {
  params: Promise<P>;
}

export interface V1RouteOptions {
  permission: ApiPermission;
  /**
   * Honours `Idempotency-Key`: a retry with the same key and body within a
   * day gets the first answer (with `Idempotent-Replayed: true`) and runs
   * nothing. For routes that create something.
   */
  idempotent?: boolean;
  /**
   * Extra limits per project for a costly route, checked after the
   * permission (test sends and test runs: each is a real email).
   */
  projectLimits?: RateLimitBucket[];
}

export interface V1RunContext<P> {
  principal: ApiPrincipal;
  req: NextRequest;
  requestId: string;
  params: P;
  /** The parsed JSON body; undefined for GET or an empty body. */
  body: unknown;
}

export type V1Run<P> = (ctx: V1RunContext<P>) => Promise<{ data: unknown; status?: number }>;

const METHODS_WITH_BODY = new Set(["POST", "PUT", "PATCH"]);

/** The JSON body, or `ValidationError` when it is not JSON. */
async function readBody(req: NextRequest): Promise<unknown> {
  if (!METHODS_WITH_BODY.has(req.method)) return undefined;
  const text = await req.text();
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new ValidationError(
      "The request body is not valid JSON.",
      undefined,
      "Send a JSON object with Content-Type: application/json.",
    );
  }
}

/** An `[id]` path segment as a number; anything else is the record not being there. */
export function pathId(raw: string, resource: string): number {
  const id = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(id) || id <= 0) throw new NotFoundError(resource);
  return id;
}

/** `?dryRun=true`: check the request, store nothing. */
export function isDryRun(req: NextRequest): boolean {
  return new URL(req.url).searchParams.get("dryRun") === "true";
}

/**
 * The rate-limit caller of a principal: its key, or its user. A user is
 * counted across every project they connected, so connecting more of them
 * does not multiply the limit.
 */
export function principalCaller(principal: ApiPrincipal): string {
  return "apiKeyId" in principal.actor ? `key:${principal.actor.apiKeyId}` : `user:${principal.actor.userId}`;
}

/** How a limit reads to an agent: "300 a minute", "100 an hour". */
function perWindow(rule: RateLimitRule | undefined): string {
  if (!rule) return "";
  const window =
    rule.windowSeconds === 60 ? "a minute" : rule.windowSeconds === 3600 ? "an hour" : `per ${rule.windowSeconds} seconds`;
  return ` (${rule.limit} ${window})`;
}

/** What an agent is told when a limit is hit, by bucket; the hint adds how long to wait. */
function limitMessage(bucket: RateLimitBucket, rule: RateLimitRule | undefined): string | undefined {
  switch (bucket) {
    case "apiV1":
      return `Too many API requests from this key or user${perWindow(rule)}.`;
    case "apiV1Project":
      return `Too many API requests in this workspace, all keys and users together${perWindow(rule)}.`;
    case "apiV1Test":
    case "apiV1TestHourly":
      return `Too many test sends and test runs in this workspace${perWindow(rule)}. Each one is a real email.`;
    default:
      return undefined;
  }
}

/** A 429 from the rate limiter, in the v1 error shape. */
function limitedResponse(
  limited: Response,
  requestId: string,
  bucket?: RateLimitBucket,
  rule?: RateLimitRule,
): NextResponse {
  const retryAfter = Number(limited.headers.get("Retry-After") ?? 60);
  return v1ErrorResponse(new RateLimitedError(retryAfter, bucket ? limitMessage(bucket, rule) : undefined), requestId);
}

/**
 * Builds API v1 route handlers for a host. Each request: a request id, the
 * principal from the bearer token, a limit per principal and one per project
 * (failed authentication is limited per IP instead), the permission, the
 * route's own project limits, the JSON body,
 * `Idempotency-Key` when the route takes it, then `run`. Answers `{ data }`
 * or the v1 error shape, always with `X-Request-Id`.
 */
export function createV1Route(host: SenloHost) {
  const services = () => host.getServices();

  return <P = Record<string, never>>(operation: string, options: V1RouteOptions, run: V1Run<P>) => {
    /** The request itself; `seen.principal` is set once the caller is known, for the call log. */
    const handle = async (req: NextRequest, context: V1RouteContext<P> | undefined, seen: { principal: ApiPrincipal | null }): Promise<Response> => {
      const requestId = newRequestId();
      let principal: ApiPrincipal | null = null;
      let idempotencyId: number | null = null;
      try {
        const token = bearerToken(req.headers.get("Authorization"));
        // A verifier may refuse a token with its own 401 (an expired OAuth
        // token); that counts as a failed sign-in, limited per IP like a bad key.
        let refused: UnauthorizedError | null = null;
        if (token) {
          try {
            principal = await services().auth.resolvePrincipal(token, {
              client: clientLabel(req.headers.get("Senlo-Client")),
              header: (name) => req.headers.get(name),
            });
          } catch (error) {
            if (!(error instanceof UnauthorizedError)) throw error;
            refused = error;
          }
        }
        if (!principal) {
          const limited = await host.rateLimit.limitRequest(req, "apiAuthFailure");
          if (limited) return limitedResponse(limited, requestId);
          throw refused ?? new UnauthorizedError(token ? "Invalid API key." : "Missing or malformed Authorization header.");
        }
        seen.principal = principal;

        const project = `project:${principal.projectId}`;
        for (const [bucket, caller] of [
          ["apiV1", principalCaller(principal)],
          ["apiV1Project", project],
        ] as const) {
          const limited = await host.rateLimit.limitRequest(req, bucket, caller);
          if (limited) return limitedResponse(limited, requestId, bucket, host.rateLimit.limits?.[bucket]);
        }

        requirePermission(principal, options.permission);

        for (const bucket of options.projectLimits ?? []) {
          const limited = await host.rateLimit.limitRequest(req, bucket, project);
          if (limited) return limitedResponse(limited, requestId, bucket, host.rateLimit.limits?.[bucket]);
        }

        const params = context ? await context.params : ({} as P);
        const body = await readBody(req);

        // A dry run stores nothing, so it claims no key: the real request that
        // follows with the same key and body must run, not replay the check.
        const key = options.idempotent && !isDryRun(req) ? req.headers.get("Idempotency-Key") : null;
        if (key !== null) {
          const start = await services().idempotency.begin(
            principal.projectId,
            key,
            `${req.method} ${new URL(req.url).pathname}`,
            body,
          );
          if (!start.run) {
            host.logger.info(`API v1 ${operation} replayed`, { requestId, projectId: principal.projectId });
            return NextResponse.json(start.body, {
              status: start.status,
              headers: { [REQUEST_ID_HEADER]: requestId, "Idempotent-Replayed": "true" },
            });
          }
          idempotencyId = start.id;
        }

        const { data, status = 200 } = await run({ principal, req, requestId, params, body });
        if (idempotencyId !== null) {
          await services().idempotency.complete(idempotencyId, status, { data });
        }
        host.logger.info(`API v1 ${operation}`, {
          requestId,
          projectId: principal.projectId,
          client: principal.client,
        });
        return v1Json(data, requestId, status);
      } catch (error) {
        if (idempotencyId !== null) {
          // A failed request frees its key, so the corrected retry runs.
          await services()
            .idempotency.release(idempotencyId)
            .catch((releaseError: unknown) =>
              logError(host.logger, "Idempotency key not released", releaseError, { requestId }),
            );
        }
        logError(host.logger, `API v1 ${operation} failed`, error, {
          requestId,
          projectId: principal?.projectId,
        });
        return v1ErrorResponse(error, requestId);
      }
    };

    return async (req: NextRequest, context?: V1RouteContext<P>): Promise<Response> => {
      const startedAt = Date.now();
      const seen: { principal: ApiPrincipal | null } = { principal: null };
      const response = await handle(req, context, seen);
      if (host.apiCalls && seen.principal) recordCall(host, seen.principal, operation, req, response, startedAt);
      return response;
    };
  };
}

/**
 * Hands the finished call to the host's log without holding the answer:
 * the error code is read from a copy of the body, and a log that fails or
 * throws only costs a warning.
 */
function recordCall(
  host: SenloHost,
  principal: ApiPrincipal,
  operation: string,
  req: NextRequest,
  response: Response,
  startedAt: number,
): void {
  const log = host.apiCalls!;
  const copy = response.status >= 400 ? response.clone() : null;
  void (async () => {
    let errorCode: string | null = null;
    if (copy) {
      const body = (await copy.json().catch(() => null)) as { error?: { code?: unknown } } | null;
      errorCode = typeof body?.error?.code === "string" ? body.error.code : null;
    }
    await log.record({
      at: new Date(startedAt),
      projectId: principal.projectId,
      apiKeyId: "apiKeyId" in principal.actor ? principal.actor.apiKeyId : null,
      userId: "userId" in principal.actor ? principal.actor.userId : null,
      client: principal.client,
      appClientId: principal.application?.clientId ?? null,
      operation,
      status: response.status,
      errorCode,
      durationMs: Date.now() - startedAt,
      dryRun: isDryRun(req),
    });
  })().catch((error: unknown) => logError(host.logger, "API call not logged", error, { operation }));
}
