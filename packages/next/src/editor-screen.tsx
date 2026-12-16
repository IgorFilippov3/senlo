// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useCallback, useMemo } from "react";
import {
  EditorLayout,
  HtmlTemplateEditor,
  type EditorLayoutProps,
  type EditorNavigationTarget,
} from "@senlo/editor";
import { useSenloNavigation, useSenloSendingMode, type ActionTransport } from "@senlo/features";
import { createEditorActions } from "./editor-actions";

type HostCallbacks =
  | "onNavigate"
  | "uploadImage"
  | "onSave"
  | "onSendTest"
  | "onListSavedRows"
  | "onSaveRow"
  | "onDeleteSavedRow"
  | "listVersions"
  | "getVersion";

/** Where the editor's one non-action call goes; self-hosted's route by default. */
export interface EditorEndpoints {
  upload: string;
}

const DEFAULT_ENDPOINTS: EditorEndpoints = { upload: "/api/upload" };

export interface EditorScreenProps extends Omit<EditorLayoutProps, HostCallbacks> {
  projectId: number;
  /** Set when the editor was opened from a trigger, so Back returns there. */
  campaignId: number | null;
  /**
   * An HTML template's code (IHO-7): the page opens the HTML editor instead
   * of the visual one, which would see an empty design. `null` or unset for
   * a designed template.
   */
  html?: string | null;
  /** The host's action transport (its `senloAction` Server Action): save, test send, saved rows. */
  call: ActionTransport;
  endpoints?: Partial<EditorEndpoints>;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function errorMessage(data: Record<string, unknown>, fallback: string): string {
  return typeof data.error === "string" && data.error ? data.error : fallback;
}

/**
 * The editor wired to a host: its server calls through the action
 * transport, image upload through the host's route (`createSenloRoutes`
 * serves it), Back and the settings links through the navigation port. Needs a navigation provider above it. Its own entry
 * (`@senlo/next/editor`), so the editor stays out of the bundle of every
 * page that only needs `@senlo/next/client`.
 */
export function EditorScreen({ projectId, campaignId, call, endpoints, html, ...props }: EditorScreenProps) {
  const { paths, push } = useSenloNavigation();
  const hostedSending = !useSenloSendingMode().customProviders;
  const serverActions = useMemo(() => createEditorActions(call), [call]);
  const upload = endpoints?.upload ?? DEFAULT_ENDPOINTS.upload;

  const onNavigate = useCallback(
    (target: EditorNavigationTarget) => {
      if (target === "email-settings") push(paths.settings(projectId));
      else if (target === "providers") push(paths.providers());
      else if (target === "domains") push(paths.domains());
      else if (campaignId) push(paths.trigger(projectId, campaignId));
      else push(paths.templates(projectId));
    },
    [push, paths, projectId, campaignId],
  );

  const uploadImage = useCallback(
    async (file: File) => {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch(upload, { method: "POST", body });
      const data = await readJson(response);
      if (!response.ok || typeof data.url !== "string") {
        throw new Error(errorMessage(data, "Failed to upload image"));
      }
      return data.url;
    },
    [upload],
  );

  const { onSaveHtml, onSendTestHtml, ...editorActions } = serverActions;

  if (typeof html === "string") {
    return (
      <HtmlTemplateEditor
        templateId={props.templateId}
        initialHtml={html}
        templateName={props.templateName}
        templateSubject={props.templateSubject}
        templateLocale={props.templateLocale}
        templatePreheader={props.templatePreheader}
        baseUrl={props.baseUrl}
        sendingSetup={props.sendingSetup}
        hostedSending={hostedSending}
        previewData={props.previewData}
        onNavigate={onNavigate}
        onSave={onSaveHtml}
        onSendTest={onSendTestHtml}
        listVersions={editorActions.listVersions}
        getVersion={editorActions.getVersion}
      />
    );
  }

  return (
    <EditorLayout
      {...props}
      {...editorActions}
      hostedSending={hostedSending}
      onNavigate={onNavigate}
      uploadImage={uploadImage}
    />
  );
}
