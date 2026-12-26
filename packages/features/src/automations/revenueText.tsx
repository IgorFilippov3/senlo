// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { billingMoney, REVENUE_WINDOW_DAYS, type RevenueAmount } from "@senlo/core";

export const REVENUE_RULE = `Paid within ${REVENUE_WINDOW_DAYS} days of a click in this automation's emails`;

/** `$29.50` */
export const moneyText = ({ amountMinor, currency }: Pick<RevenueAmount, "amountMinor" | "currency">): string =>
  billingMoney(amountMinor, currency).amount_formatted ?? "";

/** For a big figure: from 1,000 on without cents, `$1,240`. */
export function shortMoneyText({ amountMinor, currency }: Pick<RevenueAmount, "amountMinor" | "currency">): string {
  const { amount, amount_formatted } = billingMoney(amountMinor, currency);
  if (amount === null || amount < 1000) return amount_formatted ?? "";
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
}

/** `+ €120.00`; empty when nothing is left of the other currencies. */
export function otherMoneyText(others: readonly RevenueAmount[]): string {
  const left = others.filter((a) => a.amountMinor !== 0);
  return left.length > 0 ? `+ ${left.map(moneyText).join(" + ")}` : "";
}

/** `$2.57 per entered`; empty when nobody entered. */
export const perEnteredText = ({ amountMinor, currency }: RevenueAmount, entered: number): string =>
  entered > 0 ? `${moneyText({ amountMinor: Math.round(amountMinor / entered), currency })} per entered` : "";

/** A step's or a variant's revenue in a table: the first currency, the rest in small print. */
export function RevenueCell({ amounts, entered }: { amounts: readonly RevenueAmount[]; entered?: number }) {
  const [main, ...others] = amounts;
  if (!main) return <>0</>;
  const notes = [otherMoneyText(others), entered === undefined ? "" : perEnteredText(main, entered)].filter(Boolean);
  return (
    <>
      <span className="whitespace-nowrap">{moneyText(main)}</span>
      {notes.length > 0 && <div className="text-xs text-zinc-500 whitespace-nowrap">{notes.join(" · ")}</div>}
    </>
  );
}
