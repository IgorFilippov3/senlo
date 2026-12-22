// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import type { LifecyclePlanItem } from "@senlo/core";
import { Button, Dialog, FormField, Input } from "@senlo/ui";
import { useInstallLifecyclePlan } from "../data/lifecycle-plan";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { readForm } from "../shared/readForm";
import { readBrand, rememberBrand } from "./remembered";

export interface AddPlanDialogProps {
  projectId: number;
  /** What was ticked. */
  items: LifecyclePlanItem[];
  /** To start with, when this browser remembers none. */
  productName: string;
  onClose: () => void;
  onAdded: () => void;
}

/** Asks what the chosen automations' emails need, the product's name and links, and adds them as drafts. */
export function AddPlanDialog({ projectId, items: ticked, productName, onClose, onAdded }: AddPlanDialogProps) {
  const install = useInstallLifecyclePlan(projectId);
  // As they were when the dialog opened: after a failure half-way the list refetches under it.
  const [items] = useState(ticked);
  const [brand] = useState(() => readBrand(projectId));
  const asksBilling = items.some((i) => i.usesBillingPage);
  const label = `Add ${items.length} ${items.length === 1 ? "draft" : "drafts"}`;

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { productName = "", appUrl = "", billingUrl = "" } = readForm(e.currentTarget);
    install.mutate(
      { items: items.map((i) => i.id), productName, appUrl, billingUrl },
      {
        onSuccess: () => {
          rememberBrand(projectId, { productName, appUrl, ...(asksBilling ? { billingUrl } : {}) });
          onAdded();
        },
      },
    );
  };

  return (
    <Dialog isOpen onClose={onClose} title={label} description="Their emails are written for your product. Nothing is sent until an automation goes live.">
      <form onSubmit={submit} className="space-y-4">
        <FormField label="Your product's name" required hint="In the subjects and texts, and as the sender's name.">
          <Input name="productName" defaultValue={brand.productName ?? productName} placeholder="e.g. Acme" maxLength={80} required autoFocus />
        </FormField>
        <FormField label="Link to your app" required hint="Where the buttons in the emails lead.">
          <Input name="appUrl" defaultValue={brand.appUrl} placeholder="app.acme.com" maxLength={500} required />
        </FormField>
        {asksBilling && (
          <FormField label="Page where customers change their card" hint="Leave empty to use the link to your app.">
            <Input name="billingUrl" defaultValue={brand.billingUrl} placeholder="app.acme.com/billing" maxLength={500} />
          </FormField>
        )}
        <FormErrorBanner error={install.error?.message} />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose} disabled={install.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={install.isPending}>
            {install.isPending ? "Adding..." : label}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
