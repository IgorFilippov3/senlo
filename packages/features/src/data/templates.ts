"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreateTemplateValues } from "../templates/CreateTemplateDialog";
import { useSenloActions } from "./provider";
import { queryKeys } from "./query-keys";
import { unwrap } from "./result";

export function useProjectTemplates(projectId: number) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.templates.byProject(projectId),
    queryFn: async () => unwrap(await actions.templates.list(projectId)),
    enabled: !!projectId,
  });
}

/**
 * How a template looks, or with `sample` how one recipient sees it. Read
 * again when the user comes back to the tab: it is edited in another one.
 */
export function useTemplatePreview(templateId: number, sample?: Record<string, unknown>) {
  const actions = useSenloActions();
  return useQuery({
    queryKey: queryKeys.templates.preview(templateId, sample),
    queryFn: async () => unwrap(await actions.templates.preview(templateId, sample)),
    enabled: !!templateId,
    refetchOnWindowFocus: "always",
  });
}

/** Sends the saved template to the signed-in user's own address. */
export function useSendTemplateToMe() {
  const actions = useSenloActions();
  return useMutation({
    mutationFn: async ({ templateId, sample }: { templateId: number; sample?: Record<string, unknown> }) =>
      unwrap(await actions.templates.sendToMe(templateId, sample)),
    // An answer that never came may still be an email that did.
    retry: false,
  });
}

export function useCreateTemplate() {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ projectId, values }: { projectId: number; values: CreateTemplateValues }) =>
      unwrap(await actions.templates.create(projectId, values)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.templates.lists() }),
  });
}

export function useDeleteTemplate() {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ projectId, templateId }: { projectId: number; templateId: number }) =>
      unwrap(await actions.templates.delete(projectId, templateId)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.templates.lists() }),
  });
}

/**
 * A Mandrill account's templates for the import screen. A mutation, not a
 * query: the API key must not become part of a cached query key.
 */
export function useMandrillTemplates() {
  const actions = useSenloActions();
  return useMutation({
    mutationFn: async ({ projectId, apiKey }: { projectId: number; apiKey: string }) =>
      unwrap(await actions.templates.mandrillList(projectId, apiKey)),
  });
}

/** Imports the picked Mandrill templates as HTML templates of the workspace. */
export function useImportMandrillTemplates() {
  const actions = useSenloActions();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      projectId,
      apiKey,
      slugs,
      createTriggers,
      importRejects,
    }: {
      projectId: number;
      apiKey: string;
      slugs: string[];
      createTriggers: boolean;
      importRejects: boolean;
    }) => unwrap(await actions.templates.mandrillImport(projectId, apiKey, slugs, { createTriggers, importRejects })),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.templates.lists() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.suppressions.all });
    },
  });
}
