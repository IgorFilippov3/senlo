// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Small things this browser remembers about a workspace's plan: whether its
 * card is folded, and the product's name and links, so adding the rest later
 * does not ask for them again. Only a convenience: storage may be blocked.
 */

import type { LifecyclePlanValues } from "@senlo/core";

export type RememberedBrand = Pick<LifecyclePlanValues, "productName" | "appUrl" | "billingUrl">;

const key = (what: "brand" | "folded", projectId: number) => `senlo_plan_${what}_${projectId}`;

function read<T>(name: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(name) ?? "null") as T | null;
  } catch {
    return null;
  }
}

function write(name: string, value: unknown) {
  try {
    localStorage.setItem(name, JSON.stringify(value));
  } catch {
    // Storage blocked (private mode, disabled site data): nothing to remember.
  }
}

export const readBrand = (projectId: number) => read<Partial<RememberedBrand>>(key("brand", projectId)) ?? {};
export const rememberBrand = (projectId: number, brand: RememberedBrand) => write(key("brand", projectId), brand);

/** Null: the user never folded or unfolded it. */
export const readFolded = (projectId: number) => read<boolean>(key("folded", projectId));
export const rememberFolded = (projectId: number, folded: boolean) => write(key("folded", projectId), folded);
