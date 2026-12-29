// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { IntegrationProvider, Workflow, WorkflowEdge, WorkflowNode, WorkflowReportPeriod, WorkflowSettings } from "@senlo/core";
import { MESSAGE_STEP_CHANNELS, automationEvents, billingSample, isSegmentEvent, validateWorkflowGraph } from "@senlo/core";
import { AutomationBuilder, WorkflowSettingsForm, abTestToEmail, useAutomationStore, type BuilderEvent } from "@senlo/automation-builder";
import { Button, Dialog } from "@senlo/ui";
import { WorkflowEditorShell } from "../automations/WorkflowEditorShell";
import { TestRunDialog } from "../automations/RunsPanel";
import { MessagesTab, OverviewTab, RunsTab, SentTab } from "../automations/WorkflowReportTabs";
import { AbTestsTab } from "../automations/AbTestsTab";
import { ConnectTab, WentLiveDialog, isWaitingForFirstEvent, type ServiceOfEvent } from "../automations/ConnectTab";
import { ConnectServiceButtons } from "../integrations/ConnectServiceButtons";
import { ConnectServiceDialog } from "../integrations/ConnectServiceDialog";
import { connectedProviders, eventServices } from "../integrations/billingConnection";
import { INTEGRATION_SERVICES } from "../integrations/services";
import { useIntegrations } from "../data/integrations";
import { NewEmailDialog } from "../automations/NewEmailDialog";
import { StepEmail } from "../automations/StepEmail";
import { EventFormDialog } from "../events/EventFormDialog";
import { useApiKeys } from "../data/api-keys";
import { useProjectEvents } from "../data/events";
import { useSegments } from "../data/segments";
import {
  WORKFLOW_TABS,
  WORKFLOW_TAB_LABELS,
  defaultWorkflowTab,
  isWorkflowTab,
  type WorkflowTab,
} from "../automations/workflowTabs";
import { AnalyticsFilters } from "../triggers/TriggerAnalytics";
import { useProjectCampaigns } from "../data/campaigns";
import { useLogRetention } from "../data/workspaces";
import {
  WorkflowNotReadyError,
  useFieldSuggestions,
  useSaveWorkflowGraph,
  useSaveWorkflowSettings,
  useExportWorkflow,
  useStartTestRun,
  useWorkflowAbTests,
  useWorkflowConnect,
  useWorkflowReport,
  useWorkflowRunStats,
  useSetWorkflowStatus,
} from "../data/workflows";
import { useSenloNavigation } from "../layout/navigation-context";
import { hiddenStepTypesFor, useSenloSendingMode } from "../data/sending-mode";

export interface WorkflowEditorScreenProps {
  /** Loaded on the server (`WorkflowService.getGraph`). */
  workflow: Workflow;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  /** What the test run dialog's contact email starts with: the user's own address, when a test may use it. */
  testEmail?: string | null;
  /** Full URL of `POST /api/events`, for the code in the Connect tab. */
  eventsEndpoint: string;
  /** The tab the address names; without one, Overview (`defaultWorkflowTab`). */
  initialTab?: WorkflowTab;
}

const DEFAULT_PERIOD: WorkflowReportPeriod = { days: 30, interval: "day" };

const CHANNEL_LABELS: Record<string, string> = {
  email: "Email",
  sms: "SMS",
  slack: "Slack",
  discord: "Discord",
  teams: "Teams",
  telegram: "Telegram",
};

/** The period, the channel and the open run from the address (`?days=7&interval=hour&channel=sms&run=12`). */
function readQuery(): { period: WorkflowReportPeriod; run: number | null } {
  if (typeof window === "undefined") return { period: DEFAULT_PERIOD, run: null };
  const query = new URLSearchParams(window.location.search);
  const days = Number(query.get("days"));
  const interval = query.get("interval");
  const run = Number(query.get("run"));
  const channel = query.get("channel");
  return {
    period: {
      days: Number.isInteger(days) && days > 0 && days <= 365 ? days : DEFAULT_PERIOD.days,
      interval: interval === "hour" || interval === "day" ? interval : DEFAULT_PERIOD.interval,
      ...(channel && channel in CHANNEL_LABELS ? { channel } : {}),
    },
    run: Number.isInteger(run) && run > 0 ? run : null,
  };
}

/**
 * An automation's page: its tabs (Overview, Workflow, Messages, Runs, Sent, Connect)
 * under one header with save, go live or pause, test run and settings.
 * Switching tabs changes the address without leaving the page, so the
 * canvas keeps unsaved changes. Its own entry
 * (`@senlo/features/workflow-editor`), so the canvas library stays out of
 * every other page's bundle.
 */
export function WorkflowEditorScreen({
  workflow,
  nodes: savedNodes,
  edges: savedEdges,
  testEmail,
  eventsEndpoint,
  initialTab,
}: WorkflowEditorScreenProps) {
  const { push, paths, renderLink } = useSenloNavigation();
  const { nodes, edges, setNodes, setEdges, setSelectedNodeId, convertNode } = useAutomationStore();
  const sendingMode = useSenloSendingMode();
  const hiddenStepTypes = useMemo(() => hiddenStepTypesFor(sendingMode), [sendingMode]);
  const [notice, setNotice] = useState<string | null>(null);
  const [status, setStatus] = useState(workflow.status);
  const [goLiveErrors, setGoLiveErrors] = useState<string[] | null>(null);
  const [errorsTitle, setErrorsTitle] = useState<string | undefined>(undefined);

  const [tab, setTabState] = useState<WorkflowTab>(initialTab ?? defaultWorkflowTab());
  const [period, setPeriodState] = useState<WorkflowReportPeriod>(DEFAULT_PERIOD);
  const [openRunId, setOpenRunId] = useState<number | null>(null);
  const [runsIncludeTests, setRunsIncludeTests] = useState(false);

  const basePath = paths.automation(workflow.projectId, workflow.id);

  /** Writes the tab, period and open run into the address; a tab change is a history entry. */
  const writeAddress = useCallback(
    (next: { tab: WorkflowTab; period: WorkflowReportPeriod; run: number | null }, push: boolean) => {
      const query = new URLSearchParams();
      if (next.period.days !== DEFAULT_PERIOD.days) query.set("days", String(next.period.days));
      if (next.period.interval !== DEFAULT_PERIOD.interval) query.set("interval", next.period.interval);
      if (next.period.channel) query.set("channel", next.period.channel);
      if (next.tab === "runs" && next.run !== null) query.set("run", String(next.run));
      const search = query.toString();
      const href = `${basePath}/${next.tab}${search ? `?${search}` : ""}`;
      if (push) window.history.pushState(null, "", href);
      else window.history.replaceState(null, "", href);
    },
    [basePath],
  );

  useEffect(() => {
    const fromQuery = readQuery();
    setPeriodState(fromQuery.period);
    setOpenRunId(fromQuery.run);
    const onPop = () => {
      const last = window.location.pathname.split("/").pop();
      const q = readQuery();
      setTabState(isWorkflowTab(last) ? last : defaultWorkflowTab());
      setPeriodState(q.period);
      setOpenRunId(q.run);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [workflow.status]);

  const setTab = (next: WorkflowTab, run: number | null = null) => {
    setTabState(next);
    setOpenRunId(run);
    writeAddress({ tab: next, period, run }, true);
  };
  const setPeriod = (next: WorkflowReportPeriod) => {
    setPeriodState(next);
    writeAddress({ tab, period: next, run: openRunId }, false);
  };
  const changeOpenRun = (run: number | null) => {
    setOpenRunId(run);
    writeAddress({ tab: "runs", period, run }, false);
  };

  const showReasons = (reasons: string[], title?: string) => {
    setErrorsTitle(title);
    setGoLiveErrors(reasons);
  };

  const save = useSaveWorkflowGraph(workflow.id);
  const changeStatus = useSetWorkflowStatus();
  const { data: triggers = [] } = useProjectCampaigns(workflow.projectId, { refetchOnFocus: true });
  const { data: registry } = useProjectEvents(workflow.projectId);
  const { data: segments } = useSegments(workflow.projectId);
  const events = useMemo<BuilderEvent[]>(
    () =>
      (registry?.events ?? [])
        // A name only this automation has is what was typed here, maybe with a typo: not a suggestion.
        .filter((e) => e.kind !== "expected" || e.usedBy.some((use) => use.workflowId !== workflow.id))
        .map((e) => ({
          name: e.name,
          description: e.description,
          fields: e.fields,
          received: e.lastSeenAt !== null,
          described: e.kind === "described",
        })),
    [registry, workflow.id],
  );
  // Payload keys follow the event the trigger listens for, as it is on screen.
  const triggerEvent = (nodes.find((n) => n.type === "trigger")?.data as { event?: unknown } | undefined)?.event;
  const triggerEventName = typeof triggerEvent === "string" && triggerEvent !== "" ? triggerEvent : null;
  const sample = useMemo(() => billingSample(triggerEventName), [triggerEventName]);
  const { data: triggerFields } = useFieldSuggestions(workflow.projectId, triggerEventName);
  const fieldSuggestions = useMemo(() => {
    const described = registry?.events.find((e) => e.name === triggerEventName)?.fields ?? [];
    return {
      contact: triggerFields?.contact ?? [],
      // The described ones are here already while the rest load.
      event: [...new Set([...described.map((f) => f.name), ...(triggerFields?.event ?? [])])],
      described,
    };
  }, [registry, triggerEventName, triggerFields]);
  const { data: retention } = useLogRetention(workflow.projectId);
  const { data: runStats } = useWorkflowRunStats(workflow.id, { refetchInterval: status === "ACTIVE" ? 10000 : undefined });
  const report = useWorkflowReport(workflow.id, period, {
    // A draft that never went live has no runs; the numbers load once it is published.
    enabled: status !== "DRAFT" || tab !== "workflow",
    refetchInterval: status === "ACTIVE" ? 10000 : undefined,
  });

  // Asked often only while something is to be seen: the app's first event on its way in.
  const [waiting, setWaiting] = useState(false);
  const connect = useWorkflowConnect(workflow.id, {
    refetchInterval: tab === "connect" ? 5000 : waiting ? 15000 : undefined,
  });
  const nowWaiting = isWaitingForFirstEvent(status, connect.data, runStats?.started);
  useEffect(() => setWaiting(nowWaiting), [nowWaiting]);
  const { data: apiKeys } = useApiKeys(tab === "connect" ? workflow.projectId : 0);
  const [wentLive, setWentLive] = useState(false);
  const { data: integrations } = useIntegrations(workflow.projectId);
  /** The service the trigger panel asked to connect, and what to do there once it is. */
  const [newApp, setNewApp] = useState<{ provider: IntegrationProvider; onConnected?: () => void } | null>(null);
  const newService = INTEGRATION_SERVICES.find((s) => s.provider === newApp?.provider);
  const serviceOf: ServiceOfEvent = ({ name, provider }) => {
    const services = eventServices(name, integrations, provider);
    return services && { ...services, connect: <ConnectServiceButtons projectId={workflow.projectId} services={services.available} /> };
  };
  /** The step that asked for a new email: its name to start with, and what to tell it. */
  const [newEmail, setNewEmail] = useState<{ name?: string; onCreated: (email: { id: number; name: string }) => void } | null>(null);

  /** The step (or the goal) that asked for a new event. */
  const [newEvent, setNewEvent] = useState<{ name?: string; onCreated: (name: string) => void } | null>(null);

  // Winners of the A/B tests, for the canvas's cards; only an automation with a test asks.
  const hasAbTest = nodes.some((n) => n.type === "ab_test");
  const abTests = useWorkflowAbTests(hasAbTest ? workflow.id : 0, { refetchInterval: status === "ACTIVE" ? 30000 : undefined });
  const abWinners = Object.fromEntries((abTests.data ?? []).map((t) => [t.nodeId, t.state?.winner ?? null]));

  const [settings, setSettings] = useState<WorkflowSettings>(workflow.settings ?? {});
  const [settingsDraft, setSettingsDraft] = useState<WorkflowSettings | null>(null);
  const [settingsErrors, setSettingsErrors] = useState<string[] | null>(null);
  const saveSettings = useSaveWorkflowSettings(workflow.id);

  const submitSettings = async () => {
    if (!settingsDraft) return;
    setSettingsErrors(null);
    try {
      setSettings(await saveSettings.mutateAsync(settingsDraft));
      void connect.refetch();
      setSettingsDraft(null);
    } catch (error) {
      setSettingsErrors(error instanceof WorkflowNotReadyError ? error.reasons : [(error as Error).message]);
    }
  };
  const openSettings = () => {
    setSettingsErrors(null);
    setSettingsDraft(settings);
  };

  const [testOpen, setTestOpen] = useState(false);
  const [testErrors, setTestErrors] = useState<string[] | null>(null);
  const testRun = useStartTestRun(workflow.id);
  const exportWorkflow = useExportWorkflow(workflow.id);

  /** Exports the saved draft, so a paused or draft automation is saved first (a live one exports as last saved). */
  const exportFile = async () => {
    if (status !== "ACTIVE") await save.mutateAsync({ nodes, edges });
    const slug = workflow.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "automation";
    await exportWorkflow.mutateAsync(`${slug}.senlo-automation.json`);
  };

  /**
   * A test run executes the saved draft, so a paused or draft automation is
   * saved first. A live one is not (its save publishes): it tests the graph
   * as last saved. The run opens in the Runs tab.
   */
  const startTestRun = async (input: { email: string; payload: Record<string, unknown> }) => {
    setTestErrors(null);
    try {
      if (status !== "ACTIVE") await save.mutateAsync({ nodes, edges });
      const { runId } = await testRun.mutateAsync(input);
      setTestOpen(false);
      setRunsIncludeTests(true);
      setTab("runs", runId);
    } catch (error) {
      setTestErrors(error instanceof WorkflowNotReadyError ? error.reasons : [(error as Error).message]);
    }
  };

  // The store outlives the page: leaving it empties the canvas, so the next
  // automation opened never shows this one's graph before its own.
  useEffect(
    () => () => {
      setNodes([]);
      setEdges([]);
      setSelectedNodeId(null);
    },
    [setNodes, setEdges, setSelectedNodeId],
  );

  useEffect(() => {
    setNodes(
      savedNodes.map((n) => ({
        id: n.id,
        type: n.type,
        data: n.data,
        // Laid out by the builder from the graph's structure.
        position: { x: 0, y: 0 },
      })),
    );
    setEdges(
      savedEdges.map((e) => ({
        id: e.id,
        source: e.sourceNodeId,
        target: e.targetNodeId,
        sourceHandle: e.sourceHandle,
      })),
    );
  }, [savedNodes, savedEdges, setNodes, setEdges]);

  // A new automation: what starts it is the first thing to choose, so its panel is open. Once, not after each save.
  const [startWith] = useState(() => savedNodes.find((n) => n.type === "trigger" && !n.data.event)?.id);
  useEffect(() => {
    if (startWith) setSelectedNodeId(startWith);
  }, [startWith, setSelectedNodeId]);

  /**
   * Going live saves first: the server checks the stored graph, so it must be
   * the one on screen. The same rules run here first for instant feedback.
   */
  const toggleStatus = async () => {
    save.reset();
    changeStatus.reset();
    if (status === "ACTIVE") {
      changeStatus.mutate({ id: workflow.id, status: "PAUSED" }, { onSuccess: setStatus });
      return;
    }

    const check = validateWorkflowGraph(nodes, edges);
    if (!check.valid) {
      showReasons(check.reasons);
      return;
    }
    try {
      await save.mutateAsync({ nodes, edges });
      setStatus(await changeStatus.mutateAsync({ id: workflow.id, status: "ACTIVE" }));
    } catch (error) {
      if (error instanceof WorkflowNotReadyError) showReasons(error.reasons);
      return;
    }
    // "And now?": how its event comes, unless it already does.
    const { data } = await connect.refetch();
    if (tab !== "connect" && isWaitingForFirstEvent("ACTIVE", data, runStats?.started)) setWentLive(true);
  };

  /**
   * Saving a live automation publishes it: runs started from now on use the
   * new graph, so it must be complete. An incomplete one is kept only as a
   * draft, after a pause.
   */
  const saveGraph = async () => {
    changeStatus.reset();
    const liveTitle = "Cannot save a live automation";
    if (status === "ACTIVE") {
      const check = validateWorkflowGraph(nodes, edges);
      if (!check.valid) {
        showReasons([...check.reasons, "Pause the automation to save an incomplete draft."], liveTitle);
        return;
      }
    }
    try {
      await save.mutateAsync({ nodes, edges });
    } catch (error) {
      if (error instanceof WorkflowNotReadyError) {
        showReasons([...error.reasons, "Pause the automation to save an incomplete draft."], liveTitle);
      }
    }
  };

  // Compared by what each event is for, so a new step with the same event is no change.
  const eventsKey = (events: readonly { name: string; roles: readonly string[]; provider?: string }[]) =>
    events.map((e) => `${e.name}:${e.provider ?? ""}:${[...e.roles].sort().join()}`).sort().join("|");
  const onCanvas = automationEvents({ nodes: nodes as never, edges: edges as never }, settings);
  const hasUnsavedEvents = !!connect.data && nodes.length > 0 && eventsKey(onCanvas) !== eventsKey(connect.data);

  const failure = save.error ?? changeStatus.error ?? exportWorkflow.error;
  const nodeStats = status === "DRAFT" ? [] : report.data?.nodes ?? [];
  // The channels this automation sends on, for the Overview's filter.
  const channels = [
    ...new Set(nodes.map((n) => (n.type ? MESSAGE_STEP_CHANNELS[n.type] : undefined)).filter((c): c is string => !!c)),
  ];
  const showsPeriod = tab === "overview" || tab === "messages" || (tab === "workflow" && status !== "DRAFT");

  const tabBar = (
    <div className="flex items-center justify-between gap-4">
      <nav className="flex gap-1" role="tablist" aria-label="Automation">
        {WORKFLOW_TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => t !== tab && setTab(t)}
            className={`px-3 py-2.5 text-sm -mb-px border-b-2 transition-colors ${
              tab === t ? "border-gray-900 text-gray-900 font-medium" : "border-transparent text-gray-500 hover:text-gray-800"
            }`}
          >
            {WORKFLOW_TAB_LABELS[t]}
            {t === "connect" && nowWaiting && (
              <span role="img" aria-label="Waiting for the first event" className="ml-1.5 inline-block h-2 w-2 rounded-full bg-amber-500" />
            )}
          </button>
        ))}
      </nav>
      <div className="flex items-center gap-3">
        {tab === "overview" && channels.length > 1 && (
          <select
            className="h-8 rounded-md border border-gray-200 bg-white px-2 text-xs"
            value={period.channel ?? ""}
            onChange={(e) => setPeriod({ ...period, channel: e.target.value || null })}
            aria-label="Channel"
          >
            <option value="">All channels</option>
            {channels.map((c) => (
              <option key={c} value={c}>
                {CHANNEL_LABELS[c] ?? c}
              </option>
            ))}
          </select>
        )}
        {showsPeriod && (
          <AnalyticsFilters period={period} onPeriodChange={(next) => setPeriod({ ...next, channel: period.channel })} />
        )}
      </div>
    </div>
  );

  // IHO-106: runs whose email waits for the host's sending limit (Senlo Cloud only).
  const waitingForSendLimit = (report.data?.nodes ?? []).reduce((sum, n) => sum + (n.waitingForSendLimit ?? 0), 0);
  const sendLimitBanner =
    waitingForSendLimit > 0 ? (
      <div
        role="status"
        className="mb-4 flex-shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
      >
        <span>
          <span className="font-medium tabular-nums">{waitingForSendLimit.toLocaleString("en-US")}</span>{" "}
          {waitingForSendLimit === 1 ? "run is" : "runs are"} waiting for the sending limit. Their emails go out when it has room
          again, within 3 days.
        </span>
        {renderLink(paths.domains(), "See the limit", "text-amber-800 underline underline-offset-2")}
        {tab !== "runs" && (
          <button type="button" className="text-amber-800 underline underline-offset-2" onClick={() => setTab("runs")}>
            Show runs
          </button>
        )}
      </div>
    ) : null;

  return (
    <WorkflowEditorShell
      banner={sendLimitBanner}
      name={workflow.name}
      status={status}
      // Always the list: each tab is a history entry, so "back" would go through the tabs first.
      onBack={() => push(paths.automations(workflow.projectId))}
      onSave={tab === "workflow" ? () => void saveGraph() : undefined}
      isSaving={save.isPending}
      onToggleStatus={toggleStatus}
      isChangingStatus={changeStatus.isPending}
      error={failure && !(failure instanceof WorkflowNotReadyError) ? failure.message : null}
      goLiveErrors={goLiveErrors}
      onDismissGoLiveErrors={() => setGoLiveErrors(null)}
      goLiveErrorsTitle={errorsTitle}
      onOpenSettings={openSettings}
      onExport={() => void exportFile().catch(() => {})}
      onTestRun={() => {
        setTestErrors(null);
        setTestOpen(true);
      }}
      summary={runStats && runStats.started > 0 ? runSummary(runStats, !!settings.goal) : undefined}
      tabs={tabBar}
      framed={tab === "workflow"}
    >
      {tab === "workflow" && notice && (
        <div className="absolute left-1/2 top-3 z-20 -translate-x-1/2 flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 shadow-sm">
          {notice}
          <button type="button" className="text-amber-700 underline underline-offset-2" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}
      {tab === "workflow" && (
        <AutomationBuilder
          triggers={triggers}
          stats={nodeStats}
          events={events}
          segments={segments}
          fieldSuggestions={fieldSuggestions}
          historyRetentionDays={retention?.days}
          abWinners={abWinners}
          hiddenStepTypes={hiddenStepTypes}
          onOpenConnect={() => setTab("connect")}
          onCreateEmail={setNewEmail}
          onCreateEvent={setNewEvent}
          connectedApps={connectedProviders(integrations)}
          onConnectApp={(provider, onConnected) => setNewApp({ provider, onConnected })}
          renderEmail={(triggerId, subject) => {
            const trigger = triggers.find((t) => t.id === triggerId);
            // Keyed: the open preview belongs to one email, not to the panel.
            return trigger ? <StepEmail key={trigger.id} trigger={trigger} subject={subject} sample={sample} /> : null;
          }}
        />
      )}
      {tab === "ab-tests" && (
        <AbTestsTab
          workflowId={workflow.id}
          status={status}
          steps={nodes}
          triggers={triggers}
          hasGoal={!!settings.goal}
          onOpenStep={(nodeId) => {
            setSelectedNodeId(nodeId);
            setTab("workflow");
          }}
          onEndTest={(nodeId, winner) => {
            const node = nodes.find((n) => n.id === nodeId);
            if (!node) return;
            convertNode(nodeId, "action", abTestToEmail(node.data as Record<string, unknown>, winner));
            setSelectedNodeId(nodeId);
            setNotice(
              status === "ACTIVE"
                ? `The A/B test is now a Send email step with variant ${winner ?? "A"}. Save to publish it.`
                : `The A/B test is now a Send email step with variant ${winner ?? "A"}. Save to keep it.`,
            );
            setTab("workflow");
          }}
        />
      )}
      {tab === "overview" && (
        <OverviewTab
          workflow={workflow}
          status={status}
          settings={settings}
          triggerEvent={triggerEventName}
          report={report.data}
          channel={period.channel ?? null}
          isLoading={report.isLoading}
          error={report.error}
          onOpenSettings={openSettings}
          onOpenRuns={() => setTab("runs")}
          connectLink={renderLink(paths.integrations(workflow.projectId), "Connect Stripe or Paddle", "underline underline-offset-2")}
        />
      )}
      {tab === "messages" && (
        <MessagesTab
          steps={nodes}
          stats={report.data?.nodes ?? []}
          isLoading={report.isLoading}
          onOpenStep={(nodeId) => {
            setSelectedNodeId(nodeId);
            setTab("workflow");
          }}
        />
      )}
      {tab === "runs" && (
        <RunsTab
          workflowId={workflow.id}
          projectId={workflow.projectId}
          openRunId={openRunId}
          includeTests={runsIncludeTests}
          onOpenRunChange={changeOpenRun}
        />
      )}
      {tab === "sent" && (
        <SentTab
          workflowId={workflow.id}
          steps={nodes}
          retentionDays={retention?.days}
          onOpenRun={(runId) => setTab("runs", runId)}
        />
      )}
      {tab === "connect" && (
        <ConnectTab
          automationName={workflow.name}
          status={status}
          events={connect.data}
          isLoading={connect.isLoading}
          error={connect.error}
          endpoint={eventsEndpoint}
          serviceOf={serviceOf}
          startsOnSegment={isSegmentEvent(triggerEventName)}
          runsStarted={runStats?.started}
          retentionDays={retention?.days}
          hasUnsavedEvents={hasUnsavedEvents}
          apiKeyLink={
            apiKeys && !apiKeys.some((k) => k.permissions.includes("send"))
              ? renderLink(
                  paths.apiKeys(workflow.projectId),
                  "Create API key",
                  "inline-flex h-10 items-center rounded-lg border border-zinc-900 px-4 text-sm font-semibold text-zinc-900 hover:bg-zinc-50",
                )
              : null
          }
          onOpenRuns={() => setTab("runs")}
        />
      )}
      {newEmail && (
        <NewEmailDialog
          projectId={workflow.projectId}
          name={newEmail.name}
          onClose={() => setNewEmail(null)}
          onCreated={(email) => {
            newEmail.onCreated(email);
            setNewEmail(null);
            // The editor in its own tab. A browser that blocks it leaves the step's "Write it in the editor" link.
            window.open(paths.editor(email.templateId, { campaignId: email.id }), "_blank");
          }}
        />
      )}
      {newEvent && (
        <EventFormDialog
          projectId={workflow.projectId}
          initialName={newEvent.name}
          onClose={() => setNewEvent(null)}
          onSaved={(event) => {
            newEvent.onCreated(event.name);
            setNewEvent(null);
          }}
        />
      )}
      {newApp && newService && (
        <ConnectServiceDialog
          service={newService}
          projectId={workflow.projectId}
          // One with a key that cannot be read any more gets a new key.
          isReconnect={!!integrations?.some((i) => i.provider === newApp.provider)}
          onClose={() => setNewApp(null)}
          onConnected={newApp.onConnected}
        />
      )}
      <WentLiveDialog
        isOpen={wentLive}
        onClose={() => setWentLive(false)}
        onOpenConnect={() => {
          setWentLive(false);
          setTab("connect");
        }}
        automationName={workflow.name}
        endpoint={eventsEndpoint}
        events={connect.data}
        serviceOf={serviceOf}
      />
      <TestRunDialog
        isOpen={testOpen}
        onClose={() => setTestOpen(false)}
        eventName={triggerEventName}
        defaultEmail={testEmail ?? null}
        onStart={(input) => void startTestRun(input)}
        isStarting={save.isPending || testRun.isPending}
        errors={testErrors}
      />
      <Dialog
        // Steps aside for the new event's form and comes back with it; the draft is kept here.
        isOpen={settingsDraft !== null && newEvent === null}
        onClose={() => setSettingsDraft(null)}
        title="Automation settings"
        footer={
          <>
            <Button variant="ghost" onClick={() => setSettingsDraft(null)}>
              Cancel
            </Button>
            <Button onClick={() => void submitSettings()} disabled={saveSettings.isPending}>
              {saveSettings.isPending ? "Saving..." : status === "ACTIVE" ? "Save and publish" : "Save"}
            </Button>
          </>
        }
      >
        {settingsDraft && (
          <WorkflowSettingsForm
            value={settingsDraft}
            onChange={setSettingsDraft}
            events={events}
            fieldSuggestions={fieldSuggestions}
            onCreateEvent={setNewEvent}
          />
        )}
        {settingsErrors && (
          <ul className="mt-4 list-disc pl-4 text-sm text-red-600 space-y-1">
            {settingsErrors.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}
      </Dialog>
    </WorkflowEditorShell>
  );
}

/** "120 runs · 18 reached the goal (15%)", or without a goal "120 runs · 4 running". */
function runSummary(stats: { started: number; running: number; goal: number }, hasGoal: boolean): string {
  const runs = `${stats.started} ${stats.started === 1 ? "run" : "runs"}`;
  if (!hasGoal) return `${runs} · ${stats.running} running`;
  const rate = Math.round((stats.goal / stats.started) * 100);
  return `${runs} · ${stats.goal} reached the goal (${rate}%)`;
}
