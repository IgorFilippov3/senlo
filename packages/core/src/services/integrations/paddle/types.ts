// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { BillingInterval, BillingStatus } from "../../../billing-events";

/** The parts of Paddle Billing's objects that Senlo reads (`PADDLE_API_VERSION`). Amounts are strings in the currency's smallest unit, times RFC 3339. */

export interface PaddleEvent {
  event_id: string;
  event_type: string;
  occurred_at: string;
  data: unknown;
}

export interface PaddleMoney {
  amount: string;
  currency_code: string;
}

export interface PaddleCustomer {
  id: string;
  email?: string | null;
  name?: string | null;
  created_at?: string | null;
}

export interface PaddleItem {
  quantity: number;
  trial_dates?: { starts_at: string; ends_at: string } | null;
  price: {
    id: string;
    name?: string | null;
    unit_price: PaddleMoney;
    /** Other prices for some countries. */
    unit_price_overrides?: Array<{ unit_price: PaddleMoney }> | null;
  };
  /** As it was when it was added to the subscription. */
  product?: { name?: string | null } | null;
}

export interface PaddleSubscription {
  id: string;
  /** The same names as Senlo's. */
  status: BillingStatus;
  customer_id: string;
  /** What the customer is charged in; the prices of the items may be in another. */
  currency_code: string;
  created_at: string;
  updated_at: string;
  first_billed_at?: string | null;
  next_billed_at?: string | null;
  current_billing_period?: { starts_at: string; ends_at: string } | null;
  billing_cycle: { interval: BillingInterval; frequency: number };
  items: PaddleItem[];
  /** When it was canceled: what `laterBilling` compares with a one-time purchase. */
  canceled_at?: string | null;
  /** Only with `include=recurring_transaction_details`. */
  recurring_transaction_details?: { totals: { subtotal: string; currency_code?: string } } | null;
}

export interface PaddleTransaction {
  id: string;
  customer_id?: string | null;
  subscription_id?: string | null;
  origin?: string;
  currency_code: string;
  /** RFC 3339. `billed_at`: when it was billed (paid, for a completed one). */
  created_at?: string | null;
  billed_at?: string | null;
  /** `grand_total`: after discount, tax and credit. `balance`: what of it is still due. `line_items`: what was sold. */
  details: {
    totals: { grand_total: string; balance?: string | null };
    line_items?: Array<{ totals?: { total?: string | null } | null; product?: { name?: string | null } | null }> | null;
  };
  /** What a subscription's transaction is billed for. */
  billing_period?: { starts_at: string; ends_at: string } | null;
  /** Every attempt to pay it, by Paddle and by the customer. */
  payments?: Array<{ status: string }> | null;
  /** The account's payment page with this transaction. */
  checkout?: { url?: string | null } | null;
}

export interface PaddleAdjustment {
  transaction_id: string;
  action: string;
  status: string;
  customer_id?: string | null;
  subscription_id?: string | null;
  currency_code: string;
  totals: { total: string };
}
