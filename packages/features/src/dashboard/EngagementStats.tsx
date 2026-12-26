"use client";

import React from "react";
import { Coins, Eye, MousePointer2 } from "lucide-react";
import { Card } from "@senlo/ui";
import { DASHBOARD_REVENUE_DAYS, type DashboardStats, type WorkflowRevenue } from "@senlo/core";
import { moneyText, otherMoneyText } from "../automations/revenueText";

export interface EngagementStatsProps {
  stats?: DashboardStats;
  /** What the automations earned. The card shows once there is something, or a service that may bring it. */
  revenue?: WorkflowRevenue | null;
}

export function EngagementStats({ stats, revenue }: EngagementStatsProps) {
  const openRate = stats?.totalSent
    ? ((stats.opened / stats.totalSent) * 100).toFixed(1)
    : "0.0";
  const clickRate = stats?.totalSent
    ? ((stats.clicked / stats.totalSent) * 100).toFixed(1)
    : "0.0";

  const [main, ...others] = revenue?.amounts ?? [];
  const showRevenue = !!main || !!revenue?.connected;

  return (
    <div className={`grid grid-cols-1 gap-4 ${showRevenue ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
      <Card className="p-4 border-zinc-200 flex items-center gap-4">
        <div className="w-12 h-12 rounded-full bg-[color:var(--sl-color-accent-tint)] flex items-center justify-center text-[color:var(--sl-color-accent-hover)] shrink-0">
          <Eye size={24} />
        </div>
        <div>
          <p className="text-sm font-medium text-zinc-500">Average Open Rate</p>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold text-zinc-900">
              {openRate}%
            </span>
            <span className="text-xs text-zinc-400">
              {stats?.opened} opens
            </span>
          </div>
        </div>
      </Card>
      <Card className="p-4 border-zinc-200 flex items-center gap-4">
        <div className="w-12 h-12 rounded-full bg-[color:var(--sl-color-accent-tint)] flex items-center justify-center text-[color:var(--sl-color-accent-hover)] shrink-0">
          <MousePointer2 size={24} />
        </div>
        <div>
          <p className="text-sm font-medium text-zinc-500">
            Average Click Rate
          </p>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold text-zinc-900">
              {clickRate}%
            </span>
            <span className="text-xs text-zinc-400">
              {stats?.clicked} clicks
            </span>
          </div>
        </div>
      </Card>
      {showRevenue && (
        <Card className="p-4 border-zinc-200 flex items-center gap-4" title="Paid within 7 days of a click in an automation's email">
          <div className="w-12 h-12 rounded-full bg-[color:var(--sl-color-accent-tint)] flex items-center justify-center text-[color:var(--sl-color-accent-hover)] shrink-0">
            <Coins size={24} />
          </div>
          <div>
            <p className="text-sm font-medium text-zinc-500">Automation Revenue</p>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-2xl font-bold text-zinc-900">{main ? moneyText(main) : "0"}</span>
              <span className="text-xs text-zinc-400">
                {[otherMoneyText(others), `last ${DASHBOARD_REVENUE_DAYS} days`, revenue?.testMode ? "test mode" : ""].filter(Boolean).join(" · ")}
              </span>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
