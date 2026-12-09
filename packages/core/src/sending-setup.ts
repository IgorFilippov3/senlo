// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Whether a workspace can send email, and if not, what the user has to do:
 * - `ready`: an email provider is selected;
 * - `no-providers`: the account has no email provider yet (add one on the
 *   Providers page first);
 * - `not-selected`: providers exist, but this workspace uses none (pick one
 *   in its Settings).
 */
export type SendingSetup = "ready" | "no-providers" | "not-selected" | "sandbox";

/**
 * `providerCount` is the number of email providers the user can choose
 * from (the account's or the organization's).
 */
export function sendingSetupOf(
  workspace: { providerId?: number | null },
  providerCount: number,
  /** The host tests through its sandbox when the workspace has no provider (managed, IHO-25). */
  testSandbox = false,
): SendingSetup {
  if (workspace.providerId) return "ready";
  if (testSandbox) return "sandbox";
  return providerCount > 0 ? "not-selected" : "no-providers";
}

/**
 * Whether a workspace can send SMS: the same three answers, for its SMS
 * provider. There is no sandbox for SMS.
 */
export type SmsSetup = "ready" | "no-providers" | "not-selected";

/** `providerCount` is the number of SMS providers the user can choose from. */
export function smsSetupOf(workspace: { smsProviderId?: number | null }, providerCount: number): SmsSetup {
  if (workspace.smsProviderId) return "ready";
  return providerCount > 0 ? "not-selected" : "no-providers";
}

/** Why a workspace with an SMS step cannot run it: going live and a test run refuse with it. */
export const SMS_PROVIDER_MISSING =
  "An SMS step needs an SMS provider: add one on the Providers page and choose it in the workspace's settings.";

/**
 * What the workspace lacks for the graph's channel steps: an SMS step needs
 * the workspace's SMS provider. Not a rule of the graph itself (the same
 * graph can run in a workspace that has one), so it is not in
 * `validateWorkflowGraph`. Empty when nothing is missing.
 */
export function channelSetupReasons(
  workspace: { smsProviderId?: number | null } | null,
  nodes: ReadonlyArray<{ type: string }>,
): string[] {
  if (!nodes.some((n) => n.type === "send_sms")) return [];
  return workspace?.smsProviderId ? [] : [SMS_PROVIDER_MISSING];
}
