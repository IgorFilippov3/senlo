// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { abVariants } from "@senlo/core";
import { cn } from "@senlo/ui";
import { FlaskConical, Mail, Send } from "lucide-react";
import { useBuilderContext } from "../BuilderContext";
import { AB_CARD_GAP, AB_CARD_HEIGHT, AB_CARD_WIDTH, AB_HEADER_HEIGHT, AB_PADDING } from "../../layout/layoutWorkflow";
import { NodeStats } from "./NodeStats";

/** Each variant's badge colors, by id. */
export const AB_VARIANT_TONES: Record<string, string> = {
  A: "bg-violet-100 text-violet-800",
  B: "bg-orange-100 text-orange-800",
  C: "bg-teal-100 text-teal-800",
  D: "bg-sky-100 text-sky-800",
};

/**
 * An A/B test step: a header and one card per variant (its share, email and
 * subject, active or not). Sized by the layout (`abTestWidth`); the cards
 * match `AB_CARD_*`.
 */
export const AbTestNode = ({ id, data, selected }: NodeProps) => {
  const { triggers, readOnly, abWinners } = useBuilderContext();
  const variants = abVariants(data);
  const winner = abWinners?.[id] ?? null;
  const label = typeof (data as { label?: unknown }).label === "string" && (data as { label: string }).label.trim() !== ""
    ? (data as { label: string }).label
    : "A/B test";

  return (
    <div
      className={cn(
        "rounded-xl border bg-white shadow-[0_1px_2px_rgba(16,24,40,0.05)] transition-[border-color,box-shadow]",
        !readOnly && "cursor-pointer",
        selected
          ? "border-[color:var(--sl-color-accent)] ring-4 ring-[color:var(--sl-color-focus-ring)]"
          : readOnly
            ? "border-gray-200"
            : "border-gray-200 hover:border-gray-300 hover:shadow-[0_2px_6px_rgba(16,24,40,0.08)]",
      )}
    >
      <Handle type="target" position={Position.Top} isConnectable={false} />

      <div className="flex items-center gap-2 px-4 text-[13px] text-gray-700" style={{ height: AB_HEADER_HEIGHT }}>
        <FlaskConical size={15} strokeWidth={1.75} className="text-violet-600" />
        <span className="font-medium truncate">{label}</span>
        {winner && <span className="ml-auto text-[11px] font-medium text-emerald-700">Winner: {winner}</span>}
      </div>

      <div className="flex" style={{ gap: AB_CARD_GAP, padding: `0 ${AB_PADDING}px ${AB_PADDING}px` }}>
        {variants.map((variant) => {
          const trigger = triggers.find((t) => String(t.id) === String(variant.triggerId ?? ""));
          const name =
            (typeof variant.label === "string" && variant.label.trim()) ||
            trigger?.name ||
            (typeof variant.emailRef === "string" && variant.emailRef) ||
            null;
          const active = !winner || winner === variant.id;
          return (
            <div
              key={variant.id}
              className={cn(
                "flex flex-col justify-center rounded-lg border border-gray-200 border-l-4 bg-white px-3",
                active ? "border-l-violet-400" : "border-l-gray-200 opacity-60",
              )}
              style={{ width: AB_CARD_WIDTH, height: AB_CARD_HEIGHT }}
            >
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide">
                <span className={cn("size-1.5 rounded-full", active ? "bg-emerald-500" : "bg-gray-300")} />
                <span className={active ? "text-emerald-700" : "text-gray-400"}>
                  {winner === variant.id ? "Winner" : active ? "Active" : "Inactive"}
                </span>
                <Send size={11} className="ml-auto text-gray-300" />
              </div>
              <div className="mt-1 flex items-center gap-1.5 min-w-0">
                <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold", AB_VARIANT_TONES[variant.id] ?? "bg-gray-100 text-gray-700")}>
                  {variant.id} {Number(variant.weight) || 0}%
                </span>
                <span className={cn("truncate text-[13px] font-medium", name ? "text-gray-900" : "text-gray-400")} title={name ?? undefined}>
                  {name ?? "Choose an email"}
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-1 text-[12px] text-gray-500 min-w-0">
                <Mail size={11} className="shrink-0 text-gray-300" />
                <span className="truncate" title={variant.subject || undefined}>
                  {variant.subject?.trim() ? variant.subject : "Template's subject"}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <NodeStats nodeId={id} />

      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  );
};
