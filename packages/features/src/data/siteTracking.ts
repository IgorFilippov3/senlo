// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SiteTrackingView } from "@senlo/core";
import { useSenloActions } from "./provider";
import { queryKeys } from "./query-keys";
import { unwrap, unwrapForm } from "./result";

const FORM_FIELDS = ["domains"] as const;

/**
 * The website tracking settings. Until the script has sent its first page
 * view, read again every few seconds: the install screen waits for it.
 */
export function useSiteTracking(projectId: number) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.siteTracking.byProject(projectId),
    queryFn: async () => unwrap(await actions.siteTracking.get(projectId)),
    enabled: !!projectId,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data && query.state.data.domains.length > 0 && !query.state.data.firstViewAt ? 5000 : false),
  });
}

function useSaved(projectId: number) {
  const queryClient = useQueryClient();
  return (view: SiteTrackingView) => queryClient.setQueryData(queryKeys.siteTracking.byProject(projectId), view);
}

export function useSetSiteDomains(projectId: number) {
  const actions = useSenloActions();
  const saved = useSaved(projectId);
  return useMutation({
    mutationFn: async (domains: string[]) => unwrapForm(await actions.siteTracking.setDomains(projectId, { domains }), FORM_FIELDS),
    onSuccess: saved,
  });
}

export function useRotateSiteKey(projectId: number) {
  const actions = useSenloActions();
  const saved = useSaved(projectId);
  return useMutation({ mutationFn: async () => unwrap(await actions.siteTracking.rotateKey(projectId)), onSuccess: saved });
}

export function useRotateIdentitySecret(projectId: number) {
  const actions = useSenloActions();
  const saved = useSaved(projectId);
  return useMutation({ mutationFn: async () => unwrap(await actions.siteTracking.rotateIdentitySecret(projectId)), onSuccess: saved });
}
