// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { Button } from "@senlo/ui";
import { ConnectServiceDialog } from "./ConnectServiceDialog";
import { INTEGRATION_SERVICES, type IntegrationServiceInfo } from "./services";

/** "Connect Stripe", "Connect Paddle": the key is asked for right here, without leaving the page. */
export function ConnectServiceButtons({
  projectId,
  services = INTEGRATION_SERVICES,
}: {
  projectId: number;
  services?: readonly IntegrationServiceInfo[];
}) {
  const [open, setOpen] = useState<IntegrationServiceInfo | null>(null);
  return (
    <div className="flex flex-wrap gap-2">
      {services.map((service) => (
        <Button key={service.provider} variant="outline" size="sm" onClick={() => setOpen(service)}>
          Connect {service.name}
        </Button>
      ))}
      {open && <ConnectServiceDialog service={open} projectId={projectId} isReconnect={false} onClose={() => setOpen(null)} />}
    </div>
  );
}
