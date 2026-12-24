// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSenloActions } from "./provider";
import { queryKeys } from "./query-keys";
import { unwrap } from "./result";

/** A page of the workspace's contacts. The previous page stays while the next one loads. */
export function useContacts(projectId: number, filter: { search?: string; segmentId?: number; beforeId?: number }) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.contacts.list(projectId, filter),
    queryFn: async () => unwrap(await actions.contacts.list(projectId, filter)),
    enabled: !!projectId,
    placeholderData: (previous) => previous,
    // Who is in a segment changes by itself, also while it is built.
    ...(filter.segmentId === undefined ? {} : { staleTime: 0 }),
  });
}

/** What happened to a contact, newest first; `fetchNextPage` adds older entries. */
export function useContactTimeline(contactId: number) {
  const actions = useSenloActions();
  return useInfiniteQuery({
    queryKey: queryKeys.contacts.timeline(contactId),
    queryFn: async ({ pageParam }) => unwrap(await actions.contacts.timeline(contactId, pageParam)),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });
}
