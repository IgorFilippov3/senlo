// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { billingProvidersOf, type IntegrationProvider, type PublicIntegration } from "@senlo/core";
import { INTEGRATION_SERVICES, type IntegrationServiceInfo } from "./services";

/** Its events come: it has a key Senlo can read. One whose last webhook failed counts, its page says what is wrong. */
export const isConnected = ({ status, configUnreadable }: Pick<PublicIntegration, "status" | "configUnreadable">) =>
  status !== "pending" && !configUnreadable;

/** Where an event comes from without code in the user's app. */
export interface EventServices {
  /** The connected service that sends it; null while none is. */
  connected: IntegrationServiceInfo | null;
  /** The services to connect for it. */
  available: IntegrationServiceInfo[];
}

const servicesOf = (providers: readonly IntegrationProvider[]) => INTEGRATION_SERVICES.filter((s) => providers.includes(s.provider));

/** The connected services; undefined while it is not known. */
export function connectedProviders(integrations: readonly PublicIntegration[] | undefined): IntegrationProvider[] | undefined {
  return integrations?.filter(isConnected).map((i) => i.provider);
}

/**
 * Null for an event no service sends, and while it is not known which are
 * connected. With `provider`, only that service counts: a trigger of Paddle
 * is not started by Stripe.
 */
export function eventServices(
  eventName: string,
  integrations: readonly PublicIntegration[] | undefined,
  provider?: IntegrationProvider,
): EventServices | null {
  const available = servicesOf(billingProvidersOf(eventName).filter((p) => !provider || p === provider));
  if (available.length === 0 || !integrations) return null;
  const connected = available.find((s) => integrations.some((i) => i.provider === s.provider && isConnected(i)));
  return { connected: connected ?? null, available };
}

/** "Stripe", "Stripe or Paddle". */
export const serviceNames = (services: readonly Pick<IntegrationServiceInfo, "name">[]) => services.map((s) => s.name).join(" or ");
