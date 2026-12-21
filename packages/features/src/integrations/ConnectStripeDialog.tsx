// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { Button, Dialog, FormField, Input } from "@senlo/ui";
import { useConnectIntegration } from "../data/integrations";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { readForm } from "../shared/readForm";

/** Named as in Stripe's list of permissions. */
const PERMISSIONS = [
  { name: "Customers", access: "Read" },
  { name: "Products", access: "Read" },
  { name: "Subscriptions", access: "Read" },
  { name: "Webhook Endpoints", access: "Write" },
];

export interface ConnectStripeDialogProps {
  projectId: number;
  /** A key is stored already: this one replaces it. */
  isReconnect: boolean;
  onClose: () => void;
}

/** Takes a Stripe API key; Senlo checks it and creates the webhook in Stripe by itself. */
export function ConnectStripeDialog({ projectId, isReconnect, onClose }: ConnectStripeDialogProps) {
  const connect = useConnectIntegration(projectId, "stripe");

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { apiKey = "" } = readForm(e.currentTarget);
    connect.mutate({ apiKey }, { onSuccess: onClose });
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={isReconnect ? "Replace the Stripe key" : "Connect Stripe"}
      description={
        isReconnect
          ? "The current key keeps working until Stripe accepts the new one."
          : "Senlo needs a key that can read your customers and create one webhook."
      }
    >
      <form onSubmit={submit} className="space-y-5">
        <ol className="list-decimal space-y-3 pl-5 text-sm text-zinc-700">
          <li>
            Open{" "}
            <a
              href="https://dashboard.stripe.com/apikeys"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-zinc-900 underline underline-offset-4"
            >
              API keys in Stripe
            </a>{" "}
            and create a restricted key, or a key with custom permissions.
          </li>
          <li>
            Give it these permissions and leave the rest at None:
            <ul className="mt-2 divide-y divide-zinc-100 rounded-lg border border-zinc-200">
              {PERMISSIONS.map(({ name, access }) => (
                <li key={name} className="flex justify-between px-3 py-1.5">
                  <span>{name}</span>
                  <span className="font-medium text-zinc-900">{access}</span>
                </li>
              ))}
            </ul>
          </li>
          <li>Copy the key and paste it here.</li>
        </ol>

        <FormField label="API key" required hint="Stored encrypted. A key of a Stripe sandbox works too, to try it without real payments.">
          <Input name="apiKey" type="password" autoComplete="off" spellCheck={false} placeholder="rk_live_..." maxLength={255} required autoFocus className="font-mono" />
        </FormField>

        <FormErrorBanner error={connect.error?.message} />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose} disabled={connect.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={connect.isPending}>
            {connect.isPending ? "Checking the key..." : isReconnect ? "Replace key" : "Connect"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
