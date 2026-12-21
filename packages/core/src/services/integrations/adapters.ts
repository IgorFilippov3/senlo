// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { paddleAdapter } from "./paddle";
import { stripeAdapter } from "./stripe";
import type { IntegrationAdapter } from "./types";

/** The services a workspace can connect. */
export const INTEGRATION_ADAPTERS: readonly IntegrationAdapter[] = [stripeAdapter, paddleAdapter];
