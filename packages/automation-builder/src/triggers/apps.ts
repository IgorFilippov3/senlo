// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The steps of an "External app" trigger: the app, then its event. Apart
 * from React, tested on its own (`apps.test.ts`). An app added to
 * `INTEGRATION_PROVIDERS` is offered here without further work.
 */

import { INTEGRATION_PROVIDERS, type IntegrationProvider } from "@senlo/core";

export type ExternalStep =
  /** `all`: with those not connected, once the user asked for another. */
  | { at: "apps"; all: boolean }
  /** `chosen`: from the list of apps, where "back" then leads. */
  | { at: "events"; app: IntegrationProvider; chosen: boolean };

/** Where choosing "External app" leads: with one app connected there is nothing to ask, so to its events. */
export function firstExternalStep(connected: readonly IntegrationProvider[]): ExternalStep {
  return connected.length === 1 ? { at: "events", app: connected[0], chosen: false } : { at: "apps", all: false };
}

/** The connected apps; every app when none is, or when asked for all. */
export function appsToOffer(connected: readonly IntegrationProvider[], all: boolean): readonly IntegrationProvider[] {
  return all || connected.length === 0 ? INTEGRATION_PROVIDERS : INTEGRATION_PROVIDERS.filter((app) => connected.includes(app));
}
