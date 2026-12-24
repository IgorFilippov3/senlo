// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { IntegrationProvider } from "@senlo/core";
import { useSenloActions } from "./provider";
import { queryKeys } from "./query-keys";
import { unwrap, unwrapForm } from "./result";

const FORM_FIELDS = ["apiKey"] as const;

/** The services the workspace connected. Read again on every visit: their webhooks come outside this page. */
export function useIntegrations(projectId: number) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.integrations.byProject(projectId),
    queryFn: async () => unwrap(await actions.integrations.list(projectId)),
    enabled: !!projectId,
    staleTime: 0,
    // An import shows how far it got.
    refetchInterval: (query) => (query.state.data?.some((i) => i.customerImport?.status === "running") ? 3000 : false),
  });
}

/**
 * Whether an import of customers is running. While it is, the lists of
 * contacts and segments on the page are read again as it moves on, and once
 * more when it ends.
 */
export function useImportProgress(projectId: number): boolean {
  const queryClient = useQueryClient();
  const { data } = useIntegrations(projectId);
  const progress = data && JSON.stringify(data.map(({ id, customerImport }) => [id, customerImport?.status, customerImport?.contacts]));
  const seen = useRef(progress);
  useEffect(() => {
    if (progress === seen.current) return;
    const isFirst = seen.current === undefined;
    seen.current = progress;
    if (isFirst) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.contacts.all });
    void queryClient.invalidateQueries({ queryKey: queryKeys.segments.all });
  }, [progress, queryClient]);
  return data?.some((i) => i.customerImport?.status === "running") ?? false;
}

/** Imports the service's customers again. */
export function useImportCustomers(projectId: number, provider: IntegrationProvider) {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => unwrap(await actions.integrations.import(projectId, provider)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.integrations.byProject(projectId), exact: true }),
  });
}

/** The latest webhooks of a connected service. */
export function useIntegrationWebhooks(projectId: number, provider: IntegrationProvider) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.integrations.webhooks(projectId, provider),
    queryFn: async () => unwrap(await actions.integrations.recentWebhooks(projectId, provider)),
    staleTime: 0,
  });
}

/** Connects a service, or connects it anew with another key. */
export function useConnectIntegration(projectId: number, provider: IntegrationProvider) {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (values: { apiKey: string }) =>
      unwrapForm(await actions.integrations.connect(projectId, provider, values), FORM_FIELDS),
    onSuccess: () => {
      // Its events are described now: the Events page and the builder offer them.
      void queryClient.invalidateQueries({ queryKey: queryKeys.events.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workflows.allFieldSuggestions() });
      return queryClient.invalidateQueries({ queryKey: queryKeys.integrations.all });
    },
  });
}

export function useDisconnectIntegration(projectId: number, provider: IntegrationProvider) {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => unwrap(await actions.integrations.disconnect(projectId, provider)),
    onSuccess: () => {
      // The list alone: the webhooks of a service that is gone are a 404.
      return queryClient.invalidateQueries({ queryKey: queryKeys.integrations.byProject(projectId), exact: true });
    },
  });
}
