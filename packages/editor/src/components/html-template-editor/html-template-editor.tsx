// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import { useCallback, useEffect, useMemo, useState, type FC } from "react";
import { ArrowLeft, History, LayoutTemplate, Save, Send, Settings2 } from "lucide-react";
import type { EmailTemplateVersion } from "@senlo/core";
import { replaceMergeTags } from "@senlo/core";
import { Button, Dialog, FormField, Input } from "@senlo/ui";
import headerStyles from "../editor-header/editor-header.module.css";
import styles from "./html-template-editor.module.css";
import { EditorHostProvider, type EditorHost } from "../../host";
import { useEditorStore } from "../../state/editor.store";
import { useLeaveEditor } from "../../hooks/use-leave-editor";
import { useUnsavedChanges } from "../../hooks/use-unsaved-changes";
import { buildPreviewData } from "../../hooks/use-preview-data";
import { TestSendModal } from "../test-send-modal/test-send-modal";
import { HistoryModal } from "../history-modal/history-modal";
import { ConvertToDesignDialog } from "./convert-dialog";
import type { TestSendResult } from "../../types/test-send";

export interface HtmlTemplateMetadata {
  name: string;
  subject: string;
  locale?: string;
  preheader?: string | null;
}

export interface HtmlTemplateEditorProps
  extends Pick<EditorHost, "baseUrl" | "sendingSetup" | "hostedSending" | "onNavigate" | "previewData" | "listVersions" | "getVersion"> {
  templateId: number;
  /** The template's stored HTML. */
  initialHtml: string;
  templateName: string;
  templateSubject: string;
  templateLocale?: string;
  templatePreheader?: string | null;
  onSave?: (id: number, html: string, metadata: HtmlTemplateMetadata) => Promise<{ success: boolean; error?: string } | void>;
  onSendTest?: (id: number, targetEmail: string, fromEmail: string, html: string, subject: string) => Promise<TestSendResult>;
}

/** How long the preview waits after the last keystroke before it redraws. */
const PREVIEW_DELAY_MS = 300;

/**
 * The editor of an HTML template (IHO-7): a template that is code, such as
 * one imported from Mandrill, with no design behind it. The code on the
 * left, the email on the right with the sample values the visual editor's
 * preview uses; tags without a sample value stay as written. The visual
 * editor cannot open such a template: it would see an empty design and its
 * save would replace the code.
 */
export const HtmlTemplateEditor: FC<HtmlTemplateEditorProps> = ({
  templateId,
  initialHtml,
  templateName,
  templateSubject,
  templateLocale = "en",
  templatePreheader = "",
  onSave,
  onSendTest,
  baseUrl,
  sendingSetup,
  hostedSending,
  onNavigate,
  previewData,
  listVersions,
  getVersion,
}) => {
  const host = useMemo<EditorHost>(
    () => ({ baseUrl, sendingSetup, hostedSending, onNavigate, previewData, listVersions, getVersion }),
    [baseUrl, sendingSetup, hostedSending, onNavigate, previewData, listVersions, getVersion],
  );
  return (
    <EditorHostProvider value={host}>
      <HtmlTemplateWorkspace
        templateId={templateId}
        initialHtml={initialHtml}
        templateName={templateName}
        templateSubject={templateSubject}
        templateLocale={templateLocale}
        templatePreheader={templatePreheader ?? ""}
        onSave={onSave}
        onSendTest={onSendTest}
        previewData={previewData}
        hasHistory={Boolean(listVersions && getVersion)}
      />
    </EditorHostProvider>
  );
};

interface WorkspaceProps
  extends Required<Pick<HtmlTemplateEditorProps, "templateId" | "initialHtml" | "templateName" | "templateSubject" | "templateLocale">> {
  templatePreheader: string;
  onSave: HtmlTemplateEditorProps["onSave"];
  onSendTest: HtmlTemplateEditorProps["onSendTest"];
  previewData: HtmlTemplateEditorProps["previewData"];
  hasHistory: boolean;
}

const HtmlTemplateWorkspace: FC<WorkspaceProps> = ({
  templateId,
  initialHtml,
  templateName,
  templateSubject,
  templateLocale,
  templatePreheader,
  onSave,
  onSendTest,
  previewData,
  hasHistory,
}) => {
  // The editor store only carries `isDirty` here: the leave confirmation
  // and the unload guard read it from there.
  const isDirty = useEditorStore((s) => s.isDirty);
  const setDirty = useEditorStore((s) => s.setDirty);
  const resetEditor = useEditorStore((s) => s.resetEditor);
  const leave = useLeaveEditor();
  useUnsavedChanges();

  // Loaded from props once per template, like the visual editor: a save
  // re-renders the page with fresh props, which must not reset the code.
  const [html, setHtml] = useState(initialHtml);
  const [meta, setMeta] = useState<Required<HtmlTemplateMetadata>>({
    name: templateName,
    subject: templateSubject,
    locale: templateLocale,
    preheader: templatePreheader,
  });
  const [previewHtml, setPreviewHtml] = useState(initialHtml);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isInfoOpen, setIsInfoOpen] = useState(false);
  const [isTestOpen, setIsTestOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isConvertOpen, setIsConvertOpen] = useState(false);
  const [draft, setDraft] = useState(meta);

  useEffect(() => {
    setHtml(initialHtml);
    setPreviewHtml(initialHtml);
    setDirty(false);
    // Only a different template reloads the code.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId]);

  useEffect(() => () => resetEditor(), [resetEditor]);

  useEffect(() => {
    const timer = setTimeout(() => setPreviewHtml(html), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [html]);

  const sample = useMemo(() => buildPreviewData(null, previewData), [previewData]);
  const previewDoc = useMemo(() => replaceMergeTags(previewHtml, sample), [previewHtml, sample]);

  const handleSave = useCallback(async () => {
    if (!onSave || isSaving) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      const result = await onSave(templateId, html, meta);
      if (result && result.success === false) {
        setSaveError(result.error || "Could not save the template. Your changes are still here.");
        return;
      }
      setDirty(false);
    } catch {
      setSaveError("Could not save the template. Your changes are still here.");
    } finally {
      setIsSaving(false);
    }
  }, [onSave, isSaving, templateId, html, meta, setDirty]);

  // Cmd/Ctrl+S saves, as in the visual editor.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleSave]);

  const sendTest = useCallback(
    (targetEmail: string, fromEmail: string): Promise<TestSendResult> =>
      onSendTest
        ? onSendTest(templateId, targetEmail, fromEmail, html, meta.subject)
        : Promise.resolve({ success: false, error: "Test sends are not available here." }),
    [onSendTest, templateId, html, meta.subject],
  );

  // A restored version is unsaved changes, as in the visual editor: Save makes it the newest version.
  const restoreVersion = useCallback(
    (version: EmailTemplateVersion) => {
      if (version.html === null) return;
      setHtml(version.html);
      setPreviewHtml(version.html);
      setMeta((m) => ({ ...m, subject: version.subject, preheader: version.preheader ?? "" }));
      setDirty(true);
    },
    [setDirty],
  );

  const applyInfo = (event: React.FormEvent) => {
    event.preventDefault();
    setMeta(draft);
    setDirty(true);
    setIsInfoOpen(false);
  };

  return (
    <div className="senlo-editor-container">
      <header className={headerStyles.header}>
        <div className={headerStyles.content}>
          {leave && (
            <button className={headerStyles.backButton} onClick={() => leave("back")} title="Go back">
              <ArrowLeft size={22} />
            </button>
          )}

          <h1 className={headerStyles.title}>
            <strong>{meta.name || "Untitled Template"}</strong>
            {isDirty && (
              <span className={headerStyles.dirtyMarker} title="Unsaved changes">
                *
              </span>
            )}
            <span className={styles.badge}>HTML</span>
          </h1>

          {saveError && (
            <p className={headerStyles.saveError} role="alert">
              {saveError}
            </p>
          )}

          <div className={headerStyles.actions}>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setDraft(meta);
                setIsInfoOpen(true);
              }}
              title="Template Settings"
            >
              <Settings2 size={16} />
              <span>Info</span>
            </Button>
            <div className={headerStyles.separator} />
            <Button variant="primary" size="sm" onClick={() => void handleSave()} disabled={isSaving || !onSave}>
              <Save size={16} />
              <span>{isSaving ? "Saving..." : "Save"}</span>
            </Button>
            <Button variant="outline" size="sm" onClick={() => setIsTestOpen(true)} title="Send Test Email" disabled={!onSendTest}>
              <Send size={16} />
              <span>Test</span>
            </Button>
            <div className={headerStyles.separator} />
            <Button variant="outline" size="sm" onClick={() => setIsConvertOpen(true)} title="Have your AI agent rebuild it as a design">
              <LayoutTemplate size={16} />
              <span>Convert to visual editor</span>
            </Button>
            {hasHistory && (
              <Button variant="outline" size="sm" onClick={() => setIsHistoryOpen(true)} title="Version history">
                <History size={16} />
                <span>History</span>
              </Button>
            )}
          </div>
        </div>
      </header>

      <p className={styles.notice}>
        This template is HTML code, for example imported from another service. Edit the code; merge tags such as{" "}
        <code>{"{{first_name}}"}</code> are filled in when it is sent. To edit it visually, use Convert to visual editor.
      </p>

      <div className={styles.body}>
        <section className={styles.pane} aria-label="HTML code">
          <div className={styles.paneHeader}>
            <span>HTML</span>
            <span>{html.length.toLocaleString("en-US")} characters</span>
          </div>
          <textarea
            className={styles.code}
            value={html}
            spellCheck={false}
            aria-label="Template HTML"
            onChange={(event) => {
              setHtml(event.target.value);
              if (!isDirty) setDirty(true);
            }}
          />
        </section>
        <section className={styles.pane} aria-label="Preview">
          <div className={styles.paneHeader}>
            <span>Preview</span>
            <span>Tags without a sample value are shown as written</span>
          </div>
          {/* No scripts, no same-origin access: the code is the user's, shown as an email client would. */}
          <iframe className={styles.preview} title="Email preview" sandbox="" srcDoc={previewDoc} />
        </section>
      </div>

      <TestSendModal isOpen={isTestOpen} onClose={() => setIsTestOpen(false)} send={sendTest} />

      <ConvertToDesignDialog
        isOpen={isConvertOpen}
        onClose={() => setIsConvertOpen(false)}
        templateId={templateId}
        templateName={meta.name}
      />

      <HistoryModal
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        templateId={templateId}
        onRestore={restoreVersion}
        format="html"
        isDirty={isDirty}
      />

      <Dialog
        isOpen={isInfoOpen}
        onClose={() => setIsInfoOpen(false)}
        disableAnimation={true}
        title="Template Info"
        description="The template name and email subject line. Saved with the template."
      >
        <form onSubmit={applyInfo} className="space-y-4">
          <FormField label="Template Name" required hint="Internal name for this template">
            <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required />
          </FormField>
          <FormField label="Email Subject" required hint="The subject line recipients will see">
            <Input value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} required />
          </FormField>
          <FormField label="Preview Text" hint="Shown next to the subject line in the inbox.">
            <Input
              value={draft.preheader ?? ""}
              onChange={(e) => setDraft({ ...draft, preheader: e.target.value })}
              maxLength={150}
            />
          </FormField>
          <FormField label="Locale" required hint="Template language (e.g. en, ru, es)">
            <Input value={draft.locale} onChange={(e) => setDraft({ ...draft, locale: e.target.value })} required />
          </FormField>
          <div className="flex justify-end gap-3 mt-6">
            <Button variant="secondary" type="button" onClick={() => setIsInfoOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Apply</Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
};
