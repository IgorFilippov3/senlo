// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import { FormValidationError } from "../../../errors";
import { parseInput } from "../../../validation";
import { errorCode, PADDLE_API_VERSION, type PaddleRequest, type PaddleResponse } from "./paddleApi";

/** An integration's `config` for Paddle. */
export interface PaddleConfig {
  apiKey?: string;
  webhookSecret?: string;
  /** The notification destination Senlo created in the user's Paddle. */
  destinationId?: string;
}

const PaddleInputSchema = z.object({
  apiKey: z
    .string({ required_error: "Enter the API key" })
    .trim()
    .min(1, "Enter the API key")
    .max(255, "This is not a Paddle API key")
    .refine((key) => !/^(live|test)_/.test(key), "This is a client-side token. Senlo needs an API key: it starts with pdl_live_apikey_")
    // Keys from before May 2025: they do not say whether they are of a sandbox, and may do everything.
    .refine((key) => !/^[a-z0-9]{50}$/.test(key), "This is a key of Paddle's old kind. Create a new one in Paddle: it starts with pdl_live_apikey_")
    .refine(
      (key) => /^((live|test)_|[a-z0-9]{50}$|pdl_(live|sdbx)_apikey_[A-Za-z0-9_]+$)/.test(key),
      "This is not a Paddle API key. It starts with pdl_live_apikey_, or pdl_sdbx_apikey_ for a sandbox",
    ),
});

/** What the key must be allowed, named as in Paddle's list of permissions. Write includes read. */
const DESTINATIONS = "Notification settings: Write";
const CHECKS = [
  ["customers", "Customers: Read"],
  ["subscriptions", "Subscriptions: Read"],
  // Who bought once, for the import (IHO-108).
  ["transactions", "Transactions: Read"],
  ["notification-settings", DESTINATIONS],
] as const;

interface Destination {
  id: string;
  destination: string;
  endpoint_secret_key?: string;
}

const refuse = (message: string): never => {
  throw FormValidationError.field("apiKey", message);
};
const noPermission = (names: readonly string[]) =>
  refuse(`The key is missing permissions: ${names.join(", ")}. Add them to the key in Paddle, or create a new one.`);
const NO_ANSWER = "Paddle did not answer. Try again in a minute.";

/** Paddle's own words about a request it did not accept. */
const reasonOf = ({ status, body }: PaddleResponse): string =>
  (body as { error?: { detail?: string } } | null)?.error?.detail ?? `error ${status}`;

const isRefused = ({ status }: PaddleResponse) => status === 401 || status === 403;
const lacksPermission = (response: PaddleResponse) => isRefused(response) && errorCode(response) === "forbidden";

/**
 * Checks the key and creates the notification destination with it. Every
 * missing permission is named at once, and nothing is created until all are there.
 */
export async function connectPaddle(
  input: unknown,
  webhookUrl: string,
  events: readonly string[],
  requestWith: (apiKey: string) => PaddleRequest,
): Promise<PaddleConfig> {
  const { apiKey } = parseInput(PaddleInputSchema, input);
  const url = new URL(webhookUrl);
  if (url.protocol !== "https:") {
    throw new FormValidationError({}, [
      `Paddle sends webhooks only to a public https address, and this Senlo is at ${url.origin}.`,
    ]);
  }
  const request = requestWith(apiKey);

  const checks = await Promise.all(
    CHECKS.map(async ([path, permission]) => ({
      permission,
      response: await request("GET", path, { params: { per_page: path === "notification-settings" ? "200" : "1" } }),
    })),
  );
  if (checks.some(({ response }) => response && isRefused(response) && !lacksPermission(response))) {
    refuse("Paddle does not accept this key. It may have been revoked or expired.");
  }
  const missing = checks.filter(({ response }) => response && lacksPermission(response));
  if (missing.length > 0) noPermission(missing.map((c) => c.permission));
  const failed = checks.find(({ response }) => !response?.ok);
  if (failed) refuse(failed.response ? `Paddle answered: ${reasonOf(failed.response)}` : NO_ANSWER);

  const created = await request("POST", "notification-settings", {
    json: {
      description: "Senlo: billing events for automations",
      type: "url",
      destination: webhookUrl,
      api_version: PADDLE_API_VERSION,
      subscribed_events: events,
    },
  });
  if (!created) return refuse(NO_ANSWER);
  // The key could read the destinations, which a Read permission allows too.
  if (lacksPermission(created)) noPermission([DESTINATIONS]);
  if (errorCode(created) === "notification_maximum_active_settings_reached") {
    refuse("Paddle allows 10 active notification destinations, and this account has them all. Deactivate one in Paddle and try again.");
  }
  if (!created.ok) return refuse(`Paddle did not create the webhook: ${reasonOf(created)}`);
  const { id, endpoint_secret_key } = (created.body as { data: Destination }).data;

  // Left from an earlier connection of this workspace. Their secret is gone,
  // so each of their webhooks would be refused, also if one cannot be deleted.
  const before = (checks.find((c) => c.permission === DESTINATIONS)!.response!.body as { data: Destination[] }).data;
  await Promise.all(before.filter((d) => d.destination === webhookUrl).map((d) => request("DELETE", `notification-settings/${d.id}`)));

  return { apiKey, webhookSecret: endpoint_secret_key, destinationId: id };
}

/** Deletes the notification destination; one that is already gone is fine. */
export async function disconnectPaddle({ apiKey, destinationId }: PaddleConfig, requestWith: (apiKey: string) => PaddleRequest): Promise<void> {
  if (!apiKey || !destinationId) return;
  const response = await requestWith(apiKey)("DELETE", `notification-settings/${encodeURIComponent(destinationId)}`);
  if (response?.ok || response?.status === 404) return;
  throw new Error(`Paddle did not delete the webhook: ${response ? reasonOf(response) : "no answer"}`);
}
