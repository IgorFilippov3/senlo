"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PublicEmailProvider } from "@senlo/core";
import type { EmailProviderValues } from "../providers/EmailProviderDialog";
import { useSenloActions } from "./provider";
import { queryKeys } from "./query-keys";
import { unwrap, unwrapForm } from "./result";

/** Form fields in the order the provider dialog shows them. */
const PROVIDER_FIELDS = [
  "name",
  "type",
  "apiKey",
  "apiSecret",
  "accountId",
  "webhookSecret",
  "domain",
  "region",
  "accessKeyId",
  "secretAccessKey",
  "configurationSet",
  "serverToken",
  "host",
  "port",
  "encryption",
  "username",
  "password",
];

// Email providers

export function useProviders() {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.emailProviders.list(),
    queryFn: async () => unwrap(await actions.emailProviders.list()),
  });
}

function useInvalidate(queryKey: readonly unknown[]) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey });
}

/** Rejects with the message to show when the form does not validate. */
export function useCreateProvider() {
  const actions = useSenloActions();
  const invalidate = useProviderAndWorkspaces();
  return useMutation({
    mutationFn: async (values: EmailProviderValues) =>
      unwrapForm(await actions.emailProviders.create(values), PROVIDER_FIELDS),
    onSettled: invalidate,
  });
}

/** A provider change can also change which workspaces use it ("Use in workspaces", delete with a replacement). */
function useProviderAndWorkspaces() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.emailProviders.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.all }),
    ]);
}

/** Rejects with the message to show when the form does not validate. */
export function useUpdateProvider() {
  const actions = useSenloActions();
  const invalidate = useProviderAndWorkspaces();
  return useMutation({
    mutationFn: async ({ id, values }: { id: number; values: EmailProviderValues }) =>
      unwrapForm(await actions.emailProviders.update(id, values), PROVIDER_FIELDS),
    onSettled: invalidate,
  });
}

export function useDeleteProvider() {
  const actions = useSenloActions();
  const invalidate = useProviderAndWorkspaces();
  return useMutation({
    mutationFn: async ({ providerId, replacementId }: { providerId: number; replacementId?: number | null }) => {
      unwrap(await actions.emailProviders.delete(providerId, { replacementId }));
      return providerId;
    },
    onSettled: invalidate,
  });
}

