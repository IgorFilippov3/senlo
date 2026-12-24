// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { ChevronLeft } from "lucide-react";
import type { SegmentSummary } from "@senlo/core";
import { Button, Card } from "@senlo/ui";
import { useDeleteSegment, useSegment } from "../data/segments";
import { useSenloNavigation } from "../layout/navigation-context";
import { ConfirmDialog } from "../shared/ConfirmDialog";
import { ContactList } from "./ContactList";
import { SegmentAutomations } from "./SegmentAutomations";
import { SegmentFormDialog } from "./SegmentFormDialog";
import { segmentRulesText } from "./segmentText";

export interface SegmentScreenProps {
  segment: SegmentSummary;
}

/** One segment: its rules, the automations on it and who is in it now. */
export function SegmentScreen({ segment: initial }: SegmentScreenProps) {
  const { paths, renderLink, push } = useSenloNavigation();
  const { data: segment } = useSegment(initial);
  const { id, projectId } = segment;
  const remove = useDeleteSegment(projectId);
  const [open, setOpen] = useState<"edit" | "delete" | null>(null);
  const close = () => {
    remove.reset();
    setOpen(null);
  };

  return (
    <div className="max-w-7xl mx-auto py-10 px-8 space-y-6">
      <div className="space-y-2">
        {renderLink(
          paths.segments(projectId),
          <>
            <ChevronLeft size={16} /> Segments
          </>,
          "inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-900",
        )}
        <div className="flex flex-wrap items-start gap-3">
          <h1 className="min-w-0 break-words text-2xl font-semibold tracking-tight text-zinc-900">{segment.name}</h1>
          <div className="ml-auto flex gap-2">
            <Button variant="ghost" onClick={() => setOpen("delete")}>
              Delete
            </Button>
            <Button variant="outline" onClick={() => setOpen("edit")}>
              Edit
            </Button>
          </div>
        </div>
        <p className="text-sm text-zinc-600">{segmentRulesText(segment.rules)}</p>
      </div>

      <SegmentAutomations segment={segment} />

      {segment.status === "building" ? (
        <Card role="status" className="border-zinc-200 p-10 text-center text-sm text-zinc-500">
          Finding who matches...
        </Card>
      ) : (
        <ContactList
          projectId={projectId}
          segmentId={id}
          empty={<Card className="border-zinc-200 p-10 text-center text-sm text-zinc-500">Nobody is in this segment now.</Card>}
        />
      )}

      {open === "edit" && <SegmentFormDialog projectId={projectId} segment={segment} onClose={close} onSaved={close} />}
      <ConfirmDialog
        isOpen={open === "delete"}
        onClose={close}
        title={`Delete ${segment.name}?`}
        description="Only the segment goes. The contacts in it stay."
        confirmLabel="Delete"
        pendingLabel="Deleting..."
        isPending={remove.isPending}
        error={remove.error?.message}
        onConfirm={() => remove.mutate(id, { onSuccess: () => push(paths.segments(projectId)) })}
      />
    </div>
  );
}
