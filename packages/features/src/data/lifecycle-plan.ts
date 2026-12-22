// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LifecyclePlanValues } from "@senlo/core";
import { useSenloActions } from "./provider";
import { queryKeys } from "./query-keys";
import { unwrap, unwrapForm } from "./result";

/** The lifecycle plan and what the workspace has of it. Read again on every visit: its events come outside this page. */
export function useLifecyclePlan(projectId: number) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.workflows.lifecyclePlan(projectId),
    queryFn: async () => unwrap(await actions.lifecyclePlan.get(projectId)),
    enabled: !!projectId,
    staleTime: 0,
  });
}

/** Adds the chosen automations as drafts. After a failure the ones added before it are there. */
export function useInstallLifecyclePlan(projectId: number) {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (values: LifecyclePlanValues) =>
      unwrapForm(await actions.lifecyclePlan.install(projectId, values), ["items", "productName", "appUrl", "billingUrl"]),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.templates.lists() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.all });
      return queryClient.invalidateQueries({ queryKey: queryKeys.workflows.lists() });
    },
  });
}
