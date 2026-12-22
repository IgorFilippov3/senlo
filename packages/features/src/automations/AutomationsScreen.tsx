// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { Plus, Upload } from "lucide-react";
import { WORKFLOW_TEMPLATES, type Workflow, type WorkflowTemplate } from "@senlo/core";
import { Button, PageHeader } from "@senlo/ui";
import { useCreateFromTemplate, useDeleteWorkflow, useProjectWorkflows } from "../data/workflows";
import { useSenloNavigation } from "../layout/navigation-context";
import { useCurrentWorkspace } from "../workspaces/WorkspaceScope";
import { StarterAutomations } from "../lifecycle-plan/StarterAutomations";
import { DeleteWorkflowDialog } from "./WorkflowDialogs";
import { WorkflowList } from "./WorkflowList";
import { ImportWorkflowDialog } from "./ImportWorkflowDialog";
import { TemplateGallery, TemplatePreviewDialog } from "./TemplateGallery";

/** The workspace's automations: list, delete, open one (going live and pausing are on its page). */
export function AutomationsScreen() {
  const workspace = useCurrentWorkspace();
  const { paths, renderLink, push } = useSenloNavigation();
  const [importOpen, setImportOpen] = useState(false);
  const [preview, setPreview] = useState<WorkflowTemplate | null>(null);
  const fromTemplate = useCreateFromTemplate(workspace.id);
  const { data: workflows = [], isLoading } = useProjectWorkflows(workspace.id);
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

      {/* With none yet, the starter automations and the templates below say what to do. */}
      {(isLoading || workflows.length > 0) && (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold text-gray-900">All automations</h2>
          <WorkflowList
            workflows={workflows}
            isLoading={isLoading}
            busyId={busyId}
            onDelete={setToDelete}
            renderLink={(workflow, children, className) =>
              renderLink(paths.automation(workspace.id, workflow.id), children, className ?? "")
            }
          />
        </section>
      )}

      {!isLoading && workflows.length === 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-gray-900">Or start from a template</h2>
            {renderLink(paths.newAutomation(workspace.id), <span className="text-sm font-medium text-zinc-900 underline underline-offset-4">See all templates</span>, "")}
          </div>
          <TemplateGallery
            templates={WORKFLOW_TEMPLATES.filter((t) => t.popular).slice(0, 3)}
            showFilter={false}
            onOpen={(t) => {
              fromTemplate.reset();
              setPreview(t);
            }}
          />
        </section>
      )}

      <TemplatePreviewDialog
        template={preview}
        onClose={() => setPreview(null)}
        isCreating={fromTemplate.isPending}
        error={fromTemplate.error?.message}
        onUse={(name) =>
          preview &&
          fromTemplate.mutate(
            { templateId: preview.id, name },
            { onSuccess: (workflow) => push(paths.automation(workspace.id, workflow.id)) },
          )
        }
      />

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
