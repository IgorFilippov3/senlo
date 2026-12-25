// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { Button, Dialog, FormField, Input } from "@senlo/ui";
import { useConnectIntegration } from "../data/integrations";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { readForm } from "../shared/readForm";
import type { IntegrationServiceInfo } from "./services";

export interface ConnectServiceDialogProps {
  service: IntegrationServiceInfo;
  projectId: number;
  /** A key is stored already: this one replaces it. */
  isReconnect: boolean;
  onClose: () => void;
  /** After the key was accepted, once the dialog is closed. */
  onConnected?: () => void;
}

/** Takes an API key of the service; Senlo checks it and creates the webhook there by itself. */
export function ConnectServiceDialog({ service, projectId, isReconnect, onClose, onConnected }: ConnectServiceDialogProps) {
  const connect = useConnectIntegration(projectId, service.provider);

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { apiKey = "" } = readForm(e.currentTarget);
    connect.mutate(
      { apiKey },
      {
        onSuccess: () => {
          onClose();
          onConnected?.();
        },
      },
    );
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={isReconnect ? `Replace the ${service.name} key` : `Connect ${service.name}`}
      description={
        isReconnect
          ? `The current key keeps working until ${service.name} accepts the new one.`
          : "Senlo needs a key that can read your customers and create one webhook."
      }
    >
      <form onSubmit={submit} className="space-y-5">
        <ol className="list-decimal space-y-3 pl-5 text-sm text-zinc-700">
          <li>{service.createKey}</li>
          <li>
            Give it these permissions and no others:
            <ul className="mt-2 divide-y divide-zinc-100 rounded-lg border border-zinc-200">
              {service.permissions.map(({ name, access }) => (
                <li key={name} className="flex justify-between px-3 py-1.5">
                  <span>{name}</span>
                  <span className="font-medium text-zinc-900">{access}</span>
                </li>
              ))}
            </ul>
          </li>
          <li>Copy the key and paste it here.</li>
        </ol>
        {service.keyNote && <p className="text-sm text-zinc-600">{service.keyNote}</p>}

        <FormField label="API key" required hint={service.keyHint}>
          <Input name="apiKey" type="password" autoComplete="off" spellCheck={false} placeholder={service.keyPlaceholder} maxLength={255} required autoFocus className="font-mono" />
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
