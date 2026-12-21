// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import type { IntegrationProvider, IntegrationWebhook, IntegrationWebhookOutcome } from "@senlo/core";
import { Badge, type BadgeProps } from "@senlo/ui";
import { useIntegrationWebhooks } from "../data/integrations";
import { LoadingState } from "../shared/Loading";
import { timeAgo } from "../shared/timeAgo";

const OUTCOMES: Record<IntegrationWebhookOutcome, { label: string; variant: BadgeProps["variant"] }> = {
  processed: { label: "Processed", variant: "success" },
  ignored: { label: "Not needed", variant: "secondary" },
  failed: { label: "Failed", variant: "error" },
};

/** What became of it in Senlo: an event, an update of the contact, or neither. */
function resultText({ outcome, event }: IntegrationWebhook): string | null {
  if (event) return event;
  return outcome === "processed" ? "Contact updated" : null;
}

/** What the service sent lately and what became of it: the first place to look when an email did not go out. */
export function RecentWebhooks({ projectId, provider, serviceName }: { projectId: number; provider: IntegrationProvider; serviceName: string }) {
  const { data, isLoading, error } = useIntegrationWebhooks(projectId, provider);

  if (isLoading) return <LoadingState label="Loading webhooks..." />;
  if (error) return <p className="text-sm text-red-600">{error.message}</p>;
  if (!data?.length) {
    return (
      <p className="text-sm text-zinc-600">
        Nothing yet. The next trial, payment or cancellation in {serviceName} shows up here.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-200">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-zinc-200 bg-zinc-50/80 text-zinc-700">
            <th className="px-4 py-2.5 font-semibold">From {serviceName}</th>
            <th className="px-4 py-2.5 font-semibold">In Senlo</th>
            <th className="px-4 py-2.5 font-semibold">Result</th>
            <th className="px-4 py-2.5 font-semibold">Received</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {data.map((webhook) => (
            <tr key={webhook.id} className="align-top">
              <td className="px-4 py-3">
                <p className="break-all font-mono text-zinc-900">{webhook.type}</p>
                <p className="mt-0.5 break-all font-mono text-xs text-zinc-500">{webhook.externalId}</p>
              </td>
              <td className={`px-4 py-3 ${webhook.event ? "break-all font-mono text-zinc-900" : "text-zinc-600"}`}>{resultText(webhook)}</td>
              <td className="max-w-xs px-4 py-3">
                <Badge variant={OUTCOMES[webhook.outcome].variant}>{OUTCOMES[webhook.outcome].label}</Badge>
                {webhook.detail && <p className="mt-1 text-xs text-zinc-600">{webhook.detail}</p>}
              </td>
              <td className="whitespace-nowrap px-4 py-3 text-zinc-600">{timeAgo(webhook.receivedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
