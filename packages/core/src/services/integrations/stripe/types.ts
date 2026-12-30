// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/** The parts of Stripe's objects that Senlo reads (`STRIPE_API_VERSION`). Times are Unix seconds. */

export interface StripeEvent {
  id: string;
  type: string;
  created: number;
  data: { object: unknown; previous_attributes?: Record<string, unknown> };
}

export interface StripeCustomer {
  id: string;
  /** Present and true instead of the rest for a deleted customer. */
  deleted?: boolean;
  email?: string | null;
  name?: string | null;
  created?: number;
}

export interface StripeItem {
  quantity?: number;
  price: {
    id: string;
    product: string;
    currency: string;
    /** In the currency's smallest unit; null for tiered prices. The decimal one keeps fractions of a cent. */
    unit_amount?: number | null;
    unit_amount_decimal?: string | null;
    recurring?: { interval: "day" | "week" | "month" | "year"; interval_count: number; usage_type?: string } | null;
  };
}

export interface StripeSubscription {
  id: string;
  customer: string;
  status: "incomplete" | "incomplete_expired" | "trialing" | "active" | "past_due" | "canceled" | "unpaid" | "paused";
  currency: string;
  created: number;
  trial_end?: number | null;
  items: { data: StripeItem[] };
  cancellation_details?: { feedback?: string | null; reason?: string | null } | null;
  /** When it ended, or was asked to: what `laterBilling` compares with a one-time purchase. */
  ended_at?: number | null;
  canceled_at?: number | null;
}

export interface StripeInvoice {
  id: string;
  created: number;
  customer?: string | null;
  currency: string;
  amount_paid: number;
  amount_remaining: number;
  billing_reason?: string | null;
  /** Grows with Stripe's own retries only: not when the customer pays by hand after a decline. */
  attempt_count?: number;
  /** What each line is billed for. */
  lines?: { data: Array<{ period?: { start: number; end: number } | null }> } | null;
  hosted_invoice_url?: string | null;
  parent?: { subscription_details?: { subscription?: string | null } | null } | null;
}

/** A visit to Stripe Checkout, or to a payment link. */
export interface StripeCheckoutSession {
  id: string;
  created: number;
  /** `complete` once the customer finished it; `open` and `expired` paid nothing. */
  status?: "open" | "complete" | "expired" | null;
  mode: "payment" | "setup" | "subscription";
  /** `unpaid`: finished, but a bank debit or the like is still on its way. */
  payment_status: "paid" | "unpaid" | "no_payment_required";
  /** Null for a guest: Stripe makes a customer only when a subscription or an invoice needs one. */
  customer?: string | null;
  customer_details?: { email?: string | null; name?: string | null } | null;
  currency?: string | null;
  amount_total?: number | null;
  invoice?: string | null;
  payment_intent?: string | null;
  invoice_creation?: { enabled?: boolean } | null;
}

/** One line of a Checkout session (`checkout/sessions/{id}/line_items`). */
export interface StripeLineItem {
  /** The product's name, unless the line was given its own. */
  description?: string | null;
  amount_total?: number | null;
  price?: { product: string } | null;
}

/** Which payment paid which invoice. */
export interface StripeInvoicePayment {
  invoice: string;
}

export interface StripeCharge {
  payment_intent?: string | null;
  customer?: string | null;
  currency: string;
  amount_refunded: number;
  billing_details?: { email?: string | null; name?: string | null } | null;
  receipt_email?: string | null;
}

export interface StripeList<T> {
  data: T[];
  has_more?: boolean;
}
