// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import {
  abVariants,
  type WorkflowAbTestReport,
  type WorkflowAbVariantResult,
  type WorkflowStatus,
} from "@senlo/core";
import { Badge, Button, Card } from "@senlo/ui";
import { FlaskConical, Mail, Trophy } from "lucide-react";
import { useSelectAbWinner, useWorkflowAbTests } from "../data/workflows";
import { RevenueCell } from "./revenueText";
import type { ReportStep } from "./WorkflowReportTabs";

/** Delivered a variant needs before its difference to A means anything. */
export const AB_MIN_DELIVERED = 100;

/** Each variant's badge colors (as on the canvas). */
const TONES: Record<string, string> = {
  A: "bg-violet-100 text-violet-800",
  B: "bg-orange-100 text-orange-800",
  C: "bg-teal-100 text-teal-800",
  D: "bg-sky-100 text-sky-800",
};

const formatNumber = (n: number) => n.toLocaleString();
const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : 0);
const percent = (r: number) => `${(r * 100).toFixed(1)}%`;
const formatDate = (value: Date | string | null | undefined) =>
  value ? new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" }) : "—";

/** The rates the summary compares. */
function ratesOf(v: WorkflowAbVariantResult) {
  return {
    open: ratio(v.uniqueOpened, v.delivered),
    click: ratio(v.uniqueClicked, v.delivered),
    conversion: ratio(v.converted, v.entered),
  };
}

/** A variant's difference to A, in percentage points; grey while either has too few deliveries. */
function Delta({ value, base, enough }: { value: number; base: number; enough: boolean }) {
  const points = (value - base) * 100;
  const text = `${points >= 0 ? "+" : ""}${points.toFixed(1)} pts`;
  if (!enough) {
    return (
      <span className="ml-2 rounded px-1.5 py-0.5 text-[11px] bg-zinc-100 text-zinc-400" title={`Fewer than ${AB_MIN_DELIVERED} delivered: too few to tell`}>
        {text} · few data
      </span>
    );
  }
  const tone = points > 0 ? "bg-emerald-50 text-emerald-700" : points < 0 ? "bg-red-50 text-red-700" : "bg-zinc-100 text-zinc-600";
  return <span className={`ml-2 rounded px-1.5 py-0.5 text-[11px] font-medium ${tone}`}>{text}</span>;
}

export interface AbTestsTabProps {
  workflowId: number;
  status: WorkflowStatus;
  /** The canvas's steps: the tests' variants (email, subject, weight) as they are now. */
  steps: ReportStep[];
  triggers: Array<{ id: number; name: string }>;
  /** Conversion counts the goal; without one the winner metric is clicks. */
  hasGoal: boolean;
  onOpenStep: (nodeId: string) => void;
  /** Turns the test back into a Send email step (the winner's, else A's) on the canvas. */
  onEndTest: (nodeId: string, winner: string | null) => void;
}

/** The automation's A/B tests: each test's variants, the winner, and how every variant did. */
export function AbTestsTab({ workflowId, status, steps, triggers, hasGoal, onOpenStep, onEndTest }: AbTestsTabProps) {
  const { data, isLoading, error } = useWorkflowAbTests(workflowId, { refetchInterval: status === "ACTIVE" ? 10000 : undefined });
  const select = useSelectAbWinner(workflowId);

  if (isLoading) return <div className="h-48 rounded-lg bg-zinc-100 animate-pulse" />;
  if (error) return <p className="text-sm text-red-600">{error.message}</p>;
  if (!data || data.length === 0) {
    return (
      <Card className="p-10 border-zinc-200 text-center">
        <FlaskConical size={28} className="mx-auto text-zinc-300" />
        <p className="mt-3 text-sm font-medium text-zinc-900">No A/B tests yet</p>
        <p className="mt-1 text-sm text-zinc-500">
          Add an A/B test step on the Workflow tab, or open a Send email step and turn it into one. Save the
          automation to see it here.
        </p>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {select.error && <p className="text-sm text-red-600">{select.error.message}</p>}
      {data.map((test) => (
        <AbTestCard
          key={test.nodeId}
          test={test}
          step={steps.find((s) => s.id === test.nodeId)}
          triggers={triggers}
          hasGoal={hasGoal}
          busy={select.isPending}
          onSelect={(winner) => select.mutate({ nodeId: test.nodeId, winner })}
          onOpenStep={() => onOpenStep(test.nodeId)}
          onEndTest={() => onEndTest(test.nodeId, test.state?.winner ?? null)}
        />
      ))}
    </div>
  );
}

function AbTestCard({
  test,
  step,
  triggers,
  hasGoal,
  busy,
  onSelect,
  onOpenStep,
  onEndTest,
}: {
  test: WorkflowAbTestReport;
  step: ReportStep | undefined;
  triggers: Array<{ id: number; name: string }>;
  hasGoal: boolean;
  busy: boolean;
  onSelect: (winner: string | null) => void;
  onOpenStep: () => void;
  onEndTest: () => void;
}) {
  const winner = test.state?.winner ?? null;
  const variants = abVariants(step?.data);
  const label = (step?.data as { label?: unknown } | undefined)?.label;
  const name = typeof label === "string" && label.trim() !== "" ? label : "A/B test";
  const results = new Map(test.variants.map((v) => [v.id, v]));
  const base = results.get("A");
  const baseRates = base ? ratesOf(base) : null;

  const statusBadge = winner ? (
    <Badge variant="success">Winner: {winner}</Badge>
  ) : test.state ? (
    <Badge variant="success">Running</Badge>
  ) : (
    <Badge variant="secondary">Not started</Badge>
  );

  return (
    <Card className="border-zinc-200 overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 px-5 py-4 border-b border-zinc-100">
        {statusBadge}
        <button type="button" className="text-sm font-semibold text-zinc-900 hover:underline" onClick={onOpenStep}>
          {name}
        </button>
        <span className="text-sm text-zinc-500">
          {test.state ? `Started ${formatDate(test.state.startedAt)}` : "Starts when the first contact reaches the step"}
          {test.state?.winnerAt ? ` · winner picked ${formatDate(test.state.winnerAt)}` : ""}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={onOpenStep}>
            Open in workflow
          </Button>
          <Button variant="outline" size="sm" className="text-red-600 border-red-200 hover:bg-red-50" onClick={onEndTest}>
            End A/B test
          </Button>
        </div>
      </div>

      <div className="px-5 py-4 space-y-3 border-b border-zinc-100">
        <h3 className="text-sm font-semibold text-zinc-900">Variations</h3>
        {variants.map((variant) => {
          const active = !winner || winner === variant.id;
          const trigger = triggers.find((t) => String(t.id) === String(variant.triggerId ?? ""));
          const title = variant.label?.trim() || trigger?.name || variant.emailRef || "No email chosen";
          return (
            <div key={variant.id} className="flex flex-wrap items-center gap-4">
              <span className={`flex w-20 items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide ${active ? "text-emerald-700" : "text-zinc-400"}`}>
                <span className={`size-1.5 rounded-full ${active ? "bg-emerald-500" : "bg-zinc-300"}`} />
                {winner === variant.id ? "Winner" : active ? "Active" : "Inactive"}
              </span>
              <div className={`flex min-w-[280px] max-w-md flex-1 items-center gap-3 rounded-lg border border-zinc-200 border-l-4 px-3 py-2 ${active ? "border-l-violet-400" : "border-l-zinc-200 opacity-60"}`}>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${TONES[variant.id] ?? "bg-zinc-100"}`}>
                      {variant.id} {Number(variant.weight) || 0}%
                    </span>
                    <span className="truncate text-sm font-medium text-zinc-900">{title}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1 text-xs text-zinc-500">
                    <Mail size={11} className="text-zinc-300" />
                    <span className="truncate">{variant.subject?.trim() ? variant.subject : "Template's subject"}</span>
                  </div>
                </div>
              </div>
              {winner === variant.id ? (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => onSelect(null)}>
                  Undo winner
                </Button>
              ) : (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => onSelect(variant.id)}>
                  <Trophy size={14} className="mr-1.5" /> Select winner
                </Button>
              )}
            </div>
          );
        })}
        {winner && (
          <p className="text-xs text-zinc-500">
            Every contact who reaches the step now gets variant {winner}. Runs that already passed it keep their variant.
          </p>
        )}
      </div>

      <div className="px-5 py-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-zinc-900">Performance summary</h3>
          <span className="text-xs text-zinc-500">
            Pick the winner by {hasGoal ? "conversion (the goal)" : "clicks (set a goal to compare conversion)"} · since the test started
          </span>
        </div>
        <div className="overflow-x-auto border border-zinc-100 rounded-lg">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-zinc-50/60 border-b border-zinc-100 text-zinc-600">
                <th className="text-left py-3 px-4 font-medium">Variation</th>
                <th className="text-right py-3 px-4 font-medium">Delivered</th>
                <th className="text-left py-3 px-4 font-medium">Open rate</th>
                <th className={`text-left py-3 px-4 font-medium ${!hasGoal ? "text-zinc-900" : ""}`}>Clicks</th>
                <th className={`text-left py-3 px-4 font-medium ${hasGoal ? "text-zinc-900" : ""}`}>Conversion rate</th>
                <th className="text-right py-3 px-4 font-medium">Revenue</th>
                <th className="text-right py-3 px-4 font-medium">Unsub.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-50">
              {variants.map((variant) => {
                const r = results.get(variant.id) ?? {
                  id: variant.id, entered: 0, converted: 0, sent: 0, delivered: 0, uniqueOpened: 0, uniqueClicked: 0, unsubscribed: 0, revenue: [],
                };
                const rates = ratesOf(r);
                const compare = variant.id !== "A" && base && baseRates;
                const enough = !!base && base.delivered >= AB_MIN_DELIVERED && r.delivered >= AB_MIN_DELIVERED;
                return (
                  <tr key={variant.id}>
                    <td className="py-3 px-4">
                      <span className={`mr-2 rounded px-1.5 py-0.5 text-[11px] font-semibold ${TONES[variant.id] ?? "bg-zinc-100"}`}>{variant.id}</span>
                      <span className="text-zinc-900">{variant.id === "A" ? "Original" : "Variation"}</span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-zinc-900">{formatNumber(r.delivered)}</td>
                    <td className="py-3 px-4">
                      <div className="flex items-center">
                        <span className="font-mono">{percent(rates.open)}</span>
                        {compare && <Delta value={rates.open} base={baseRates.open} enough={enough} />}
                      </div>
                      <div className="text-xs text-zinc-500">{formatNumber(r.uniqueOpened)} opened</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center">
                        <span className="font-mono">{percent(rates.click)}</span>
                        {compare && <Delta value={rates.click} base={baseRates.click} enough={enough} />}
                      </div>
                      <div className="text-xs text-zinc-500">{formatNumber(r.uniqueClicked)} clicked</div>
                    </td>
                    <td className="py-3 px-4">
                      {hasGoal ? (
                        <>
                          <div className="flex items-center">
                            <span className="font-mono">{percent(rates.conversion)}</span>
                            {compare && <Delta value={rates.conversion} base={baseRates.conversion} enough={enough} />}
                          </div>
                          <div className="text-xs text-zinc-500">
                            {formatNumber(r.converted)} of {formatNumber(r.entered)} converted
                          </div>
                        </>
                      ) : (
                        <span className="text-xs text-zinc-400">No goal</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-zinc-900">
                      <RevenueCell amounts={r.revenue} entered={r.entered} />
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-zinc-600">{formatNumber(r.unsubscribed)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-zinc-500">
          Opens and clicks are unique per address and day, as a share of delivered; conversion is the share of runs that
          got the variant and reached the goal. Revenue is what was paid within 7 days of a click in the variant; it does
          not decide the winner. A difference to A is grey until both have {AB_MIN_DELIVERED} delivered.
          Test runs are not counted.
        </p>
      </div>
    </Card>
  );
}
