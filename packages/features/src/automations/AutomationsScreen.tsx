// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { Plus, Upload } from "lucide-react";
import type { Workflow } from "@senlo/core";
import { Button, PageHeader } from "@senlo/ui";
import { useLifecyclePlan } from "../data/lifecycle-plan";
import { useDeleteWorkflow, useProjectWorkflows } from "../data/workflows";
import { useSenloNavigation } from "../layout/navigation-context";
import { useCurrentWorkspace } from "../workspaces/WorkspaceScope";
import { starterPlace } from "../lifecycle-plan/planText";
import { StarterAutomations } from "../lifecycle-plan/StarterAutomations";
import { DeleteWorkflowDialog } from "./WorkflowDialogs";
import { WorkflowList } from "./WorkflowList";
import { ImportWorkflowDialog } from "./ImportWorkflowDialog";

/** The workspace's automations: list, delete, open one (going live and pausing are on its page). */
export function AutomationsScreen() {
  const workspace = useCurrentWorkspace();
  const { paths, renderLink, push } = useSenloNavigation();
  const [importOpen, setImportOpen] = useState(false);
  const { data: workflows = [], isLoading } = useProjectWorkflows(workspace.id);
  const { data: plan, isLoading: planLoading } = useLifecyclePlan(workspace.id);
  // With no automations yet, the starter ones above say what to do; without them the empty list does.
  const saysNone = !planLoading && (!plan || starterPlace(plan) !== "list");
  const remove = useDeleteWorkflow();
  const [toDelete, setToDelete] = useState<Workflow | null>(null);

  const closeDelete = () => {
    remove.reset();
    setToDelete(null);
  };

  const busyId = (remove.isPending && remove.variables) || null;

  const newAutomationLink = (label: string) =>
    renderLink(
      paths.newAutomation(workspace.id),
      <Button>
        <Plus className="w-4 h-4 mr-2" />
        {label}
      </Button>,
      "",
    );

  return (
    <div className="max-w-7xl mx-auto py-10 px-8 space-y-8">
      <PageHeader
        title="Automations"
        description="Build automated email sequences and lifecycle triggers."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <Upload className="w-4 h-4 mr-2" />
              Import
            </Button>
            {newAutomationLink("Create Automation")}
          </div>
        }
      />

      <StarterAutomations projectId={workspace.id} />

      {(isLoading || workflows.length > 0 || saysNone) && (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold text-gray-900">All automations</h2>
          <WorkflowList
            workflows={workflows}
            isLoading={isLoading}
            busyId={busyId}
            onDelete={setToDelete}
            emptyAction={newAutomationLink("Create Automation")}
            renderLink={(workflow, children, className) =>
              renderLink(paths.automation(workspace.id, workflow.id), children, className ?? "")
            }
          />
        </section>
      )}

      <DeleteWorkflowDialog
        isOpen={toDelete !== null}
        onClose={closeDelete}
        isDeleting={remove.isPending}
        error={remove.error?.message}
        onConfirm={() => toDelete && remove.mutate(toDelete.id, { onSuccess: closeDelete })}
      />

      <ImportWorkflowDialog
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        projectId={workspace.id}
        onImported={(workflow) => {
          setImportOpen(false);
          push(paths.automation(workspace.id, workflow.id));
        }}
      />
    </div>
  );
}
