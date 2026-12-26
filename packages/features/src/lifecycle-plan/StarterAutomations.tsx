// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { LIFECYCLE_PLAN, type LifecyclePlanItem, type LifecyclePlanItemId } from "@senlo/core";
import { Button, Card } from "@senlo/ui";
import { useHideLifecyclePlan, useLifecyclePlan } from "../data/lifecycle-plan";
import { useProjectEvents } from "../data/events";
import { useIntegrations } from "../data/integrations";
import { ConnectServiceButtons } from "../integrations/ConnectServiceButtons";
import { isConnected } from "../integrations/billingConnection";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { AddPlanDialog } from "./AddPlanDialog";
import { ownEvents, starterPlace } from "./planText";
import { PlanEmailDialog } from "./PlanEmailDialog";
import { StarterAutomationsList } from "./StarterAutomationsList";

export interface StarterAutomationsProps {
  projectId: number;
  /**
   * `offer` (default): on the list of automations, until something of it is
   * added or the user hides it. `catalog`: on the page for a new automation,
   * from then on, as one line that opens what is left to add.
   */
  mode?: "offer" | "catalog";
  /** After the drafts were added. */
  onAdded?: () => void;
}

/**
 * The lifecycle plan, picked from: ready-made automations for Stripe and
 * Paddle with their emails to read. The chosen ones become drafts in the
 * list of automations, and go live from their own pages. Shows nothing until it is
 * loaded, or when it cannot be: the page around it works without it.
 */
export function StarterAutomations({ projectId, mode = "offer", onAdded }: StarterAutomationsProps) {
  const { data: plan } = useLifecyclePlan(projectId);
  const { data: integrations } = useIntegrations(projectId);
  const hide = useHideLifecyclePlan(projectId);
  const { data: registry, isLoading: eventsLoading } = useProjectEvents(projectId);
  /** What the user ticked and unticked. */
  const [choice, setChoice] = useState<ReadonlyMap<LifecyclePlanItemId, boolean>>(new Map());
  const [adding, setAdding] = useState(false);
  /** The catalog's line was opened. */
  const [opened, setOpened] = useState(false);
  const [email, setEmail] = useState<{ item: LifecyclePlanItem; ref: string } | null>(null);

  // The events decide what is ticked at first.
  if (!plan || eventsLoading) return null;
  const offered = LIFECYCLE_PLAN.flatMap((item) => {
    const state = plan.items.find((i) => i.id === item.id);
    return state && !state.workflow ? [{ item, similar: state.similar }] : [];
  });
  // An open dialog stays: it may be telling that a part of it failed.
  if (!adding && starterPlace(plan) !== (mode === "offer" ? "list" : "new")) return null;

  if (mode === "catalog" && !opened) {
    return (
      <Card className="flex flex-wrap items-center justify-between gap-3 border-zinc-200 px-5 py-3">
        <p className="text-sm text-zinc-600">
          <span className="font-semibold text-zinc-900">Starter automations:</span> {offered.length} more with{" "}
          {offered.length === 1 ? "its emails" : "their emails"} written
        </p>
        <Button variant="outline" size="sm" onClick={() => setOpened(true)}>
          Show
        </Button>
      </Card>
    );
  }

  const connected = (integrations ?? []).filter(isConnected);
  const events = registry?.events ?? [];
  // Everything is chosen to start with, but what needs an event of the app only once the app sends some.
  const isChosen = (item: LifecyclePlanItem) => choice.get(item.id) ?? (!item.usesActivityEvent || ownEvents(events).some((e) => e.lastSeenAt));
  const chosen = offered.map((o) => o.item).filter(isChosen);
  const choose = (items: LifecyclePlanItem[], on: (item: LifecyclePlanItem) => boolean) =>
    setChoice(new Map([...choice, ...items.map((item) => [item.id, on(item)] as const)]));

  return (
    <Card className="overflow-hidden border-zinc-200 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4 px-6 py-5">
        <div className="max-w-2xl space-y-1">
          <h2 className="text-lg font-semibold text-zinc-900">Starter automations</h2>
          <p className="text-sm text-zinc-600">
            What a subscription product needs first, with the emails already written. They run by themselves, most of them on what happens in
            Stripe or Paddle. Add them as drafts, then open each one and go live when you are ready.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {mode === "offer" ? (
            <Button variant="ghost" onClick={() => hide.mutate()} disabled={hide.isPending} title="You will find them under Create Automation">
              Hide
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => setOpened(false)}>
              Close
            </Button>
          )}
          <Button onClick={() => setAdding(true)} disabled={chosen.length === 0}>
            {chosen.length === 0 ? "Add drafts" : `Add ${chosen.length} ${chosen.length === 1 ? "draft" : "drafts"}`}
          </Button>
        </div>
      </div>
      {hide.error && (
        <div className="px-6 pb-4">
          <FormErrorBanner error={hide.error.message} />
        </div>
      )}

      {integrations && connected.length === 0 && (
        <div className="mx-6 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
          <p className="text-sm text-zinc-700">Most of them wait for Stripe or Paddle: connect the service your customers pay through.</p>
          <ConnectServiceButtons projectId={projectId} />
        </div>
      )}

      <StarterAutomationsList
        offered={offered}
        chosen={new Set(chosen.map((item) => item.id))}
        onToggle={(id) => choose(LIFECYCLE_PLAN.filter((item) => item.id === id), (item) => !isChosen(item))}
        onToggleAll={() => choose(offered.map((o) => o.item), () => chosen.length < offered.length)}
        onOpenEmail={(item, ref) => setEmail({ item, ref })}
      />

      {adding && (
        <AddPlanDialog
          projectId={projectId}
          items={chosen}
          events={ownEvents(events)}
          productName={plan.productName}
          provider={connected.length === 1 ? connected[0].provider : null}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            onAdded?.();
          }}
        />
      )}
      {email && <PlanEmailDialog item={email.item} emailRef={email.ref} productName={plan.productName} onClose={() => setEmail(null)} />}
    </Card>
  );
}
