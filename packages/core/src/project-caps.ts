// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { LimitReachedError } from "./errors";

/**
 * The most records of each kind a project may hold for API v1 to create
 * another (decision 2026-12-02). A guard against an agent creating in a
 * loop, not a plan limit: the same on every plan and on self-hosted, and
 * only the API checks it, so the UI and imports are never refused. Far above
 * what one product needs.
 */
export const PROJECT_CAPS = {
  templates: 500,
  triggers: 300,
  automations: 100,
  events: 500,
} as const;

export type ProjectCapKind = keyof typeof PROJECT_CAPS;

/** Throws `LimitReachedError` when the project already holds the cap of `kind`. */
export async function requireBelowCap(kind: ProjectCapKind, count: () => Promise<number>): Promise<void> {
  const limit = PROJECT_CAPS[kind];
  if ((await count()) >= limit) throw new LimitReachedError(kind, limit);
}
