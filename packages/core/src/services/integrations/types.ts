// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { BillingAttributes, BillingEvent, BillingEventType } from "../../billing-events";
import type { IntegrationProvider, IntegrationSubscription, PublicIntegration } from "../../domain";
import type { PaymentSource } from "../revenueService";

/** `fetch` as the adapters use it; tests pass their own. */
export type IntegrationFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What a webhook of a billing service means for Senlo, the same whichever service sent it. */
export interface BillingUpdate {
  /** The service's customer. The contact is found by this email only. */
  customer: { email: string | null; name?: string | null };
  /** Null when only the contact's attributes change. */
  event: BillingEvent | null;
  /**
   * The customer's billing as it is now, not as it was when the webhook was
   * made: services deliver webhooks out of order. What is left out stays as it is.
   */
  attributes?: Partial<BillingAttributes>;
  /** To remember for the webhooks that come after this one. */
  subscription?: IntegrationSubscription;
  /**
   * Identifies the event in place of the webhook's id, when several webhooks
   * may tell of the same change.
   */
  eventKey?: string;
  /**
   * With a payment of kind `renewal`, when the service does not say whether
   * it was declined before: when it was billed. A `payment_failed` of the
   * contact since then makes it `recovered`.
   */
  renewalBilledAt?: Date;
  /** With a payment, its ids at the service; with a refund, those of the payment it is for. And when it happened. */
  payment?: Pick<PaymentSource, "paymentIds" | "at">;
}

/** The integration's subscriptions as last remembered (`BillingUpdate.subscription`), by the service's id. */
export type KnownSubscription = (externalId: string) => Promise<IntegrationSubscription | null>;

/** A customer of the service with their billing as it is now, for the import. */
export interface ImportedCustomer {
  customer: BillingUpdate["customer"];
  attributes: BillingAttributes;
  /** Those they have now, for a service that needs them remembered (`BillingUpdate.subscription`). */
  subscriptions?: IntegrationSubscription[];
}

/**
 * One service: how it is connected, how its webhooks are authenticated and
 * what they mean. `config` is the integration's own, with its secrets in the clear.
 */
export interface IntegrationAdapter {
  readonly provider: IntegrationProvider;
  /** The billing events this service can send. */
  readonly events: readonly BillingEventType[];
  /**
   * Checks what the user entered and has the service call `webhookUrl`.
   * Resolves to the `config` to store. What the user can fix is a
   * `FormValidationError`; nothing is left at the service after an error.
   */
  connect(input: unknown, webhookUrl: string): Promise<Record<string, unknown>>;
  /** Undoes `connect` at the service; throws when that failed. */
  disconnect(config: Record<string, unknown>): Promise<void>;
  /** What the user may see of the `config`. */
  describe(config: Record<string, unknown>): Pick<PublicIntegration, "keyHint" | "testMode">;
  /** The service's customers, for a one-off import; a service without it has nothing to import. Errors as in `read`. */
  customers?(config: Record<string, unknown>): AsyncIterable<ImportedCustomer>;
  /** Whether the body is signed with the integration's secret; false when there is no secret yet. Header names are lowercase. */
  verify(
    request: { rawBody: string; headers: Record<string, string> },
    config: Record<string, unknown>,
  ): boolean | Promise<boolean>;
  /** The service's id and type of a verified webhook; null when the body is not one. */
  identify(body: unknown): { id: string; type: string } | null;
  /**
   * Reads a verified webhook; null when Senlo has no use for it. It may ask
   * the service's API, as not every webhook carries the customer's email. A
   * webhook that can never be read throws `UnusableWebhookError`; any other
   * error counts as temporary, and the service is made to send it again.
   */
  read(body: unknown, config: Record<string, unknown>, known: KnownSubscription): Promise<BillingUpdate | null>;
}

/**
 * The service's API refused or did not answer. The webhook is sent again: by
 * then the service may be back, or the user may have fixed the key. The
 * message is shown to them, so no customer data in it.
 */
export class IntegrationApiError extends Error {
  readonly name = "IntegrationApiError";
  constructor(
    message: string,
    /** The key works but may not read this (a permission it was connected without). */
    readonly notAllowed = false,
  ) {
    super(message);
  }
}

/** Sending the webhook again would not help. The message is shown to the user: no customer data in it. */
export class UnusableWebhookError extends Error {
  readonly name = "UnusableWebhookError";
}

export type IntegrationWebhookResult =
  /** `failed`: it cannot be used, and would not be if sent again. All of these answer the service with success. */
  | { status: "processed" | "ignored" | "duplicate" | "failed" }
  | { status: "rejected"; reason: "not_found" | "secret_not_configured" | "invalid_signature" | "invalid_payload" };
