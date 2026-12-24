// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { Filter, Plus } from "lucide-react";
import type { SegmentSummary } from "@senlo/core";
import { Button, Card, EmptyState, PageHeader } from "@senlo/ui";
import { useSegments } from "../data/segments";
import { useSenloNavigation } from "../layout/navigation-context";
import { LINK_ROW_LINK, LinkRow } from "../shared/LinkRow";
import { LoadingState } from "../shared/Loading";
import { useCurrentWorkspace } from "../workspaces/WorkspaceScope";
import { AudienceTabs } from "./AudienceTabs";
import { SegmentFormDialog } from "./SegmentFormDialog";
import { segmentRulesText } from "./segmentText";

/** The workspace's segments: who each is for, and how many are in it. */
export function SegmentsScreen() {
  const workspace = useCurrentWorkspace();
  const { paths, push } = useSenloNavigation();
  const { data: segments, error } = useSegments(workspace.id);
  const [isAdding, setIsAdding] = useState(false);
  const addButton = (
    <Button onClick={() => setIsAdding(true)}>
      <Plus className="mr-2 h-4 w-4" />
      New segment
    </Button>
  );

  return (
    <div className="max-w-7xl mx-auto py-10 px-8 space-y-6">
      <PageHeader
        title="Segments"
        description="Groups of contacts by what you know about them and what they did."
        actions={segments?.length ? addButton : undefined}
      />
      <AudienceTabs workspaceId={workspace.id} />
      {error ? (
        <p className="text-sm text-red-600">{error.message}</p>
      ) : !segments ? (
        <LoadingState className="h-64" />
      ) : segments.length === 0 ? (
        <Card className="border-zinc-200">
          <EmptyState
            icon={<Filter className="h-12 w-12" />}
            title="No segments yet"
            description="For example, who is on a trial, or who paid and stopped logging in. People come in and go out by themselves."
            action={addButton}
          />
        </Card>
      ) : (
        <SegmentTable projectId={workspace.id} segments={segments} />
      )}
      {isAdding && (
        <SegmentFormDialog
          projectId={workspace.id}
          onClose={() => setIsAdding(false)}
          onSaved={(segment) => push(paths.segment(workspace.id, segment.id))}
        />
      )}
    </div>
  );
}

function SegmentTable({ projectId, segments }: { projectId: number; segments: SegmentSummary[] }) {
  const { paths, renderLink } = useSenloNavigation();
  const head = "px-5 py-3 font-semibold text-zinc-700";
  return (
    <Card className="overflow-hidden border-zinc-200 shadow-sm">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-zinc-200 bg-zinc-50/80">
              <th className={head}>Segment</th>
              <th className={head}>Who is in it</th>
              <th className={`${head} text-right`}>Contacts</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {segments.map((s) => (
              <LinkRow key={s.id} href={paths.segment(projectId, s.id)}>
                <td className="px-5 py-3">
                  {renderLink(paths.segment(projectId, s.id), s.name, LINK_ROW_LINK)}
                </td>
                <td className="px-5 py-3 text-zinc-600">{segmentRulesText(s.rules)}</td>
                <td className="whitespace-nowrap px-5 py-3 text-right tabular-nums text-zinc-900">
                  {s.status === "building" ? <span className="text-zinc-500">Counting...</span> : s.memberCount.toLocaleString("en-US")}
                </td>
              </LinkRow>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
