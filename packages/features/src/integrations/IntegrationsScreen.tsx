// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import type { PublicIntegration } from "@senlo/core";
import { Badge, Button, Card, PageHeader, ProviderIcon } from "@senlo/ui";
import { useDisconnectIntegration, useImportCustomers, useIntegrations } from "../data/integrations";
import { useLifecyclePlan } from "../data/lifecycle-plan";
import { useSenloNavigation } from "../layout/navigation-context";
import { ConfirmDialog } from "../shared/ConfirmDialog";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { LoadingState } from "../shared/Loading";
import { timeAgo } from "../shared/timeAgo";
import { useCurrentWorkspace } from "../workspaces/WorkspaceScope";
import { isConnected } from "./billingConnection";
import { ConnectServiceDialog } from "./ConnectServiceDialog";
import { RecentWebhooks } from "./RecentWebhooks";
import { INTEGRATION_SERVICES, type IntegrationServiceInfo } from "./services";
import { WebsiteTrackingCard } from "./WebsiteTrackingCard";

const LINK = "font-medium text-zinc-900 underline underline-offset-4";

/** The services that send events to the workspace by themselves, each on a card of its own. */
export function IntegrationsScreen() {
  const workspace = useCurrentWorkspace();
  const { data, isLoading, error } = useIntegrations(workspace.id);

  return (
    <div className="max-w-7xl mx-auto py-10 px-8 space-y-8">
      <PageHeader
        title="Integrations"
        description="Services and your website send events to Senlo by themselves, so automations and segments work without code in your app."
      />
      <StarterAutomationsHint projectId={workspace.id} integrations={data} />
      {error ? (
        <p className="text-sm text-red-600">{error.message}</p>
      ) : isLoading ? (
        <LoadingState label="Loading integrations..." />
      ) : (
        INTEGRATION_SERVICES.map((service) => (
          <ServiceCard
            key={service.provider}
            service={service}
            projectId={workspace.id}
            integration={data?.find((i) => i.provider === service.provider)}
          />
        ))
      )}
      <WebsiteTrackingCard projectId={workspace.id} />
    </div>
  );
}

/** What to do once a service is connected, until something was picked or turned down. */
function StarterAutomationsHint({ projectId, integrations }: { projectId: number; integrations: PublicIntegration[] | undefined }) {
  const { paths, renderLink } = useSenloNavigation();
  const { data: plan } = useLifecyclePlan(projectId);
  const connected = INTEGRATION_SERVICES.filter((s) => integrations?.some((i) => i.provider === s.provider && isConnected(i)));
  if (connected.length === 0 || !plan || plan.hidden || plan.items.every((i) => i.workflow)) return null;
  return (
    <Card className="border-zinc-200 p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-2xl space-y-1">
          <h2 className="text-lg font-semibold text-zinc-900">
            {connected.map((s) => s.name).join(" and ")} {connected.length === 1 ? "is" : "are"} connected. What should your customers get?
          </h2>
          <p className="text-sm text-zinc-600">
            Pick from ready-made automations for trials, new customers, failed payments and cancellations. Their emails are written already.
          </p>
        </div>
        {renderLink(paths.automations(projectId), <Button>Choose automations</Button>, "")}
      </div>
    </Card>
  );
}

function StatusBadge({ integration }: { integration: PublicIntegration }) {
  if (integration.configUnreadable || integration.status === "pending") return <Badge variant="warning">Needs a key</Badge>;
  return integration.status === "error" ? <Badge variant="error">Needs attention</Badge> : <Badge variant="success">Connected</Badge>;
}

interface ServiceProps<T> {
  service: IntegrationServiceInfo;
  projectId: number;
  integration: T;
}

function ServiceCard({ service, projectId, integration }: ServiceProps<PublicIntegration | undefined>) {
  const { provider, name } = service;
  const { paths, renderLink } = useSenloNavigation();
  const disconnect = useDisconnectIntegration(projectId, provider);
  const [open, setOpen] = useState<"connect" | "disconnect" | null>(null);
  const closeDisconnect = () => {
    if (disconnect.isError) disconnect.reset();
    setOpen(null);
  };
  const leftAtService = !integration && disconnect.data?.webhookRemoved === false;

  return (
    <Card className="space-y-6 border-zinc-200 p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ProviderIcon type={provider} size={28} className="mr-1" />
            <h2 className="text-lg font-semibold text-zinc-900">{name}</h2>
            {integration && <StatusBadge integration={integration} />}
            {integration?.testMode && <Badge variant="outline">{service.testBadge}</Badge>}
          </div>
          <p className="text-sm text-zinc-600">
            Trials, payments, failed payments and cancellations start your automations. Each customer&apos;s plan, monthly revenue and status
            are kept on their contact.
          </p>
        </div>
        <div className="flex gap-2">
          {integration ? (
            <>
              <Button variant="ghost" onClick={() => setOpen("disconnect")}>
                Disconnect
              </Button>
              <Button variant="outline" onClick={() => setOpen("connect")}>
                Replace key
              </Button>
            </>
          ) : (
            <Button onClick={() => setOpen("connect")}>Connect {name}</Button>
          )}
        </div>
      </div>

      {leftAtService && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {name} is disconnected, but Senlo could not delete its webhook in {name}. {service.removeWebhook}
        </p>
      )}

      {integration && (
        <>
          <FormErrorBanner
            error={
              integration.configUnreadable
                ? "The stored key cannot be read, because the server's SECRETS_KEY has changed. Replace the key to go on."
                : integration.lastError
            }
          />
          <dl className="flex flex-wrap gap-x-10 gap-y-3 text-sm">
            {integration.keyHint && (
              <div>
                <dt className="text-zinc-500">API key</dt>
                <dd className="font-mono text-zinc-900">{integration.keyHint}</dd>
              </div>
            )}
            <div>
              <dt className="text-zinc-500">Connected</dt>
              <dd className="text-zinc-900">{timeAgo(integration.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-zinc-500">Last webhook</dt>
              <dd className="text-zinc-900">{integration.lastEventAt ? timeAgo(integration.lastEventAt) : "None yet"}</dd>
            </div>
          </dl>
          <p className="text-sm text-zinc-600">
            See what each event means on the {renderLink(paths.events(projectId), "Events", LINK)} page, or{" "}
            {renderLink(paths.newAutomation(projectId), "create an automation", LINK)} on one of them.
          </p>
          <CustomerImport service={service} projectId={projectId} integration={integration} />
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-zinc-900">Recent webhooks</h3>
            <RecentWebhooks projectId={projectId} provider={provider} serviceName={name} />
          </section>
        </>
      )}

      {open === "connect" && (
        <ConnectServiceDialog service={service} projectId={projectId} isReconnect={!!integration} onClose={() => setOpen(null)} />
      )}
      <ConfirmDialog
        isOpen={open === "disconnect"}
        onClose={closeDisconnect}
        title={`Disconnect ${name}?`}
        description={`Senlo deletes the key and its webhook in ${name}. Contacts and automations stay, but ${name}'s events no longer start them.`}
        confirmLabel="Disconnect"
        pendingLabel="Disconnecting..."
        isPending={disconnect.isPending}
        error={disconnect.error?.message}
        onConfirm={() => disconnect.mutate(undefined, { onSuccess: () => setOpen(null) })}
      />
    </Card>
  );
}

const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** The customers already at the service, brought in as contacts once, without emails or automations. */
function CustomerImport({ service: { provider, name }, projectId, integration }: ServiceProps<PublicIntegration>) {
  const start = useImportCustomers(projectId, provider);
  const state = integration.customerImport;
  const usable = !integration.configUnreadable && integration.status !== "pending";

  let text: string;
  if (!state) text = `Your ${name} customers are not in Senlo yet.`;
  else if (state.status === "running") text = `Importing your ${name} customers: ${plural(state.contacts, "contact")} so far.`;
  else if (state.status === "done")
    text = `${plural(state.contacts, "customer")} imported ${timeAgo(state.finishedAt ?? state.startedAt)}${
      state.skipped ? `, ${plural(state.skipped, "customer")} without an email left out` : ""
    }.`;
  else text = `The import stopped after ${plural(state.contacts, "contact")}.`;

  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-zinc-900">Customers</h3>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-600">
          {text} Each customer with a subscription becomes a contact with their plan, monthly revenue and status. Nobody gets an email.
        </p>
        {state?.status !== "running" && usable && (
          <Button variant="outline" size="sm" onClick={() => start.mutate()} disabled={start.isPending}>
            {start.isPending ? "Starting..." : state ? "Import again" : "Import customers"}
          </Button>
        )}
      </div>
      <FormErrorBanner error={start.error?.message ?? (state?.status === "failed" ? state.error : null)} />
    </section>
  );
}
