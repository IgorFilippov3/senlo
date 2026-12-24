// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { Users } from "lucide-react";
import { Button, Card, EmptyState, PageHeader } from "@senlo/ui";
import { useImportProgress, useIntegrations } from "../data/integrations";
import { isConnected } from "../integrations/billingConnection";
import { ConnectServiceButtons } from "../integrations/ConnectServiceButtons";
import { useSenloNavigation } from "../layout/navigation-context";
import { useCurrentWorkspace } from "../workspaces/WorkspaceScope";
import { AudienceTabs } from "./AudienceTabs";
import { ContactList } from "./ContactList";

/** Everyone the workspace knows, newest first, with a search by email or name. */
export function ContactsScreen() {
  const workspace = useCurrentWorkspace();
  const isImporting = useImportProgress(workspace.id);
  return (
    <div className="max-w-7xl mx-auto py-10 px-8 space-y-6">
      <PageHeader title="Contacts" description="The people your events and connected services told Senlo about." />
      <AudienceTabs workspaceId={workspace.id} />
      <ContactList projectId={workspace.id} empty={isImporting ? <Importing /> : <NoContacts projectId={workspace.id} />} />
    </div>
  );
}

function Importing() {
  return (
    <Card className="border-zinc-200">
      <EmptyState
        icon={<Users className="h-12 w-12" />}
        title="Bringing your customers in"
        description="They appear here by themselves in a moment. Nobody gets an email."
      />
    </Card>
  );
}

function NoContacts({ projectId }: { projectId: number }) {
  const { paths, renderLink } = useSenloNavigation();
  const { data: integrations } = useIntegrations(projectId);
  const offersServices = integrations && !integrations.some(isConnected);
  return (
    <Card className="border-zinc-200">
      <EmptyState
        icon={<Users className="h-12 w-12" />}
        title="No contacts yet"
        description={
          offersServices
            ? "Connect Stripe or Paddle to bring your customers in, or send an event from your app: whoever it is about appears here."
            : "Send an event from your app: whoever it is about appears here."
        }
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {offersServices && <ConnectServiceButtons projectId={projectId} />}
            {renderLink(
              paths.events(projectId),
              <Button variant="ghost" size="sm">
                How to send an event
              </Button>,
              "",
            )}
          </div>
        }
      />
    </Card>
  );
}
