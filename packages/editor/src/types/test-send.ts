// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/** What the host answers a test send: `sandbox` when it went through the host's sandbox (no provider yet). */
export interface TestSendResult {
  success: boolean;
  error?: string;
  sandbox?: { remaining: number };
}
