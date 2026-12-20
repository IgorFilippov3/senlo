// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EventDefinitionValues } from "@senlo/core";
import { useSenloActions } from "./provider";
import { queryKeys } from "./query-keys";
import { unwrap, unwrapForm } from "./result";

const FORM_FIELDS = ["name", "source", "description", "fields"] as const;

/** The workspace's events. Read again on every visit: they come, and automations change, outside this page. */
export function useProjectEvents(projectId: number) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.events.byProject(projectId),
    queryFn: async () => unwrap(await actions.events.list(projectId)),
    enabled: !!projectId,
    staleTime: 0,
  });
}

/** Describes an event, or changes the description of `name`. */
export function useSaveEvent(projectId: number) {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      input:
        | { mode: "create"; values: EventDefinitionValues }
        | { mode: "update"; name: string; values: Partial<Omit<EventDefinitionValues, "name">> },
    ) =>
      unwrapForm(
        input.mode === "create"
          ? await actions.events.create(projectId, input.values)
          : await actions.events.update(projectId, input.name, input.values),
        FORM_FIELDS,
      ),
    // Awaited, so the list already has the change when the dialog closes.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.events.all }),
  });
}

/** Removes an event's description; the event itself goes on. */
export function useDeleteEvent(projectId: number) {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) => unwrap(await actions.events.delete(projectId, name)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.events.all }),
  });
}
