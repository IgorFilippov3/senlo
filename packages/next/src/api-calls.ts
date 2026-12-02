// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * One API v1 request whose caller was known (a valid key or token): what
 * was called, by whom and how it ended. Requests that failed to sign in
 * are not recorded: they have no project.
 */
export interface ApiCall {
  at: Date;
  projectId: number;
  /** The key, for a key's request; null for an OAuth user. */
  apiKeyId: number | null;
  /** The OAuth user; null for a key. */
  userId: string | null;
  /** `Senlo-Client` (`mcp/0.2.1`). */
  client: string | null;
  /** The OAuth client of the AI app (a CIMD URL or a DCR id). */
  appClientId: string | null;
  /** The route's operation name (`createTemplate`). */
  operation: string;
  status: number;
  /** The v1 error code (`VALIDATION_ERROR`) when the status is 400 or above. */
  errorCode: string | null;
  durationMs: number;
  dryRun: boolean;
}

/**
 * Where a host keeps API v1 calls, for product metrics (how agents use the
 * API, how often they fail and fix it). Called after the answer is ready and
 * never awaited by the request: a failure is logged and the request goes on.
 * Self-hosted passes none.
 */
export interface ApiCallLog {
  record(call: ApiCall): void | Promise<void>;
}
