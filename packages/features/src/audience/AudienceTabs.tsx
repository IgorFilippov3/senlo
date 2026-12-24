// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { useSenloNavigation } from "../layout/navigation-context";

/** Contacts, Segments and Suppressions: the sections of Audience, each its own page. */
export function AudienceTabs({ workspaceId }: { workspaceId: number }) {
  const { paths, pathname, renderLink } = useSenloNavigation();
  const tabs = [
    { href: paths.contacts(workspaceId), label: "Contacts" },
    { href: paths.segments(workspaceId), label: "Segments" },
    { href: paths.suppressions(workspaceId), label: "Suppressions" },
  ];
  return (
    <nav aria-label="Audience" className="flex gap-1 border-b border-zinc-200">
      {tabs.map(({ href, label }) => (
        <React.Fragment key={href}>
          {renderLink(
            href,
            label,
            `-mb-px border-b-2 px-3 py-2 text-sm ${
              pathname.startsWith(href) ? "border-zinc-900 font-medium text-zinc-900" : "border-transparent text-zinc-500 hover:text-zinc-900"
            }`,
          )}
        </React.Fragment>
      ))}
    </nav>
  );
}
