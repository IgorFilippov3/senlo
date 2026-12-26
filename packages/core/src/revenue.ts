// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { RevenueAmount } from "./domain";

/**
 * Automation revenue as the reports show it. Pure, shared with the browser.
 */

/** How long after a click in an automation's email a payment counts for it. */
export const REVENUE_WINDOW_DAYS = 7;

/** The period of the revenue on a workspace's dashboard. */
export const DASHBOARD_REVENUE_DAYS = 30;

/** One amount per currency, the currency with the most payments first. */
export function addUpRevenue(amounts: readonly RevenueAmount[]): RevenueAmount[] {
  const totals = new Map<string, RevenueAmount>();
  for (const { currency, amountMinor, payments } of amounts) {
    const total = totals.get(currency) ?? { currency, amountMinor: 0, payments: 0 };
    totals.set(currency, { currency, amountMinor: total.amountMinor + amountMinor, payments: total.payments + payments });
  }
  return [...totals.values()].sort((a, b) => b.payments - a.payments || a.currency.localeCompare(b.currency));
}

/** The same amounts with the currencies in the order of the whole they are a part of, so that columns read alike. */
export function inCurrencyOrder(amounts: readonly RevenueAmount[], order: readonly string[]): RevenueAmount[] {
  const at = (currency: string) => (order.includes(currency) ? order.indexOf(currency) : order.length);
  return [...amounts].sort((a, b) => at(a.currency) - at(b.currency));
}

/**
 * Which of two earned less, for sorting. Amounts in different currencies do
 * not compare, so the first currency decides, and the next one only between
 * equals: what earned in another currency alone stands below what earned in
 * the first, and above what earned nothing. Null (it cannot earn) is last.
 */
export function compareRevenue(
  a: readonly RevenueAmount[] | null,
  b: readonly RevenueAmount[] | null,
  order: readonly string[],
): number {
  if (!a || !b) return Number(!!a) - Number(!!b);
  const of = (amounts: readonly RevenueAmount[], currency: string) => amounts.find((x) => x.currency === currency)?.amountMinor ?? 0;
  for (const currency of order) {
    const difference = of(a, currency) - of(b, currency);
    if (difference !== 0) return difference;
  }
  return 0;
}
