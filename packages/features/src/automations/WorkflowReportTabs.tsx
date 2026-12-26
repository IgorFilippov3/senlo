// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import {
  addUpRevenue,
  compareRevenue,
  MESSAGE_STEP_CHANNELS,
  type RevenueAmount,
  type Workflow,
  type WorkflowNodeStats,
  type WorkflowReport,
  type WorkflowReportPoint,
  type WorkflowSentMessage,
  type WorkflowSettings,
  type WorkflowStatus,
} from "@senlo/core";
import { Badge, Button, Card } from "@senlo/ui";
import { ArrowDown, ArrowUp, Coins, MailOpen, MousePointerClick, Send, Target, Users } from "lucide-react";
import type { SentFilter } from "../data/actions";
import { sendStatusBadge } from "../shared/sendStatus";
import { useWorkflowSent } from "../data/workflows";
import { CHART_COLORS, TimeSeriesChart, type TimeSeriesLine } from "../shared";
import { otherMoneyText, perEnteredText, REVENUE_RULE, RevenueCell, shortMoneyText } from "./revenueText";
import { ContactRunsLookup, STEP_LABELS, WorkflowRunsList } from "./RunsPanel";

/** A step as the report tabs name it: the canvas's nodes. */
export interface ReportStep {
  id: string;
  type?: string;
  data?: unknown;
}

/** The step's own label, else its type's name, else its id (a step removed since). */
export function stepName(step: ReportStep | undefined, nodeId: string): string {
  const label = (step?.data as { label?: unknown } | undefined)?.label;
  if (typeof label === "string" && label.trim() !== "") return label;
  if (step?.type) return STEP_LABELS[step.type] ?? step.type;
  return `Removed step (${nodeId})`;
}

const formatNumber = (n: number) => n.toLocaleString();
const rate = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—");
const formatTime = (value: Date | string | null | undefined) =>
  value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";

function MetricCard({
  title,
  value,
  note,
  icon: Icon,
  badge,
  children,
}: {
  title: string;
  value: React.ReactNode;
  note?: React.ReactNode;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  badge?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <Card className="p-5 border-zinc-200">
      <div className="flex items-center gap-2 text-sm font-medium text-zinc-500">
        <Icon size={16} className="text-zinc-400" />
        {title}
        {/* Taller than the title: it must not push the value below those of the other cards. */}
        {badge && <span className="ml-auto -my-1">{badge}</span>}
      </div>
      <div className="mt-3 text-3xl font-bold text-zinc-900 tabular-nums">{value}</div>
      {note && <div className="mt-1 text-xs text-zinc-500">{note}</div>}
      {children}
    </Card>
  );
}

/** What the automation's emails earned in the period, or how to see it. */
function RevenueCard({
  revenue,
  entered,
  loading,
  placeholder,
  connectLink,
}: {
  /** Null for a channel without tracked clicks, undefined while it loads. */
  revenue: WorkflowReport["revenue"] | undefined;
  entered: number;
  loading: boolean;
  placeholder: React.ReactNode;
  connectLink: React.ReactNode;
}) {
  const card = { title: "Revenue", icon: Coins };
  if (revenue === null) return <MetricCard {...card} value="—" note="Email only" />;
  if (loading) return <MetricCard {...card} value={placeholder} note={REVENUE_RULE} />;
  const [main, ...others] = revenue?.amounts ?? [];
  if (!main) {
    return revenue && !revenue.connected ? (
      <MetricCard {...card} value="—" note={<>{connectLink} to see revenue</>} />
    ) : (
      <MetricCard {...card} value="0" note={REVENUE_RULE} />
    );
  }
  const rest = otherMoneyText(others);
  return (
    <MetricCard
      {...card}
      value={shortMoneyText(main)}
      badge={
        revenue?.testMode && (
          <Badge variant="outline" title="Includes payments made with a test key">
            Test mode
          </Badge>
        )
      }
      note={
        <>
          {rest && <span className="block text-zinc-700">{rest}</span>}
          <span className="block">{perEnteredText(main, entered)}</span>
          <span className="block mt-1">{REVENUE_RULE}</span>
        </>
      }
    />
  );
}

const SERIES_LINES: TimeSeriesLine<WorkflowReportPoint>[] = [
  { key: "entered", label: "Entered", color: CHART_COLORS.tick },
  { key: "sent", label: "Sent", color: CHART_COLORS.primary },
  { key: "opened", label: "Opened", color: CHART_COLORS.warning },
  { key: "clicked", label: "Clicked", color: "#5f7a52" },
  { key: "converted", label: "Converted", color: CHART_COLORS.secondary },
];

/** The chart's lines: opens and clicks are daily counters (none hourly), Converted needs a goal. */
function seriesLines(hasGoal: boolean, interval: "hour" | "day") {
  return SERIES_LINES.filter(
    (line) =>
      (line.key !== "converted" || hasGoal) && (interval === "day" || (line.key !== "opened" && line.key !== "clicked")),
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5 border-b border-zinc-100 last:border-0">
      <span className="text-sm text-zinc-500">{label}</span>
      <span className="text-sm text-zinc-900 text-right">{children}</span>
    </div>
  );
}

const ENTRY_LABELS: Record<string, string> = {
  after_exit: "Again after the previous run ended",
  once: "Only once",
  restart: "A new event restarts the run",
};

export interface OverviewTabProps {
  workflow: Workflow;
  status: WorkflowStatus;
  settings: WorkflowSettings;
  triggerEvent: string | null;
  report: WorkflowReport | undefined;
  /** The channel the numbers are narrowed to; null for all. */
  channel?: string | null;
  isLoading: boolean;
  error?: Error | null;
  onOpenSettings: () => void;
  onOpenRuns: () => void;
  /** "Connect Stripe or Paddle", leading to the workspace's integrations. */
  connectLink: React.ReactNode;
}

/** Sent and Converted over the period, the chart, the runs by outcome, and what the automation is. */
export function OverviewTab({
  workflow,
  status,
  settings,
  triggerEvent,
  report,
  channel = null,
  isLoading,
  error,
  onOpenSettings,
  onOpenRuns,
  connectLink,
}: OverviewTabProps) {
  if (error) return <p className="text-sm text-red-600">{error.message}</p>;
  const runs = report?.runs;
  const messages = report?.messages;
  // Opens and clicks exist for email only.
  const noEngagement = channel !== null && channel !== "email";
  const interval = report?.period.interval ?? "day";
  const lines = seriesLines(!!settings.goal, interval);
  const loading = isLoading && !report;
  const placeholder = <span className="inline-block h-8 w-16 rounded bg-zinc-100 animate-pulse" />;

  return (
    <div className="space-y-6">
      {status === "DRAFT" && (
        <div className="rounded-lg border border-zinc-200 bg-white px-4 py-3 text-sm text-zinc-600">
          This automation is a draft: no runs start until it goes live. Test runs are not counted here.
        </div>
      )}

      {/* Six cards: every one of these fills its rows. */}
      <div className="grid grid-cols-2 md:grid-cols-3 2xl:grid-cols-6 gap-4">
        <MetricCard title="Entered" icon={Users} value={loading ? placeholder : formatNumber(runs?.started ?? 0)} note="Runs that started">
          {runs && runs.running > 0 && (
            <button type="button" className="mt-2 text-xs text-zinc-600 underline underline-offset-2" onClick={onOpenRuns}>
              {formatNumber(runs.running)} in progress
            </button>
          )}
        </MetricCard>
        <MetricCard
          title="Sent"
          icon={Send}
          value={loading ? placeholder : formatNumber(report?.sent ?? 0)}
          note={
            messages && messages.sent > 0
              ? `${rate(messages.delivered, messages.sent)} delivered`
              : channel
                ? "Messages on this channel"
                : "Messages from every step and channel"
          }
        />
        <MetricCard
          title="Opened"
          icon={MailOpen}
          value={noEngagement ? "—" : loading ? placeholder : formatNumber(messages?.uniqueOpened ?? 0)}
          note={noEngagement ? "Email only" : `${rate(messages?.uniqueOpened ?? 0, messages?.delivered ?? 0)} of delivered · email`}
        />
        <MetricCard
          title="Clicked"
          icon={MousePointerClick}
          value={noEngagement ? "—" : loading ? placeholder : formatNumber(messages?.uniqueClicked ?? 0)}
          note={noEngagement ? "Email only" : `${rate(messages?.uniqueClicked ?? 0, messages?.delivered ?? 0)} of delivered · email`}
        />
        {settings.goal ? (
          <MetricCard
            title="Converted"
            icon={Target}
            value={loading ? placeholder : formatNumber(runs?.goal ?? 0)}
            note={
              <>
                {rate(runs?.goal ?? 0, runs?.started ?? 0)} of entered reached <code className="text-zinc-700">{settings.goal.event}</code>
              </>
            }
          />
        ) : (
          <MetricCard title="Converted" icon={Target} value="—" note="Set a goal to see who converts.">
            <Button variant="outline" size="sm" className="mt-3" onClick={onOpenSettings}>
              Set a goal
            </Button>
          </MetricCard>
        )}
        <RevenueCard
          revenue={noEngagement ? null : report?.revenue}
          entered={runs?.started ?? 0}
          loading={loading}
          placeholder={placeholder}
          connectLink={connectLink}
        />
      </div>

      <Card className="p-5 border-zinc-200">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-zinc-900">Activity</h3>
          <div className="flex items-center gap-4 text-xs text-zinc-500">
            {lines.map((line) => (
              <span key={line.key} className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: line.color }} />
                {line.label}
              </span>
            ))}
          </div>
        </div>
        <div className="h-64">
          {loading ? (
            <div className="h-full rounded-lg bg-zinc-50 animate-pulse" />
          ) : (
            <TimeSeriesChart
              data={report?.series ?? []}
              lines={lines}
              interval={interval}
            />
          )}
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-5 border-zinc-200">
          <h3 className="text-sm font-semibold text-zinc-900 mb-2">Runs</h3>
          <p className="text-xs text-zinc-500 mb-3">Runs that started in the period, by where they are now.</p>
          <DetailRow label="In progress">{formatNumber(runs?.running ?? 0)}</DetailRow>
          <DetailRow label="Reached the end">{formatNumber(runs?.completed ?? 0)}</DetailRow>
          <DetailRow label="Reached the goal">{settings.goal ? formatNumber(runs?.goal ?? 0) : "No goal"}</DetailRow>
          <DetailRow label="Cancelled">{formatNumber(runs?.cancelled ?? 0)}</DetailRow>
          <DetailRow label="Failed">
            <span className={runs && runs.failed > 0 ? "text-red-600 font-medium" : undefined}>
              {formatNumber(runs?.failed ?? 0)}
            </span>
          </DetailRow>
          <Button variant="ghost" size="sm" className="mt-2" onClick={onOpenRuns}>
            See all runs
          </Button>
        </Card>

        <Card className="p-5 border-zinc-200">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-semibold text-zinc-900">Details</h3>
            <Button variant="ghost" size="sm" onClick={onOpenSettings}>
              Settings
            </Button>
          </div>
          <DetailRow label="Trigger">
            {triggerEvent ? <code>{triggerEvent}</code> : <span className="text-zinc-400">Not set</span>}
          </DetailRow>
          <DetailRow label="Goal">
            {settings.goal ? <code>{settings.goal.event}</code> : <span className="text-zinc-400">None</span>}
          </DetailRow>
          <DetailRow label="Kind">{settings.kind === "lifecycle" ? "Lifecycle" : "Transactional"}</DetailRow>
          <DetailRow label="Entry">{ENTRY_LABELS[settings.entry?.mode ?? "after_exit"]}</DetailRow>
          <DetailRow label="Created">{formatTime(workflow.createdAt)}</DetailRow>
          <DetailRow label="Last changed">{formatTime(workflow.updatedAt)}</DetailRow>
        </Card>
      </div>
    </div>
  );
}

export interface MessagesTabProps {
  steps: ReportStep[];
  stats: WorkflowNodeStats[];
  isLoading: boolean;
  onOpenStep: (nodeId: string) => void;
}

type MessageColumn =
  | "step"
  | "sent"
  | "delivered"
  | "opened"
  | "clicked"
  | "revenue"
  | "unsubscribed"
  | "bounced"
  | "failed"
  | "skipped"
  | "active";

const MESSAGE_COLUMNS: { key: MessageColumn; label: string; title?: string }[] = [
  { key: "sent", label: "Sent" },
  { key: "delivered", label: "Delivered" },
  { key: "opened", label: "Opened", title: "Unique per address and day" },
  { key: "clicked", label: "Clicked", title: "Unique per address and day" },
  { key: "revenue", label: "Revenue", title: "Paid after a click in this email" },
  { key: "unsubscribed", label: "Unsub.", title: "Unsubscribed through this email" },
  { key: "bounced", label: "Bounced", title: "Bounces and spam reports" },
  { key: "failed", label: "Failed" },
  { key: "skipped", label: "Skipped" },
  { key: "active", label: "Waiting" },
];

/** Each step that sends a message, with what it did and what became of its messages in the period; sortable by any column. */
export function MessagesTab({ steps, stats, isLoading, onOpenStep }: MessagesTabProps) {
  const [sort, setSort] = useState<{ key: MessageColumn; desc: boolean }>({ key: "sent", desc: true });
  const byId = new Map(stats.map((s) => [s.nodeId, s]));
  const currencies = addUpRevenue(stats.flatMap((s) => s.revenue ?? [])).map((a) => a.currency);
  const known = new Set(steps.map((s) => s.id));
  const rows = [
    ...steps.filter((s) => s.type && s.type in MESSAGE_STEP_CHANNELS).map((s) => ({ step: s as ReportStep | undefined, nodeId: s.id })),
    // Steps removed from the draft that still sent or earned in the period. Their type is gone with them.
    ...stats
      .filter((s) => !known.has(s.nodeId) && (s.messages || s.revenue || s.completed + s.failed + s.skipped > 0))
      .map((s) => ({ step: undefined, nodeId: s.nodeId })),
  ].map(({ step, nodeId }) => {
    const s = byId.get(nodeId);
    const m = s?.messages;
    const channel = step?.type ? MESSAGE_STEP_CHANNELS[step.type] : (m?.channel ?? (s?.revenue ? "email" : undefined));
    const isEmail = channel === "email";
    return {
      step,
      nodeId,
      name: stepName(step, nodeId),
      channel,
      isEmail,
      m,
      revenue: (isEmail ? (s?.revenue ?? []) : null) as RevenueAmount[] | null,
      values: {
        // The provider's count when the step has counters; else its completed passes (team alerts).
        sent: m ? m.sent : s?.completed ?? 0,
        delivered: m?.delivered ?? -1,
        opened: isEmail ? m?.uniqueOpened ?? 0 : -1,
        clicked: isEmail ? m?.uniqueClicked ?? 0 : -1,
        unsubscribed: isEmail ? m?.unsubscribed ?? 0 : -1,
        bounced: isEmail ? (m?.bounced ?? 0) + (m?.complained ?? 0) : -1,
        failed: (m?.failed ?? 0) + (s?.failed ?? 0),
        skipped: s?.skipped ?? 0,
        active: s?.active ?? 0,
      } satisfies Record<Exclude<MessageColumn, "step" | "revenue">, number>,
    };
  });
  rows.sort((a, b) => {
    const order =
      sort.key === "step"
        ? a.name.localeCompare(b.name)
        : sort.key === "revenue"
          ? compareRevenue(a.revenue, b.revenue, currencies)
          : a.values[sort.key] - b.values[sort.key];
    return sort.desc ? -order : order;
  });

  if (isLoading && stats.length === 0) return <div className="h-48 rounded-lg bg-zinc-100 animate-pulse" />;
  if (rows.length === 0) {
    return <p className="py-12 text-center text-sm text-zinc-500">This automation has no steps that send a message.</p>;
  }

  const sortBy = (key: MessageColumn) =>
    setSort((current) => (current.key === key ? { key, desc: !current.desc } : { key, desc: key !== "step" }));
  const header = (key: MessageColumn, label: string, align: "left" | "right", title?: string) => (
    <th key={key} className={`py-3 px-4 font-medium text-${align}`} aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}>
      <button
        type="button"
        onClick={() => sortBy(key)}
        title={title}
        className={`inline-flex items-center gap-1 hover:text-zinc-900 ${sort.key === key ? "text-zinc-900" : ""}`}
      >
        {label}
        {sort.key === key ? (sort.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />) : null}
      </button>
    </th>
  );

  const cell = "py-3 px-4 text-right font-mono";
  const dash = <span className="text-zinc-300">—</span>;
  const withRate = (n: number, of: number | undefined) =>
    n < 0 ? (
      dash
    ) : (
      <>
        {formatNumber(n)}
        {of ? <span className="ml-1 text-xs text-zinc-400">{rate(n, of)}</span> : null}
      </>
    );

  return (
    <Card className="border-zinc-200 overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-zinc-50/60 border-b border-zinc-100 text-zinc-600">
            {header("step", "Step", "left")}
            <th className="text-left py-3 px-4 font-medium">Channel</th>
            {MESSAGE_COLUMNS.map((c) => header(c.key, c.label, "right", c.title))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-50">
          {rows.map(({ step, nodeId, name, channel, m, revenue, values }) => (
            <tr key={nodeId} className="hover:bg-zinc-50/50">
              <td className="py-3 px-4">
                {step ? (
                  <button type="button" className="font-medium text-zinc-900 hover:underline text-left" onClick={() => onOpenStep(nodeId)}>
                    {name}
                  </button>
                ) : (
                  <span className="text-zinc-500">{name}</span>
                )}
              </td>
              <td className="py-3 px-4 text-zinc-600 capitalize">{channel ?? "—"}</td>
              <td className={`${cell} text-zinc-900`}>{formatNumber(values.sent)}</td>
              <td className={`${cell} text-zinc-600`}>{withRate(values.delivered, m?.sent)}</td>
              <td className={`${cell} text-zinc-600`}>{withRate(values.opened, m?.delivered)}</td>
              <td className={`${cell} text-zinc-600`}>{withRate(values.clicked, m?.delivered)}</td>
              <td className={`${cell} text-zinc-900`}>{revenue ? <RevenueCell amounts={revenue} /> : dash}</td>
              <td className={`${cell} ${values.unsubscribed > 0 ? "text-amber-700" : "text-zinc-600"}`}>
                {withRate(values.unsubscribed, m?.delivered)}
              </td>
              <td className={`${cell} ${values.bounced > 0 ? "text-red-600" : "text-zinc-600"}`}>
                {values.bounced < 0 ? dash : formatNumber(values.bounced)}
              </td>
              <td className={`${cell} ${values.failed > 0 ? "text-red-600" : "text-zinc-600"}`}>{formatNumber(values.failed)}</td>
              <td className={`${cell} text-zinc-600`}>{formatNumber(values.skipped)}</td>
              <td className={`${cell} text-zinc-600`}>{formatNumber(values.active)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-4 py-3 text-xs text-zinc-500 border-t border-zinc-100">
        Click a column to sort. Opens and clicks are unique per address and day, as a share of delivered. Revenue: what
        contacts paid within 7 days of their last click, if it was in this email; ordinary renewals are not counted.
        {currencies.length > 1 ? ` Sorted by the amount in ${currencies[0]}, the currency of most payments.` : ""} Bounced
        includes spam reports. Failed: the provider refused the message or the step failed. Skipped: the address is
        blocked, the frequency cap was reached, or the step failed and was set to continue.
      </p>
    </Card>
  );
}

export interface RunsTabProps {
  workflowId: number;
  projectId: number;
  /** The run whose timeline is open (from the address, or a test run just started). */
  openRunId: number | null;
  includeTests: boolean;
  onOpenRunChange: (runId: number | null) => void;
}

/** This automation's runs (and a contact's history across automations). */
export function RunsTab({ workflowId, projectId, openRunId, includeTests, onOpenRunChange }: RunsTabProps) {
  const [view, setView] = useState<"runs" | "contact">("runs");
  return (
    <Card className="p-5 border-zinc-200">
      <div className="flex gap-1 mb-4 border-b border-zinc-200">
        {(["runs", "contact"] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => setView(v)}
            className={`px-3 py-2 text-sm -mb-px border-b-2 ${
              view === v ? "border-zinc-900 text-zinc-900 font-medium" : "border-transparent text-zinc-500"
            }`}
          >
            {v === "runs" ? "This automation" : "Contact history"}
          </button>
        ))}
      </div>
      {view === "runs" ? (
        <WorkflowRunsList
          key={`${openRunId ?? "list"}-${includeTests}`}
          workflowId={workflowId}
          initialRunId={openRunId}
          initialIncludeTests={includeTests}
          onOpenRunChange={onOpenRunChange}
        />
      ) : (
        <ContactRunsLookup projectId={projectId} />
      )}
    </Card>
  );
}

export interface SentTabProps {
  workflowId: number;
  steps: ReportStep[];
  /** Days the workspace keeps its delivery log. */
  retentionDays?: number | null;
  onOpenRun: (runId: number) => void;
}

/** Every message the automation sent, newest first, with its delivery status. */
export function SentTab({ workflowId, steps, retentionDays, onOpenRun }: SentTabProps) {
  const [channel, setChannel] = useState<SentFilter["channel"] | "">("");
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const filter: SentFilter = { ...(channel ? { channel } : {}), cursor: cursors[cursors.length - 1], limit: 50 };
  const { data, isLoading, error } = useWorkflowSent(workflowId, filter);
  const byId = new Map(steps.map((s) => [s.id, s]));

  return (
    <Card className="p-5 border-zinc-200 space-y-3">
      <div className="flex items-center gap-3">
        <select
          className="h-9 rounded-md border border-zinc-200 px-2 text-sm"
          value={channel}
          onChange={(e) => {
            setChannel(e.target.value as SentFilter["channel"] | "");
            setCursors([undefined]);
          }}
          aria-label="Channel"
        >
          <option value="">All channels</option>
          <option value="email">Email</option>
          <option value="sms">SMS</option>
        </select>
        <span className="text-xs text-zinc-500 ml-auto">
          {retentionDays ? `Kept for the last ${retentionDays} days. ` : ""}Email and SMS; team alerts are not listed.
        </span>
      </div>

      {isLoading ? (
        <div className="h-40 rounded-lg bg-zinc-100 animate-pulse" />
      ) : error ? (
        <p className="text-sm text-red-600">{error.message}</p>
      ) : data && data.items.length > 0 ? (
        <div className="overflow-hidden border border-zinc-100 rounded-lg">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-zinc-50/60 border-b border-zinc-100 text-zinc-600">
                <th className="text-left py-2.5 px-3 font-medium">Sent</th>
                <th className="text-left py-2.5 px-3 font-medium">To</th>
                <th className="text-left py-2.5 px-3 font-medium">Step</th>
                <th className="text-left py-2.5 px-3 font-medium">Status</th>
                <th className="text-right py-2.5 px-3 font-medium">Run</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-50">
              {data.items.map((m: WorkflowSentMessage) => (
                <tr key={`${m.channel}-${m.id}`} className="hover:bg-zinc-50/50 align-top">
                  <td className="py-2.5 px-3 text-zinc-600 whitespace-nowrap">{formatTime(m.sentAt)}</td>
                  <td className="py-2.5 px-3">
                    <span className="text-zinc-900">{m.recipient}</span>
                    <span className="ml-2 text-[10px] uppercase tracking-wider text-zinc-400">{m.channel}</span>
                  </td>
                  <td className="py-2.5 px-3 text-zinc-600">{m.nodeId ? stepName(byId.get(m.nodeId), m.nodeId) : "—"}</td>
                  <td className="py-2.5 px-3">
                    <Badge variant={sendStatusBadge(m.status).variant}>{sendStatusBadge(m.status).label}</Badge>
                    {m.error && <p className="mt-1 text-xs text-red-600 max-w-xs break-words">{m.error}</p>}
                  </td>
                  <td className="py-2.5 px-3 text-right">
                    <button type="button" className="text-zinc-600 underline underline-offset-2" onClick={() => onOpenRun(m.runId)}>
                      #{m.runId}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-zinc-500 py-8 text-center">Nothing sent yet.</p>
      )}

      <div className="flex justify-between">
        <Button variant="ghost" size="sm" disabled={cursors.length <= 1} onClick={() => setCursors(cursors.slice(0, -1))}>
          Newer
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!data?.nextCursor}
          onClick={() => data?.nextCursor && setCursors([...cursors, data.nextCursor])}
        >
          Older
        </Button>
      </div>
    </Card>
  );
}
