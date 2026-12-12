import React from "react";
import { CheckCircle2, Clock, LogOut, MailOpen, MousePointerClick, SkipForward, Users, XCircle } from "lucide-react";
import { useNodeStats } from "../BuilderContext";

/**
 * The live counts strip at the bottom of a step card. Its height is
 * `STATS_HEIGHT` in the layout: keep them in step.
 */
export const NodeStats = ({ nodeId }: { nodeId: string }) => {
  const stats = useNodeStats(nodeId);
  if (!stats) return null;
  // An email step's opens and clicks (unique), as a share of what was delivered.
  const email = stats.messages?.channel === "email" && stats.messages.sent > 0 ? stats.messages : null;
  const share = (n: number) => (email && email.delivered > 0 ? ` (${Math.round((n / email.delivered) * 100)}% of delivered)` : "");

  return (
    <div className="flex h-7 items-center gap-3 rounded-b-xl border-t border-gray-100 bg-gray-50/70 px-4 text-[11px] font-medium tabular-nums text-gray-600">
      <span className="flex items-center gap-1" title="Contacts that reached this step">
        <Users size={12} className="text-gray-400" />
        {stats.total}
      </span>
      {stats.active > 0 && (
        <span className="flex items-center gap-1" title="Waiting here">
          <Clock size={12} className="text-violet-500" />
          {stats.active}
        </span>
      )}
      {stats.completed > 0 && (
        <span className="flex items-center gap-1" title="Completed">
          <CheckCircle2 size={12} className="text-emerald-500" />
          {stats.completed}
        </span>
      )}
      {stats.skipped > 0 && (
        <span className="flex items-center gap-1" title="Skipped (blocked contact, or failed and continued)">
          <SkipForward size={12} className="text-amber-500" />
          {stats.skipped}
        </span>
      )}
      {stats.failed > 0 && (
        <span className="flex items-center gap-1" title="Failed">
          <XCircle size={12} className="text-red-500" />
          {stats.failed}
        </span>
      )}
      {(stats.exited ?? 0) > 0 && (
        <span className="flex items-center gap-1" title="Left here early: reached the goal, cancelled, unsubscribed or suppressed">
          <LogOut size={12} className="text-sky-500" />
          {stats.exited}
        </span>
      )}
      {email && (
        <span className="ml-auto flex items-center gap-3">
          <span className="flex items-center gap-1" title={`Opened${share(email.uniqueOpened)}`}>
            <MailOpen size={12} className="text-gray-400" />
            {email.uniqueOpened}
          </span>
          <span className="flex items-center gap-1" title={`Clicked${share(email.uniqueClicked)}`}>
            <MousePointerClick size={12} className="text-gray-400" />
            {email.uniqueClicked}
          </span>
        </span>
      )}
    </div>
  );
};
