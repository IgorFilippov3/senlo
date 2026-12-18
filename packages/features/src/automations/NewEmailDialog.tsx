// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import type { Campaign } from "@senlo/core";
import { Button, Dialog, FormField, Input } from "@senlo/ui";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { readForm } from "../shared/readForm";
import { useCreateEmail, useEmailDefaults } from "../data/campaigns";

export interface NewEmailDialogProps {
  projectId: number;
  /** The name it starts with: the step's. */
  name?: string;
  onClose: () => void;
  onCreated: (email: Campaign) => void;
}

/**
 * A new email from an automation's step: a template and the trigger that
 * sends it, in one form. The sender is filled in already, so mostly only the
 * name and the subject are left to write.
 */
export function NewEmailDialog({ projectId, name, onClose, onCreated }: NewEmailDialogProps) {
  const defaults = useEmailDefaults(projectId);
  const create = useCreateEmail(projectId);
  const domains = defaults.data?.domains ?? null;

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { name = "", subject = "", fromName = "", fromEmail = "" } = readForm(e.currentTarget);
    create.mutate({ name, subject, fromName, fromEmail }, { onSuccess: onCreated });
  };

  const senderHint = !domains
    ? "Empty: the server's default sender."
    : domains.length > 0
      ? `An address on ${domains.join(" or ")}.`
      : "Your domain is not verified yet, so you can leave this empty and set it later in the email's sender settings.";

  return (
    <Dialog isOpen onClose={onClose} title="New email" description="You write it in the editor next. This step sends it.">
      {defaults.isLoading ? (
        <div className="h-64 animate-pulse rounded-lg bg-zinc-100" />
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <FormField label="Name" required hint="For you and your team">
            <Input name="name" defaultValue={name} placeholder="e.g. Trial ends soon" maxLength={255} required autoFocus />
          </FormField>
          <FormField label="Subject" required>
            <Input name="subject" placeholder="e.g. Your trial ends in 3 days" maxLength={255} required />
          </FormField>
          <FormField label="From name">
            <Input name="fromName" defaultValue={defaults.data?.fromName ?? ""} placeholder="e.g. Ada from Acme" maxLength={255} />
          </FormField>
          <FormField label="From email" required={!!domains?.length} hint={senderHint}>
            <Input
              name="fromEmail"
              type="email"
              defaultValue={defaults.data?.fromEmail ?? ""}
              placeholder={`hello@${domains?.[0] ?? "acme.com"}`}
              required={!!domains?.length}
            />
          </FormField>
          <FormErrorBanner error={create.error?.message} />
          <div className="flex justify-end gap-3">
            <Button variant="secondary" type="button" onClick={onClose} disabled={create.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? "Creating..." : "Create and write it"}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
