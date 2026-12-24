// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConditionGroup, SegmentSummary } from "@senlo/core";
import type { SegmentValues } from "./actions";
import { useSenloActions } from "./provider";
import { queryKeys } from "./query-keys";
import { unwrap, unwrapForm } from "./result";

/** How often a segment being built is asked for again. */
const BUILDING_REFRESH_MS = 2000;

const refreshOf = (segments: SegmentSummary[] | undefined) =>
  segments?.some((s) => s.status === "building") ? BUILDING_REFRESH_MS : false;

/** The workspace's segments. Read again on every visit: who is in them changes outside this page. */
export function useSegments(projectId: number) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.segments.byProject(projectId),
    queryFn: async () => unwrap(await actions.segments.list(projectId)),
    enabled: !!projectId,
    staleTime: 0,
    refetchInterval: (query) => refreshOf(query.state.data),
  });
}

/** One segment, starting from what the page was rendered with. */
export function useSegment(initial: SegmentSummary) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.segments.detail(initial.id),
    queryFn: async () => unwrap(await actions.segments.get(initial.id)),
    initialData: initial,
    refetchInterval: (query) => refreshOf(query.state.data && [query.state.data]),
  });
}

/** The automations that use the segment. Read again on every visit: they change on their own pages. */
export function useSegmentUses(segmentId: number) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.segments.uses(segmentId),
    queryFn: async () => unwrap(await actions.segments.uses(segmentId)),
    staleTime: 0,
  });
}

/** How many contacts match the rules; asks nothing without them. The last answer stays while the next one loads. */
export function useSegmentPreview(projectId: number, rules: ConditionGroup | null) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.segments.preview(projectId, rules),
    queryFn: async () => unwrap(await actions.segments.preview(projectId, rules!)),
    enabled: rules !== null,
    placeholderData: (previous) => previous,
    retry: false,
  });
}

/** Creates a segment, or changes `segmentId`. */
export function useSaveSegment(projectId: number, segmentId?: number) {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    // A taken name does not get free by asking again.
    retry: false,
    mutationFn: async (values: SegmentValues) =>
      unwrapForm(
        segmentId === undefined ? await actions.segments.create(projectId, values) : await actions.segments.update(segmentId, values),
        ["name", "rules"],
      ),
    onSuccess: () => {
      // The lists of who is in it.
      void queryClient.invalidateQueries({ queryKey: queryKeys.contacts.all });
      // Awaited, so the page already has the change when the dialog closes.
      return queryClient.invalidateQueries({ queryKey: queryKeys.segments.all });
    },
  });
}

export function useDeleteSegment(projectId: number) {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (segmentId: number) => unwrap(await actions.segments.delete(segmentId)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.segments.byProject(projectId) }),
  });
}
