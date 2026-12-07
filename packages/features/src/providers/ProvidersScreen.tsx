// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { useProviders } from "../data/providers";
import { useSenloDialogs } from "../dialogs/registry";
import { ProvidersView } from "./ProvidersView";

/** The providers page over the data layer and the dialogs. */
export function ProvidersScreen() {
  const email = useProviders();
  const { open: openDialog } = useSenloDialogs();

  return (
    <ProvidersView
      emailProviders={email.data ?? []}
      isLoading={email.isLoading}
      error={email.error?.message}
      onRetry={() => email.refetch()}
      onAddEmailProvider={(type) => openDialog("ADD_PROVIDER", type ? { type } : {})}
      onEditEmailProvider={(provider) => openDialog("EDIT_PROVIDER", { provider })}
      onDeleteEmailProvider={(p) => openDialog("DELETE_PROVIDER", { providerId: p.id, name: p.name })}
    />
  );
}
