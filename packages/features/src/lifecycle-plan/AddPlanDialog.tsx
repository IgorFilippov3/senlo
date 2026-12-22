// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { LIFECYCLE_PLAN, type LifecyclePlanItemId, type LifecyclePlanState } from "@senlo/core";
import { Button, Dialog, FormField, Input } from "@senlo/ui";
import { useInstallLifecyclePlan } from "../data/lifecycle-plan";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { readForm } from "../shared/readForm";
import { similarWarning } from "./planText";
import { readBrand, rememberBrand } from "./remembered";

/** Picks what to add of the plan and asks what its emails need: the product's name and two links. */
export function AddPlanDialog({ projectId, plan, onClose }: { projectId: number; plan: LifecyclePlanState; onClose: () => void }) {
  const install = useInstallLifecyclePlan(projectId);
  // As it was when the dialog opened: after a failure half-way the list refetches under it.
  const [offered] = useState(() =>
    plan.items.filter((i) => !i.workflow).map((state) => ({ state, item: LIFECYCLE_PLAN.find((i) => i.id === state.id)! })),
  );
  const [chosen, setChosen] = useState<LifecyclePlanItemId[]>(() => offered.map((o) => o.item.id));
  const [brand] = useState(() => readBrand(projectId));

  const toggle = (id: LifecyclePlanItemId) => setChosen((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { productName = "", appUrl = "", billingUrl = "" } = readForm(e.currentTarget);
    const values = { productName, appUrl, billingUrl };
    install.mutate(
      { items: chosen, ...values },
      {
        onSuccess: () => {
          rememberBrand(projectId, values);
          onClose();
        },
      },
    );
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      size="lg"
      title="Add automations"
      description="They are added as drafts with their emails written. Nothing is sent until you turn one on."
    >
      <form onSubmit={submit} className="space-y-6">
        <fieldset className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
          <legend className="sr-only">Automations</legend>
          {offered.map(({ item, state }) => {
            const warning = similarWarning(state.similar);
            return (
              <label key={item.id} className="flex cursor-pointer items-start gap-3 px-4 py-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 rounded border-zinc-300"
                  checked={chosen.includes(item.id)}
                  onChange={() => toggle(item.id)}
                  disabled={install.isPending}
                />
                <span className="space-y-0.5">
                  <span className="block font-medium text-zinc-900">{item.name}</span>
                  <span className="block text-zinc-600">{item.summary}</span>
                  {warning && <span className="block text-amber-800">{warning}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>

        <div className="space-y-4">
          <FormField label="Your product's name" required hint="In the subjects and texts, and as the sender's name.">
            <Input name="productName" defaultValue={brand.productName ?? plan.productName} placeholder="e.g. Acme" maxLength={80} required />
          </FormField>
          <FormField label="Link to your app" required hint="Where the button in the welcome emails leads.">
            <Input name="appUrl" defaultValue={brand.appUrl} placeholder="app.acme.com" maxLength={500} required />
          </FormField>
          <FormField label="Page where customers change their card" hint="Leave empty to use the link to your app.">
            <Input name="billingUrl" defaultValue={brand.billingUrl} placeholder="app.acme.com/billing" maxLength={500} />
          </FormField>
        </div>

        <FormErrorBanner error={install.error?.message} />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose} disabled={install.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={install.isPending || chosen.length === 0}>
            {install.isPending ? "Adding..." : chosen.length === 1 ? "Add 1 draft" : `Add ${chosen.length} drafts`}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
