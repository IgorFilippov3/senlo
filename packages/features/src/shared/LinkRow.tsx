// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { useSenloNavigation } from "../layout/navigation-context";

/** The link in a `LinkRow`'s first cell: underlined while the mouse is anywhere on the row. */
export const LINK_ROW_LINK = "font-medium text-zinc-900 underline-offset-4 hover:underline group-hover/row:underline";

/**
 * A table row that opens a page wherever it is clicked. It is for the mouse:
 * the first cell keeps a real link for the keyboard, screen readers and new tabs.
 */
export function LinkRow({ href, children }: { href: string; children: React.ReactNode }) {
  const { push } = useSenloNavigation();
  return (
    <tr
      className="group/row cursor-pointer transition-colors hover:bg-zinc-50/50"
      onClick={(e) => {
        if ((e.target as Element).closest("a")) return; // the link opens it itself
        if (window.getSelection()?.toString()) return; // text is being selected, to copy
        if (e.metaKey || e.ctrlKey) window.open(href, "_blank", "noopener");
        else push(href);
      }}
    >
      {children}
    </tr>
  );
}
