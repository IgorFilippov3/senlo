// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The product's name and links as this browser last sent them, so adding
 * more automations later does not ask again. Only a convenience: storage may
 * be blocked.
 */

import type { LifecyclePlanValues } from "@senlo/core";

export type RememberedBrand = Pick<LifecyclePlanValues, "productName" | "appUrl" | "billingUrl" | "activityEvent">;

const key = (projectId: number) => `senlo_plan_brand_${projectId}`;

export function readBrand(projectId: number): Partial<RememberedBrand> {
  try {
    return (JSON.parse(localStorage.getItem(key(projectId)) ?? "null") as Partial<RememberedBrand> | null) ?? {};
  } catch {
    return {};
  }
}

export function rememberBrand(projectId: number, brand: Partial<RememberedBrand>) {
  try {
    localStorage.setItem(key(projectId), JSON.stringify({ ...readBrand(projectId), ...brand }));
  } catch {
    // Storage blocked (private mode, disabled site data): nothing to remember.
  }
}
