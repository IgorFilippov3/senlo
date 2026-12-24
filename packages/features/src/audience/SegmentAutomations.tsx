// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import type { Segment, SegmentRole } from "@senlo/core";
import { Badge, Button, Card } from "@senlo/ui";
import { useSegmentUses } from "../data/segments";
import { useCreateWorkflow } from "../data/workflows";
import { useSenloNavigation } from "../layout/navigation-context";
import { FormErrorBanner } from "../shared/FormErrorBanner";

const ROLE_TEXT: Record<SegmentRole, string> = {
  entered: "starts when someone enters",
  exited: "starts when someone leaves",
  condition: "checks who is in it",
};

/** What the segment is for: the automations that use it, and a way to start one on it. */
export function SegmentAutomations({ segment: { id, projectId, name } }: { segment: Pick<Segment, "id" | "projectId" | "name"> }) {
  const { paths, renderLink, push } = useSenloNavigation();
  const { data: uses, error } = useSegmentUses(id);
  const create = useCreateWorkflow(projectId);
  if (!uses && !error) return null;
  return (
    <Card className="space-y-3 border-zinc-200 p-5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="font-semibold text-zinc-900">Automations</h2>
          {uses?.length === 0 && (
            <p className="text-zinc-600">
              Nothing happens yet when someone enters this segment. An automation can email them. It starts for those who enter after it goes
              live, not for those already here.
            </p>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={create.isPending || create.isSuccess}
          onClick={() =>
            create.mutate({ name: `Entered ${name}`, segmentId: id }, { onSuccess: (workflow) => push(paths.automation(projectId, workflow.id)) })
          }
        >
          {create.isPending || create.isSuccess ? "Creating..." : "Create automation"}
        </Button>
      </div>
      {uses && uses.length > 0 && (
        <ul className="space-y-1.5">
          {uses.map((use) => (
            <li key={use.workflowId} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {renderLink(paths.automation(projectId, use.workflowId), use.name, "font-medium text-zinc-900 underline-offset-4 hover:underline")}
              <Badge variant={use.status === "ACTIVE" ? "success" : "secondary"}>{use.status}</Badge>
              <span className="text-zinc-600">{use.roles.map((role) => ROLE_TEXT[role]).join(", ")}</span>
            </li>
          ))}
        </ul>
      )}
      <FormErrorBanner error={create.error?.message ?? error?.message} />
    </Card>
  );
}
