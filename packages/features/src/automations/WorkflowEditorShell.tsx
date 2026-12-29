"use client";

import React from "react";
import type { WorkflowStatus } from "@senlo/core";
import { Button, Badge } from "@senlo/ui";
import { Save, Play, Pause, ChevronLeft, AlertCircle, Settings2, History, FlaskConical, Download } from "lucide-react";
import { GoLiveErrorsDialog } from "./WorkflowDialogs";

export interface WorkflowEditorShellProps {
  name: string;
  status: WorkflowStatus;
  onBack: () => void;
  /** Saves the canvas; without it (a tab other than Workflow) there is no Save button. */
  onSave?: () => void;
  isSaving?: boolean;
  /** Go live when not active, pause when active. */
  onToggleStatus: () => void;
  isChangingStatus?: boolean;
  /** Why the last save or status change failed, shown under the header. */
  error?: string | null;
  /** Reasons from the last refused go-live; the dialog shows while set. */
  goLiveErrors: string[] | null;
  onDismissGoLiveErrors: () => void;
  /** Title of the reasons dialog; "Cannot go live" by default. */
  goLiveErrorsTitle?: string;
  /** Opens the automation's settings (goal, entry, kind). */
  onOpenSettings?: () => void;
  /** Opens the runs (list, timeline, contact history). */
  onOpenRuns?: () => void;
  /** Opens the test run dialog. */
  onTestRun?: () => void;
  /** Downloads the automation as a JSON file. */
  onExport?: () => void;
  /** A line under the name: the runs and the conversion. */
  summary?: React.ReactNode;
  /** The page's tabs, under the name. */
  tabs?: React.ReactNode;
  /** The content in a white frame filling the page (the canvas); else it scrolls on the page's background. */
  framed?: boolean;
  /** A notice under the tabs, on every tab (runs waiting for the sending limit). */
  banner?: React.ReactNode;
  /** The current tab's content. */
  children: React.ReactNode;
}

/** Header (back, name, status, Go Live / Pause, Save, tabs) around an automation's page. */
export function WorkflowEditorShell({
  name,
  status,
  onBack,
  onSave,
  isSaving = false,
  onToggleStatus,
  isChangingStatus = false,
  error,
  goLiveErrors,
  onDismissGoLiveErrors,
  goLiveErrorsTitle,
  onOpenSettings,
  onOpenRuns,
  onTestRun,
  onExport,
  summary,
  tabs,
  framed = true,
  banner,
  children,
}: WorkflowEditorShellProps) {
  const isActive = status === "ACTIVE";

  return (
    <div className="h-screen w-full overflow-hidden">
      <div className="flex flex-col h-full w-full relative bg-gray-50 p-6">
        <div className="border border-gray-200 bg-white z-10 shadow-sm rounded-xl mb-6 flex-shrink-0">
        <div className="h-16 flex items-center justify-between px-6">
          <div className="flex items-center gap-4">
            <Button variant="ghost" size="icon" className="hover:bg-gray-100" onClick={onBack} aria-label="All automations" title="All automations">
              <ChevronLeft size={20} className="text-gray-500" />
            </Button>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-bold text-gray-900 text-base leading-none">{name}</h1>
                <Badge
                  variant={isActive ? "success" : "secondary"}
                  className="h-4 text-[9px] px-1.5 uppercase font-bold"
                >
                  {status}
                </Badge>
              </div>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                  Automation
                </span>
                {summary && <span className="text-[11px] text-gray-500 tabular-nums">{summary}</span>}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {error && (
              <span className="flex items-center gap-1.5 text-xs text-red-600 max-w-xs truncate" title={error}>
                <AlertCircle size={14} className="shrink-0" />
                {error}
              </span>
            )}
            {onExport && (
              <Button
                variant="outline"
                size="icon"
                className="h-9 w-9 border-gray-200"
                onClick={onExport}
                disabled={isSaving}
                aria-label="Export"
                title="Export as JSON"
              >
                <Download size={14} />
              </Button>
            )}
            {onOpenRuns && (
              <Button
                variant="outline"
                className="font-semibold text-xs uppercase tracking-wider h-9 border-gray-200"
                onClick={onOpenRuns}
              >
                <History size={14} className="mr-2" /> Runs
              </Button>
            )}
            {onTestRun && (
              <Button
                variant="outline"
                className="font-semibold text-xs uppercase tracking-wider h-9 border-gray-200"
                onClick={onTestRun}
                disabled={isSaving}
              >
                <FlaskConical size={14} className="mr-2" /> Test run
              </Button>
            )}
            {onOpenSettings && (
              <Button
                variant="outline"
                className="font-semibold text-xs uppercase tracking-wider h-9 border-gray-200"
                onClick={onOpenSettings}
              >
                <Settings2 size={14} className="mr-2" /> Settings
              </Button>
            )}
            <Button
              variant="outline"
              className="font-semibold text-xs uppercase tracking-wider h-9 border-gray-200"
              onClick={onToggleStatus}
              disabled={isChangingStatus || isSaving}
            >
              {isActive ? (
                <>
                  <Pause size={14} className="mr-2" /> Pause
                </>
              ) : (
                <>
                  <Play size={14} className="mr-2" /> Go Live
                </>
              )}
            </Button>
            {onSave && (
              <Button
                className="font-semibold text-xs uppercase tracking-wider h-9 min-w-[140px]"
                onClick={onSave}
                disabled={isSaving}
              >
                <Save size={14} className="mr-2" />
                {isSaving ? "Saving..." : "Save Changes"}
              </Button>
            )}
          </div>
        </div>
        {tabs && <div className="border-t border-gray-100 px-4">{tabs}</div>}
        </div>

        {banner}

        {framed ? (
          <div className="flex-1 relative overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
            {children}
          </div>
        ) : (
          <div className="flex-1 overflow-auto">
            <div className="pb-6">{children}</div>
          </div>
        )}

        <GoLiveErrorsDialog reasons={goLiveErrors} onClose={onDismissGoLiveErrors} title={goLiveErrorsTitle} />
      </div>
    </div>
  );
}
