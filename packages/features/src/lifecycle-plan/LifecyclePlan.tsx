// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useEffect, useState } from "react";
import type { LifecyclePlanItemState } from "@senlo/core";
import { Button, Card } from "@senlo/ui";
import { ChevronDown } from "lucide-react";
import { GoLiveErrorsDialog } from "../automations/WorkflowDialogs";
import { useLifecyclePlan } from "../data/lifecycle-plan";
import { WorkflowNotReadyError, useSetWorkflowStatus } from "../data/workflows";
import { useSenloNavigation } from "../layout/navigation-context";
import { ConfirmDialog } from "../shared/ConfirmDialog";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { AddPlanDialog } from "./AddPlanDialog";
import { LifecyclePlanList, type PlanEmailRef } from "./LifecyclePlanList";
import { PlanEmailDialog } from "./PlanEmailDialog";
import { isPlanDone, similarWarning, turnOnDescription } from "./planText";
import { readFolded, rememberFolded } from "./remembered";

/**
 * The lifecycle plan of a workspace: what Senlo offers to send, adding it,
 * reading its emails and turning its automations on one at a time. Folds to
 * a line once there is nothing left to do. Shows nothing until it is loaded,
 * or when it cannot be: the page around it works without it.
 */
export function LifecyclePlan({ projectId }: { projectId: number }) {
  const { paths, renderLink } = useSenloNavigation();
  const { data: plan } = useLifecyclePlan(projectId);
  const setStatus = useSetWorkflowStatus();
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState<PlanEmailRef | null>(null);
  const [turningOn, setTurningOn] = useState<LifecyclePlanItemState | null>(null);
  const [reasons, setReasons] = useState<string[] | null>(null);
  const [folded, setFolded] = useState<boolean | null>(null);

  useEffect(() => setFolded(readFolded(projectId)), [projectId]);

  if (!plan) return null;

  const total = plan.items.length;
  const on = plan.items.filter((i) => i.workflow?.status === "ACTIVE").length;
  const added = plan.items.filter((i) => i.workflow).length;
  const isFolded = folded ?? isPlanDone(plan);
  const toggleFolded = () => {
    setFolded(!isFolded);
    rememberFolded(projectId, !isFolded);
  };

  const closeTurnOn = () => {
    setStatus.reset();
    setTurningOn(null);
  };
  const turnOn = () => {
    if (!turningOn?.workflow) return;
    setStatus.mutate(
      { id: turningOn.workflow.id, status: "ACTIVE" },
      {
        onSuccess: closeTurnOn,
        onError: (error) => {
          // What is missing is a list to go through, not a line in the question.
          if (!(error instanceof WorkflowNotReadyError)) return;
          setReasons(error.reasons);
          closeTurnOn();
        },
      },
    );
  };

  return (
    <Card className="overflow-hidden border-zinc-200 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4 px-6 py-5">
        <div className="max-w-2xl space-y-1">
          <h2 className="text-lg font-semibold text-zinc-900">
            Lifecycle plan
            {added > 0 && <span className="ml-2 text-sm font-normal tabular-nums text-zinc-500">{on} of {total} on</span>}
          </h2>
          {!isFolded && (
            <p className="text-sm text-zinc-600">
              The emails a subscription product needs first, already written. They go out by themselves when something happens in Stripe or
              Paddle. Add them as drafts, read them, and turn them on one at a time.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {!isFolded && added < total && (
            <Button onClick={() => setAdding(true)}>{added === 0 ? `Add ${total} drafts` : `Add ${total - added} more`}</Button>
          )}
          <Button variant="ghost" size="icon" onClick={toggleFolded} aria-expanded={!isFolded} aria-label={isFolded ? "Show the plan" : "Hide the plan"}>
            <ChevronDown size={18} className={`transition-transform ${isFolded ? "" : "rotate-180"}`} />
          </Button>
        </div>
      </div>

      {!isFolded && (
        <div className="border-t border-zinc-100">
          {setStatus.error && !turningOn && !reasons && (
            <div className="px-6 pt-4">
              <FormErrorBanner error={setStatus.error.message} />
            </div>
          )}
          <LifecyclePlanList
            items={plan.items}
            busyId={(setStatus.isPending && setStatus.variables?.id) || null}
            onTurnOn={(item) => {
              setStatus.reset();
              setTurningOn(item);
            }}
            onPause={(item) => item.workflow && setStatus.mutate({ id: item.workflow.id, status: "PAUSED" })}
            onOpenEmail={setEmail}
            renderLink={(workflowId, children, className) => renderLink(paths.automation(projectId, workflowId), children, className)}
          />
        </div>
      )}

      {adding && <AddPlanDialog projectId={projectId} plan={plan} onClose={() => setAdding(false)} />}
      {email && <PlanEmailDialog email={email} productName={plan.productName} onClose={() => setEmail(null)} />}
      {turningOn && (
        <ConfirmDialog
          isOpen
          onClose={closeTurnOn}
          onConfirm={turnOn}
          title={`Turn on ${turningOn.workflow?.name}?`}
          description={turnOnDescription(turningOn)}
          confirmLabel="Turn on"
          pendingLabel="Turning on..."
          isPending={setStatus.isPending}
          error={setStatus.error instanceof WorkflowNotReadyError ? null : setStatus.error?.message}
          destructive={false}
        >
          {similarWarning(turningOn.similar) && <p className="mb-3 text-sm text-amber-800">{similarWarning(turningOn.similar)}</p>}
        </ConfirmDialog>
      )}
      <GoLiveErrorsDialog reasons={reasons} onClose={() => setReasons(null)} title="It cannot be turned on yet" />
    </Card>
  );
}
