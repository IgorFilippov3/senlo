// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import type { IntegrationProvider } from "@senlo/core";

const LINK = "font-medium text-zinc-900 underline underline-offset-4";

function External({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={LINK}>
      {children}
    </a>
  );
}

/** What the page says about a service that is connected with an API key. */
export interface IntegrationServiceInfo {
  provider: IntegrationProvider;
  name: string;
  /** What the service calls an account without real money. */
  testBadge: string;
  /** Where the user removes the webhook when Senlo could not. */
  removeWebhook: string;
  /** The first step of connecting: where to create the key. */
  createKey: React.ReactNode;
  /** Named as in the service's list of permissions. */
  permissions: ReadonlyArray<{ name: string; access: "Read" | "Write" }>;
  /** What to know about the key before creating it. */
  keyNote?: string;
  keyPlaceholder: string;
  keyHint: string;
}

export const INTEGRATION_SERVICES: readonly IntegrationServiceInfo[] = [
  {
    provider: "stripe",
    name: "Stripe",
    testBadge: "Test mode",
    removeWebhook: "Delete it there: Developers, then Webhooks.",
    createKey: (
      <>
        Open <External href="https://dashboard.stripe.com/apikeys">API keys in Stripe</External> and create a restricted key, or a key with
        custom permissions.
      </>
    ),
    permissions: [
      { name: "Customers", access: "Read" },
      { name: "Products", access: "Read" },
      { name: "Invoices", access: "Read" },
      { name: "Subscriptions", access: "Read" },
      // IHO-108: what a single purchase sold, and who bought once.
      { name: "Checkout Sessions", access: "Read" },
      { name: "Webhook Endpoints", access: "Write" },
    ],
    keyPlaceholder: "rk_live_...",
    keyHint: "Stored encrypted. A key of a Stripe sandbox works too, to try it without real payments.",
  },
  {
    provider: "paddle",
    name: "Paddle",
    testBadge: "Sandbox",
    removeWebhook: "Deactivate it there, in the list of notification destinations.",
    createKey: (
      <>
        Open <External href="https://vendors.paddle.com/authentication-v2">API keys in Paddle</External>, or{" "}
        <External href="https://sandbox-vendors.paddle.com/authentication-v2">in its sandbox</External>, and create a new API key.
      </>
    ),
    permissions: [
      { name: "Customers", access: "Read" },
      { name: "Subscriptions", access: "Read" },
      // IHO-108: who bought once, for the import.
      { name: "Transactions", access: "Read" },
      { name: "Notification settings", access: "Write" },
    ],
    keyNote:
      "Paddle's keys expire: after 90 days unless you choose a later date, a year at most. Without a working key no events come, so replace it here before that day.",
    keyPlaceholder: "pdl_live_apikey_...",
    keyHint: "Stored encrypted. A sandbox key works too, to try it without real payments.",
  },
];
