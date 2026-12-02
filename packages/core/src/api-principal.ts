// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { PermissionRequiredError } from "./errors";

/**
 * What an API key or token may do. Independent: a key may hold one or both.
 * - `send`: live sending and events (`/api/triggered`, `/api/events`,
 *   `/api/automations/cancel`).
 * - `manage`: API v1 (templates, triggers, automations) and test sends to the
 *   organization's own addresses. Never live sends.
 */
export const API_PERMISSIONS = ["send", "manage"] as const;
export type ApiPermission = (typeof API_PERMISSIONS)[number];

/** What a new key gets when its creator picks nothing, and what every key issued before permissions has. */
export const DEFAULT_API_KEY_PERMISSIONS: readonly ApiPermission[] = ["send"];

export function isApiPermission(value: unknown): value is ApiPermission {
  return typeof value === "string" && (API_PERMISSIONS as readonly string[]).includes(value);
}

/** Who is behind a request: an API key, or (later) a user's OAuth token. */
export type ApiActor = { apiKeyId: number } | { userId: string };

/**
 * The caller of an API route, however it authenticated. Routes read the
 * project and the permissions from here and never from the key itself, so an
 * OAuth token can become a principal later without any route changing.
 */
export interface ApiPrincipal {
  projectId: number;
  permissions: readonly ApiPermission[];
  source: "api_key" | "oauth";
  actor: ApiActor;
  /**
   * The client's own label from the `Senlo-Client` header (`mcp/1.0.0`), for
   * versions and the audit log. Anyone can send any value: it never grants
   * or refuses anything.
   */
  client: string | null;
  /**
   * The AI app an OAuth user connected (Cursor, ChatGPT), set by the host's
   * token verifier: `clientId` is the token's OAuth client, `name` what the
   * app calls itself when the host knows it. Unlike `client`, it comes from
   * the checked token. Absent for API keys.
   */
  application?: ApiApplication | null;
}

/** An OAuth client as the audit log names it. */
export interface ApiApplication {
  clientId: string;
  name: string | null;
}

/** What a token verifier may read from the request besides the token. */
export interface BearerRequest {
  /** The `Senlo-Client` label (`clientLabel`), for the principal. */
  client: string | null;
  /** A request header, by case-insensitive name; null when absent. */
  header(name: string): string | null;
}

/**
 * A host's extra way to turn a bearer token into a principal, next to API
 * keys (the managed host checks OAuth access tokens with one). Contract:
 * - a principal: the token is accepted;
 * - null: not this verifier's kind of token, the next one is asked;
 * - throws an `AppError` (`UnauthorizedError`, `ForbiddenError`): the token
 *   is of its kind but refused, and the caller gets that message and hint.
 */
export type BearerTokenVerifier = (token: string, request: BearerRequest) => Promise<ApiPrincipal | null>;

/** Longest `Senlo-Client` value kept; longer ones are cut. */
export const MAX_CLIENT_LABEL_LENGTH = 100;

/**
 * The `Senlo-Client` header as a label: trimmed, printable ASCII only, at
 * most `MAX_CLIENT_LABEL_LENGTH` characters. Null when absent or empty.
 */
export function clientLabel(header: string | null | undefined): string | null {
  if (!header) return null;
  const label = header.replace(/[^\x20-\x7e]/g, "").trim().slice(0, MAX_CLIENT_LABEL_LENGTH);
  return label || null;
}

/** The principal of an API key: its project and its own permissions. */
export function principalFromApiKey(
  apiKey: { id: number; projectId: number; permissions: readonly ApiPermission[] },
  client: string | null,
): ApiPrincipal {
  return {
    projectId: apiKey.projectId,
    permissions: apiKey.permissions,
    source: "api_key",
    actor: { apiKeyId: apiKey.id },
    client,
  };
}

export function hasPermission(principal: ApiPrincipal, permission: ApiPermission): boolean {
  return principal.permissions.includes(permission);
}

/** Throws `PermissionRequiredError` (403) when the principal lacks `permission`. */
export function requirePermission(principal: ApiPrincipal, permission: ApiPermission): void {
  if (!hasPermission(principal, permission)) throw new PermissionRequiredError(permission);
}
