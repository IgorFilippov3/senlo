"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Campaign } from "@senlo/core";
import type { FormValues, NewEmailValues } from "./actions";
import { useSenloActions } from "./provider";
import { queryKeys } from "./query-keys";
import { unwrap, unwrapForm } from "./result";

/** The workspace's triggers; `refetchOnFocus` where they are edited in another browser tab. */
export function useProjectCampaigns(projectId: number, options?: { refetchOnFocus?: boolean }) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.campaigns.byProject(projectId),
    queryFn: async () => unwrap(await actions.campaigns.listForProject(projectId)),
    enabled: !!projectId,
    ...(options?.refetchOnFocus ? { refetchOnWindowFocus: "always" as const } : {}),
  });
}

export function useCampaignEvents(
  campaignId: number,
  params: { page: number; pageSize: number; type?: string; search?: string },
) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.campaigns.events(campaignId, params),
    queryFn: async () => unwrap(await actions.campaigns.events(campaignId, params)),
  });
}

export function useCampaignTimeSeries(
  campaignId: number,
  options: { days: number; interval: "hour" | "day" },
) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.campaigns.timeSeries(campaignId, options),
    queryFn: async () => unwrap(await actions.campaigns.timeSeries(campaignId, options)),
  });
}

export function useCampaignLinkStats(campaignId: number) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.campaigns.links(campaignId),
    queryFn: async () => unwrap(await actions.campaigns.linkStats(campaignId)),
  });
}

/** Creates a trigger; a validation failure rejects with the message to show. */
export function useCreateTriggeredCampaign() {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (values: FormValues): Promise<Campaign> =>
      unwrapForm(await actions.campaigns.createTriggered(values), [
        "name",
        "projectId",
        "templateId",
        "fromEmail",
      ]),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.lists() }),
  });
}

/** What the "New email" form starts with. Read each time it opens: a domain may have been verified since. */
export function useEmailDefaults(projectId: number) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.campaigns.emailDefaults(projectId),
    queryFn: async () => unwrap(await actions.campaigns.emailDefaults(projectId)),
    enabled: !!projectId,
    gcTime: 0,
  });
}

/** An empty email (template and trigger); it is in the workspace's list at once. Not retried: a lost answer would make two. */
export function useCreateEmail(projectId: number) {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (values: NewEmailValues): Promise<Campaign> =>
      unwrapForm(await actions.campaigns.createEmail(projectId, values), ["name", "subject", "fromName", "fromEmail"]),
    retry: false,
    onSuccess: (created) => {
      queryClient.setQueryData<Campaign[]>(queryKeys.campaigns.byProject(projectId), (old) => (old ? [created, ...old] : old));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.lists() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.templates.lists() });
    },
  });
}

/** Updates a trigger; a validation failure rejects with the message to show. */
export function useUpdateTriggeredCampaign(campaignId: number) {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (values: FormValues): Promise<Campaign> =>
      unwrapForm(await actions.campaigns.updateTriggered(campaignId, values), [
        "name",
        "fromEmail",
        "variablesSchema",
      ]),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.all }),
  });
}

export function useDeleteCampaign() {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (campaignId: number) => {
      unwrap(await actions.campaigns.delete(campaignId));
      return campaignId;
    },
    onSuccess: (campaignId) => {
      queryClient.removeQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.lists() }),
  });
}
