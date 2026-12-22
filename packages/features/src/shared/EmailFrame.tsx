// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";

/**
 * An email in a frame of its own: no scripts, and its links open nowhere. In
 * a frame without permissions a new tab is refused, where a plain link would
 * load the site in the frame.
 */
export function EmailFrame({ title, html, className = "" }: { title: string; html: string; className?: string }) {
  return (
    <iframe
      title={`Email ${title}`}
      sandbox=""
      srcDoc={html.replace(/<head[^>]*>/i, (head) => `${head}<base target="_blank">`)}
      className={`w-full rounded-lg border border-zinc-200 bg-white ${className}`}
    />
  );
}
