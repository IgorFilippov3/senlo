// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { createContext, useContext } from "react";

/**
 * How the host sends email. `customProviders: false` where the host sends
 * all of it itself (Senlo Cloud, through Senlo sending): no provider pickers,
 * no SMS steps (no SMS provider can be added), and "add a domain"
 * (`paths.domains`) wherever self-hosted says "add a provider". Matches the
 * server's `customProviders` (`createServices`).
 */
export interface SenloSendingMode {
  customProviders: boolean;
  /** The host sends all email and has a verified domain of the user's, but still reviews the organization: there is nothing to set up, only to wait. */
  inReview?: boolean;
}

const SendingModeContext = createContext<SenloSendingMode>({ customProviders: true });

export const SenloSendingModeProvider = SendingModeContext.Provider;

/** Defaults to self-hosted's (`customProviders: true`) outside a provider. */
export function useSenloSendingMode(): SenloSendingMode {
  return useContext(SendingModeContext);
}

/** Step types that cannot run without custom providers: SMS needs an SMS provider of the user's. */
export function hiddenStepTypesFor(mode: SenloSendingMode): string[] {
  return mode.customProviders ? [] : ["send_sms"];
}
