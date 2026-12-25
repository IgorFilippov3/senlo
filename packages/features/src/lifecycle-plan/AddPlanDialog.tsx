// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import {
  OWN_PAYMENTS,
  isValidEventName,
  startsOnBilling,
  type IntegrationProvider,
  type LifecyclePlanItem,
  type LifecyclePlanValues,
  type RegistryEvent,
} from "@senlo/core";
import { SuggestInput, matchByName } from "@senlo/automation-builder/rules";
import { Button, Dialog, FormField, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@senlo/ui";
import { useInstallLifecyclePlan } from "../data/lifecycle-plan";
import { INTEGRATION_SERVICES } from "../integrations/services";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { readForm } from "../shared/readForm";
import { activityEventGuess } from "./planText";
import { readBrand, rememberBrand } from "./remembered";

export interface AddPlanDialogProps {
  projectId: number;
  /** What was ticked. */
  items: LifecyclePlanItem[];
  /** The events of the user's own app. */
  events: RegistryEvent[];
  /** To start with, when this browser remembers none. */
  productName: string;
  /** The service customers pay through, when exactly one is connected; else the dialog asks. */
  provider: IntegrationProvider | null;
  onClose: () => void;
  onAdded: () => void;
}

/** Asks what the chosen automations' emails need, the product's name and links, and adds them as drafts. */
export function AddPlanDialog({ projectId, items: ticked, events, productName, provider: connected, onClose, onAdded }: AddPlanDialogProps) {
  const install = useInstallLifecyclePlan(projectId);
  // As they were when the dialog opened: after a failure half-way the list refetches under it.
  const [items] = useState(ticked);
  const [brand] = useState(() => readBrand(projectId));
  const asksBilling = items.some((i) => i.usesBillingPage);
  const asksEvent = items.some((i) => i.usesActivityEvent);
  const [activityEvent, setActivityEvent] = useState(() => brand.activityEvent || activityEventGuess(events));
  const asksProvider = !connected && items.some(startsOnBilling);
  const [provider, setProvider] = useState<NonNullable<LifecyclePlanValues["provider"]> | "">(connected ?? "");
  const label = `Add ${items.length} ${items.length === 1 ? "draft" : "drafts"}`;

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { productName = "", appUrl = "", billingUrl = "" } = readForm(e.currentTarget);
    install.mutate(
      { items: items.map((i) => i.id), productName, appUrl, billingUrl, ...(asksEvent ? { activityEvent } : {}), ...(provider ? { provider } : {}) },
      {
        onSuccess: () => {
          rememberBrand(projectId, { productName, appUrl, ...(asksBilling ? { billingUrl } : {}), ...(asksEvent ? { activityEvent } : {}) });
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
        {asksProvider && (
          <FormField
            label="Where your customers pay"
            required
            hint={
              provider === OWN_PAYMENTS
                ? "Your app sends the events, such as payment_failed. Each automation's Connect tab gives you the code."
                : "The automations start on what happens there."
            }
          >
            <Select value={provider} onValueChange={(value) => setProvider(value as NonNullable<LifecyclePlanValues["provider"]>)}>
              <SelectTrigger aria-label="Where your customers pay">
                <SelectValue placeholder="Choose where" />
              </SelectTrigger>
              <SelectContent>
                {INTEGRATION_SERVICES.map((service) => (
                  <SelectItem key={service.provider} value={service.provider}>
                    {service.name}
                  </SelectItem>
                ))}
                <SelectItem value={OWN_PAYMENTS}>My own payment app</SelectItem>
              </SelectContent>
            </Select>
          </FormField>
        )}
        {asksBilling && (
          <FormField label="Page where customers change their card" hint="Leave empty to use the link to your app.">
            <Input name="billingUrl" defaultValue={brand.billingUrl} placeholder="app.acme.com/billing" maxLength={500} />
          </FormField>
        )}
        {asksEvent && (
          <FormField
            label="Event that shows someone uses your product"
            required
            hint={
              events.some((e) => e.lastSeenAt)
                ? "For Inactive customers. Your app sends it every time, for example when someone logs in."
                : "For Inactive customers. Your app sends none yet: name one, such as logged_in, and the automation's Connect tab gives you the code."
            }
          >
            <SuggestInput
              aria-label="Event that shows someone uses your product"
              className="text-sm"
              placeholder="logged_in"
              value={activityEvent}
              onChange={(name) => setActivityEvent(name.toLowerCase())}
              invalid={activityEvent !== "" && !isValidEventName(activityEvent)}
              match={(typed) => matchByName(events, typed).map((e) => ({ value: e.name, detail: e.description }))}
            />
          </FormField>
        )}
        <FormErrorBanner error={install.error?.message} />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose} disabled={install.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={install.isPending || (asksProvider && !provider)}>
            {install.isPending ? "Adding..." : label}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
