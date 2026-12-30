// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The events a connected billing service sends, under the same names and with
 * the same payload whichever service it is: an automation built on Stripe
 * works on Paddle. The automation templates use these names. Pure, shared
 * with the browser.
 */

import type { EventField, EventFieldType, IntegrationProvider } from "./domain";

export const BILLING_EVENT_TYPES = [
  "trial_started",
  "trial_ending",
  "subscription_started",
  "subscription_updated",
  "subscription_canceled",
  "payment_succeeded",
  "payment_failed",
  "refund_issued",
] as const;
export type BillingEventType = (typeof BILLING_EVENT_TYPES)[number];

/** What each service sends. Paddle does not tell that a trial is about to end. */
export const BILLING_EVENTS_OF: Readonly<Record<IntegrationProvider, readonly BillingEventType[]>> = {
  stripe: BILLING_EVENT_TYPES,
  paddle: BILLING_EVENT_TYPES.filter((name) => name !== "trial_ending"),
};

/** The services that send the event by themselves once connected; none for any other event. */
export function billingProvidersOf(eventName: string): IntegrationProvider[] {
  return (Object.keys(BILLING_EVENTS_OF) as IntegrationProvider[]).filter((provider) =>
    (BILLING_EVENTS_OF[provider] as readonly string[]).includes(eventName),
  );
}

/** The services by the names their customers know. */
export const PROVIDER_NAMES: Readonly<Record<IntegrationProvider, string>> = { stripe: "Stripe", paddle: "Paddle" };

/**
 * What is wrong with the service a trigger names (`data.provider`: the
 * automation starts only on that service's event); null when nothing is, or
 * when it names none. A draft may have no event yet.
 */
export function triggerProviderProblem(data: Record<string, unknown>): string | null {
  const { provider, event } = data;
  if (provider === undefined) return null;
  if (typeof provider !== "string" || !Object.hasOwn(BILLING_EVENTS_OF, provider)) {
    return `The app of a trigger must be one of: ${Object.keys(BILLING_EVENTS_OF).join(", ")}.`;
  }
  if (event === undefined || event === "") return null;
  const known = provider as IntegrationProvider;
  return (BILLING_EVENTS_OF[known] as readonly unknown[]).includes(event) ? null : `${PROVIDER_NAMES[known]} does not send "${String(event)}".`;
}

export type BillingInterval = "day" | "week" | "month" | "year";

/**
 * In the payload of every billing event. What the service did not say is
 * null, never left out, so a filter or a merge tag finds the same fields.
 */
export interface BillingPayload {
  /** In the currency's main unit: 29, not 2900 (`billingMoney`). */
  amount: number | null;
  /** The amount as an email shows it: `$29.50`, where `amount` would print 29.5. */
  amount_formatted: string | null;
  /** ISO 4217, uppercase. */
  currency: string | null;
  /** The name a customer knows, not an id. */
  plan: string | null;
  /** Null for a payment that is not for a subscription. */
  interval: BillingInterval | null;
  /** 3 with `month`: every three months. */
  interval_count: number | null;
  provider: IntegrationProvider;
}

/**
 * A customer's billing as a contact attribute. `past_due`: a renewal is
 * unpaid and the service still tries; `canceled`: ended, whatever the
 * reason; `purchased`: paid once (a lifetime deal, a single product) and has
 * no subscription now (IHO-108).
 */
export type BillingStatus = "trialing" | "active" | "past_due" | "paused" | "canceled" | "purchased";

/**
 * What a contact's attributes say about their billing. Prefixed: an app's
 * own `plan` attribute is left alone.
 */
export interface BillingAttributes {
  billing_plan: string | null;
  /** Per month, in the currency's main unit (`monthlyAmount`); 0 once the subscription has ended. */
  billing_mrr: number | null;
  billing_currency: string | null;
  billing_status: BillingStatus;
  /** ISO 8601 in UTC. */
  billing_customer_since: string | null;
}

/**
 * The billing of someone who paid once and has no subscription now
 * (IHO-108): the product of their last purchase, no recurring revenue.
 */
export function purchasedBilling(input: {
  plan: string | null;
  currency: string | null | undefined;
  /** ISO 8601 in UTC: when the customer appeared in the billing service. */
  customerSince: string | null;
}): BillingAttributes {
  return {
    billing_plan: input.plan,
    billing_mrr: 0,
    billing_currency: input.currency ? input.currency.toUpperCase() : null,
    billing_status: "purchased",
    billing_customer_since: input.customerSince,
  };
}

/**
 * Of an ended subscription and a one-time purchase, the one that says what
 * the customer is now: the later (decided 2026-12-29). Canceled after a
 * lifetime purchase: canceled; bought lifetime after canceling: purchased.
 * A live subscription is above both and is not asked here.
 */
export function laterBilling(
  canceled: { attributes: BillingAttributes; at: number } | null,
  purchased: { attributes: BillingAttributes; at: number } | null,
): BillingAttributes | null {
  if (!canceled) return purchased?.attributes ?? null;
  if (!purchased) return canceled.attributes;
  return purchased.at > canceled.at ? purchased.attributes : canceled.attributes;
}

/**
 * What a payment was for. `first`: the first one of a subscription, after a
 * trial too; `change`: what a new plan costs on top; `recovered`: a renewal
 * that was declined before; `renewal`: one that went through by itself.
 */
export type PaymentKind = "first" | "one_time" | "change" | "recovered" | "renewal";

/** What some events carry on top. Dates are ISO 8601 in UTC. */
interface BillingPayloadExtras {
  trial_started: { trial_ends_at: string | null };
  trial_ending: { trial_ends_at: string | null };
  subscription_started: unknown;
  subscription_updated: { previous_plan: string | null; previous_amount: number | null };
  subscription_canceled: { reason: string | null };
  payment_succeeded: { payment_kind: PaymentKind | null };
  payment_failed: { update_url: string | null };
  refund_issued: unknown;
}

export type BillingPayloadOf<T extends BillingEventType> = BillingPayload & BillingPayloadExtras[T];

/** What a service's adapter makes of a webhook: a name with the payload that goes with it. */
export type BillingEvent = { [T in BillingEventType]: { name: T; payload: BillingPayloadOf<T> } }[BillingEventType];

type FieldsOf<T extends BillingEventType> = Record<keyof BillingPayloadOf<T>, { type: EventFieldType; description: string }>;

/** `amount` means another thing in each kind of event, so each says which. */
const common = (amount: string): FieldsOf<"subscription_started"> => ({
  amount: { type: "number", description: `${amount}, such as 29 for $29.00` },
  amount_formatted: { type: "string", description: "The same amount with its currency, for emails: $29.00" },
  currency: { type: "string", description: "Currency code, such as USD" },
  plan: { type: "string", description: "The plan's name" },
  interval: { type: "string", description: "Billing period: day, week, month or year" },
  interval_count: { type: "number", description: "How many of those periods between payments: 3 with month is quarterly" },
  provider: { type: "string", description: "The service it came from: stripe or paddle" },
});

const PRICE = "The subscription's price per billing period";
const TRIAL_ENDS_AT = { type: "date", description: "When the trial ends" } as const;

/** Keyed by payload field, so a field added to the payload does not compile until it is described. */
const INFO: { [T in BillingEventType]: { description: string; fields: FieldsOf<T> } } = {
  trial_started: {
    description: "A customer started a trial of a subscription.",
    fields: { ...common(PRICE), trial_ends_at: TRIAL_ENDS_AT },
  },
  trial_ending: {
    description: "A customer's trial ends in a few days.",
    fields: { ...common(PRICE), trial_ends_at: TRIAL_ENDS_AT },
  },
  subscription_started: {
    description: "A subscription became active: bought right away, or after its trial.",
    fields: common(PRICE),
  },
  subscription_updated: {
    description: "A customer's subscription changed its plan or price.",
    fields: {
      ...common("The new price per billing period"),
      previous_plan: { type: "string", description: "The plan's name before the change" },
      previous_amount: { type: "number", description: "The price before the change" },
    },
  },
  subscription_canceled: {
    description: "A subscription ended.",
    fields: {
      ...common(PRICE),
      reason: { type: "string", description: "Why the customer left, when the service asked, such as too_expensive" },
    },
  },
  payment_succeeded: {
    description: "A customer's payment went through: the first one of a subscription, a renewal or a single purchase.",
    fields: {
      ...common("What was paid"),
      payment_kind: {
        type: "string",
        description:
          "What it was for: first (of a subscription, after a trial too), one_time, change (of the plan), recovered (a renewal that was declined before) or renewal",
      },
    },
  },
  payment_failed: {
    description: "A customer's payment was declined.",
    fields: {
      ...common("What was due"),
      update_url: { type: "string", description: "The page where the customer can pay or change the card" },
    },
  },
  refund_issued: {
    description: "Money was returned to a customer, all of a payment or a part.",
    fields: common("What was returned"),
  },
};

/** The events as a person reads them, where the name itself (`payment_failed`) would be code. */
export const BILLING_EVENT_LABELS: Readonly<Record<BillingEventType, string>> = {
  trial_started: "Trial started",
  trial_ending: "Trial ending",
  subscription_started: "Subscription started",
  subscription_updated: "Subscription updated",
  subscription_canceled: "Subscription canceled",
  payment_succeeded: "Payment succeeded",
  payment_failed: "Payment failed",
  refund_issued: "Refund issued",
};

/** What each event means and carries, in the shape of the event registry. */
export const BILLING_EVENT_INFO = Object.fromEntries(
  BILLING_EVENT_TYPES.map((name) => [
    name,
    {
      description: INFO[name].description,
      fields: Object.entries(INFO[name].fields).map(([field, about]): EventField => ({ name: field, ...about })),
    },
  ]),
) as Record<BillingEventType, { description: string; fields: EventField[] }>;

/**
 * Values to show an email with when a billing event sends it: a preview, a
 * test. Undefined for any other event, whose fields only the user knows. No
 * `update_url`, as Paddle may leave it out: what the email does then is what
 * is worth seeing.
 */
export function billingSample(eventName: string | null | undefined): Record<string, unknown> | undefined {
  if (!(BILLING_EVENT_TYPES as readonly string[]).includes(eventName ?? "")) return undefined;
  return {
    event: {
      ...billingMoney(2900, "USD"),
      plan: "Pro",
      interval: "month",
      interval_count: 1,
      provider: "stripe",
      trial_ends_at: "2027-01-15T09:00:00.000Z",
      previous_plan: "Starter",
      previous_amount: 19,
      update_url: null,
      reason: null,
      payment_kind: "first",
    },
  };
}

/**
 * Currencies whose amounts have other than two decimals in the APIs of Stripe
 * and Paddle. Not ISO 4217: Stripe takes ISK and UGX with two decimals.
 */
const DECIMALS: Readonly<Record<string, number>> = {
  ...Object.fromEntries(
    ["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "VND", "VUV", "XAF", "XOF", "XPF"].map((c) => [c, 0]),
  ),
  ...Object.fromEntries(["BHD", "JOD", "KWD", "OMR", "TND"].map((c) => [c, 3])),
};

/** Decimals of a currency as the services count them. */
export function currencyDecimals(currency: string): number {
  return DECIMALS[currency.toUpperCase()] ?? 2;
}

/**
 * An amount as a billing service sends it, in the smallest unit (a number
 * from Stripe, a string from Paddle), as the payload carries it. No amount
 * without its currency: how to divide it would be a guess.
 */
export function billingMoney(
  minor: number | string | null | undefined,
  currency: string | null | undefined,
): Pick<BillingPayload, "amount" | "amount_formatted" | "currency"> {
  const code = currency?.trim().toUpperCase() || null;
  const value = typeof minor === "string" ? (minor.trim() === "" ? NaN : Number(minor)) : (minor ?? NaN);
  const amount = code && Number.isFinite(value) ? value / 10 ** currencyDecimals(code) : null;
  return { amount, amount_formatted: code && amount !== null ? formatMoney(amount, code) : null, currency: code };
}

/** The opposite of `billingMoney`: a payload's amount in the smallest unit, whole. */
export function minorAmount(amount: number, currency: string): number {
  return Math.round(amount * 10 ** currencyDecimals(currency));
}

/** In English whatever the contact's language: `$29.50`, `€29.50`, `UAH 29.50`. */
function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount);
  } catch {
    // Not a currency code by its form.
    return `${amount} ${currency}`;
  }
}

const PERIODS_PER_YEAR: Record<BillingInterval, number> = { day: 365, week: 52, month: 12, year: 1 };

/** What a price comes to per month: 290 a year is 24.17. */
export function monthlyAmount(amount: number, currency: string, interval: BillingInterval, intervalCount = 1): number {
  const unit = 10 ** currencyDecimals(currency);
  return Math.round(((amount * PERIODS_PER_YEAR[interval]) / (12 * intervalCount)) * unit) / unit;
}
