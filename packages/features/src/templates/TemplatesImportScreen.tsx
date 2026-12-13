// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useMemo, useState } from "react";
import { ArrowLeft, Ban, Check, CheckCircle2, Copy, Download, KeyRound, TriangleAlert } from "lucide-react";
import type { MandrillImportReport, MandrillTemplateSummary } from "@senlo/core";
import { Badge, Button, Card, FormField, Input, PageHeader } from "@senlo/ui";
import { useImportMandrillTemplates, useMandrillTemplates } from "../data";
import { useSenloNavigation } from "../layout/navigation-context";
import { useCurrentWorkspace } from "../workspaces/WorkspaceScope";

/**
 * Templates from Mandrill (Mailchimp Transactional) into the workspace as
 * HTML templates (IHO-11): the API key, then the templates to bring, then
 * what came in and what needs a look. The key lives in this screen's state
 * only: it goes with each call and is never stored.
 */
export function TemplatesImportScreen() {
  const workspace = useCurrentWorkspace();
  const { paths, renderLink } = useSenloNavigation();
  const list = useMandrillTemplates();
  const importer = useImportMandrillTemplates();

  const [apiKey, setApiKey] = useState("");
  const [templates, setTemplates] = useState<MandrillTemplateSummary[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [report, setReport] = useState<MandrillImportReport | null>(null);
  const [createTriggers, setCreateTriggers] = useState(true);
  const [importRejects, setImportRejects] = useState(true);

  const importable = useMemo(() => (templates ?? []).filter((t) => !t.blocked), [templates]);

  const load = async (event: React.FormEvent) => {
    event.preventDefault();
    setReport(null);
    try {
      const found = await list.mutateAsync({ projectId: workspace.id, apiKey });
      setTemplates(found);
      setPicked(new Set(found.filter((t) => !t.blocked).map((t) => t.slug)));
    } catch {
      setTemplates(null);
    }
  };

  const runImport = async () => {
    try {
      const result = await importer.mutateAsync({ projectId: workspace.id, apiKey, slugs: [...picked], createTriggers, importRejects });
      setReport(result);
      // Nothing more to ask Mandrill: the key leaves the screen.
      setApiKey("");
      setTemplates(null);
    } catch {
      // The message is shown from the mutation's error.
    }
  };

  const toggle = (slug: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });

  const back = renderLink(
    paths.templates(workspace.id),
    <>
      <ArrowLeft size={16} /> Templates
    </>,
    "inline-flex items-center gap-1.5 text-sm text-zinc-500 hover:text-zinc-900",
  );

  return (
    <main className="max-w-5xl mx-auto py-10 px-8 space-y-8">
      {back}
      <PageHeader
        title="Import templates"
        description="Bring your Mandrill (Mailchimp Transactional) templates into this workspace. Each becomes an HTML template you can edit as code and send from a trigger."
      />

      {report ? (
        <ImportReport
          report={report}
          renderEditorLink={(id, name) => renderLink(paths.editor(id), name, "font-medium text-zinc-900 hover:underline")}
          renderTriggerLink={(id) => renderLink(paths.trigger(workspace.id, id), `Trigger ${id}`, "text-xs font-medium text-zinc-700 hover:underline")}
        />
      ) : (
        <>
          <Card className="p-6 space-y-4">
            <h2 className="font-semibold flex items-center gap-2 text-zinc-900">
              <KeyRound size={18} className="text-zinc-500" />
              Mandrill API key
            </h2>
            <form onSubmit={load} className="flex flex-col gap-4 sm:flex-row sm:items-end">
              <FormField
                label="API key"
                className="flex-1"
                hint="Not in the main Mailchimp app: open mandrillapp.com (or Transactional, then Launch App), then Settings, SMTP & API Info, and add a key. Senlo uses it for this import only and does not store it."
              >
                <Input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="md-…"
                  required
                />
              </FormField>
              <Button type="submit" disabled={list.isPending || !apiKey.trim()}>
                {list.isPending ? "Loading…" : templates ? "Load again" : "Load templates"}
              </Button>
            </form>
            {list.error && (
              <p className="text-sm text-red-600" role="alert">
                {list.error.message}
              </p>
            )}
          </Card>

          {templates && (
            <Card className="p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-semibold text-zinc-900">
                  {templates.length === 0 ? "No templates in this account" : `${templates.length} templates in Mandrill`}
                </h2>
                {importable.length > 0 && (
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      className="text-sm text-zinc-500 hover:text-zinc-900"
                      onClick={() =>
                        setPicked(picked.size === importable.length ? new Set() : new Set(importable.map((t) => t.slug)))
                      }
                    >
                      {picked.size === importable.length ? "Select none" : "Select all"}
                    </button>
                    <Button onClick={() => void runImport()} disabled={importer.isPending || picked.size === 0}>
                      <Download size={16} />
                      {importer.isPending ? "Importing…" : `Import ${picked.size} ${picked.size === 1 ? "template" : "templates"}`}
                    </Button>
                  </div>
                )}
              </div>
              {importable.length > 0 && (
                <label className="flex items-start gap-2 text-sm text-zinc-700">
                  <input type="checkbox" className="mt-0.5" checked={createTriggers} onChange={(e) => setCreateTriggers(e.target.checked)} />
                  <span>
                    Also create a trigger for each template, so it can be sent right away. Each gets Mandrill&apos;s sender and its
                    variables; your code then calls the trigger instead of the Mandrill template.
                  </span>
                </label>
              )}
              {importable.length > 0 && (
                <label className="flex items-start gap-2 text-sm text-zinc-700">
                  <input type="checkbox" className="mt-0.5" checked={importRejects} onChange={(e) => setImportRejects(e.target.checked)} />
                  <span>
                    Also import Mandrill&apos;s rejection list: hard bounces, spam complaints and unsubscribes join this workspace&apos;s
                    suppression list, so your new provider never mails them. Soft bounces and manual entries stay behind.
                  </span>
                </label>
              )}
              {importer.error && (
                <p className="text-sm text-red-600" role="alert">
                  {importer.error.message}
                </p>
              )}
              <ul className="divide-y divide-zinc-200 border border-zinc-200 rounded-lg">
                {templates.map((t) => (
                  <li key={t.slug} className="flex gap-3 p-3">
                    <input
                      type="checkbox"
                      className="mt-1"
                      aria-label={`Import ${t.name}`}
                      checked={picked.has(t.slug)}
                      disabled={!!t.blocked}
                      onChange={() => toggle(t.slug)}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-zinc-900">{t.name}</span>
                        {!t.published && <Badge variant="secondary">Draft only</Badge>}
                        {t.review.length > 0 && <Badge variant="warning">Needs a check</Badge>}
                        {t.blocked && <Badge variant="error">Cannot import</Badge>}
                      </div>
                      <p className="text-sm text-zinc-500 truncate">{t.subject || "No subject"}</p>
                      {t.blocked && <p className="text-sm text-red-600">{t.blocked}</p>}
                      {t.review.map((r) => (
                        <p key={r} className="text-xs text-amber-700">
                          {r}
                        </p>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </main>
  );
}

/**
 * Mandrill slug to trigger id: what the sending code needs to swap
 * `template_name` for Senlo's `id`, for the triggers the import made.
 */
export function triggerMap(report: MandrillImportReport): Record<string, number> {
  return Object.fromEntries(report.imported.filter((t) => t.triggerId !== null).map((t) => [t.slug, t.triggerId as number]));
}

function ImportReport({
  report,
  renderEditorLink,
  renderTriggerLink,
}: {
  report: MandrillImportReport;
  renderEditorLink: (templateId: number, name: string) => React.ReactNode;
  renderTriggerLink: (triggerId: number) => React.ReactNode;
}) {
  const needsCheck = report.imported.filter((t) => t.review.length > 0).length;
  const map = triggerMap(report);
  const triggers = Object.keys(map).length;
  const [copied, setCopied] = useState(false);
  const copyMap = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(map, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard: the map is shown below as well.
    }
  };
  return (
    <Card className="p-6 space-y-5">
      <div className="space-y-1">
        <h2 className="font-semibold flex items-center gap-2 text-zinc-900">
          <CheckCircle2 size={18} className="text-emerald-600" />
          Imported {report.imported.length} {report.imported.length === 1 ? "template" : "templates"}
          {needsCheck > 0 && `, ${needsCheck} ${needsCheck === 1 ? "needs" : "need"} a check`}
        </h2>
        <p className="text-sm text-zinc-500">
          Merge tags became Senlo&apos;s: <code>*|FNAME|*</code> is now <code>{"{{FNAME}}"}</code>, so your code sends the same names in{" "}
          <code>data</code>.{" "}
          {triggers > 0
            ? "Each template got a trigger: in your code, send to the trigger's id where you sent the Mandrill template's name."
            : "To send a template, create a trigger for it; Mandrill's sender goes on the trigger."}
        </p>
      </div>

      {triggers > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-zinc-900">Mandrill template name → Senlo trigger id</h3>
            <Button variant="outline" size="sm" onClick={() => void copyMap()}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? "Copied" : "Copy as JSON"}
            </Button>
          </div>
          <pre className="max-h-48 overflow-auto rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-700">
            {JSON.stringify(map, null, 2)}
          </pre>
        </div>
      )}

      {report.imported.length > 0 && (
        <ul className="divide-y divide-zinc-200 border border-zinc-200 rounded-lg">
          {report.imported.map((t) => (
            <li key={t.templateId} className="p-3 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {renderEditorLink(t.templateId, t.name)}
                {t.triggerId !== null && renderTriggerLink(t.triggerId)}
                {t.review.length > 0 && <Badge variant="warning">Needs a check</Badge>}
              </div>
              {t.triggerError && <p className="text-xs text-red-600">{t.triggerError}</p>}
              <p className="text-xs text-zinc-500">
                Variables: {t.variables.length ? t.variables.join(", ") : "none"}
                {t.fromEmail && ` · Sender in Mandrill: ${t.fromName ? `${t.fromName} <${t.fromEmail}>` : t.fromEmail}`}
              </p>
              {t.review.map((r) => (
                <p key={r} className="text-xs text-amber-700">
                  {r}
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}

      {report.rejects && (
        <div className="space-y-1">
          <h3 className="text-sm font-semibold flex items-center gap-2 text-zinc-900">
            <Ban size={16} className="text-zinc-500" />
            Rejection list
          </h3>
          <p className="text-sm text-zinc-500">
            {report.rejects.added} {report.rejects.added === 1 ? "address" : "addresses"} added to the suppression list
            {report.rejects.alreadySuppressed > 0 && `, ${report.rejects.alreadySuppressed} already on it`}
            {report.rejects.skipped > 0 && `, ${report.rejects.skipped} not carried over (soft bounces, manual entries, repeats)`}.
          </p>
          {report.rejects.truncated && (
            <p className="text-sm text-amber-700">
              Mandrill gives at most 1,000 rejects through its API, so this list may be missing some. The rest join the suppression list on
              their own when your new provider reports them as bounces or complaints.
            </p>
          )}
        </div>
      )}

      {report.skipped.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm font-semibold flex items-center gap-2 text-zinc-900">
            <TriangleAlert size={16} className="text-amber-600" />
            Not imported
          </h3>
          {report.skipped.map((s) => (
            <p key={s.slug} className="text-sm text-zinc-500">
              {s.slug}: {s.reason}
            </p>
          ))}
        </div>
      )}
    </Card>
  );
}
