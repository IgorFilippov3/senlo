// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import { Button } from "@senlo/ui";
import { Check, Copy } from "lucide-react";

export interface CodeView {
  id: string;
  label: string;
  code: string;
}

/** The same thing in several languages, one shown at a time, with a copy button. Opens on the first. */
export function CodeTabs({ views }: { views: readonly CodeView[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const view = views.find((v) => v.id === selected) ?? views[0];
  if (!view) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(view.code);
      setCopied(view.code);
    } catch {
      // Clipboard refused (permissions): the code is on screen to copy by hand.
    }
  };

  return (
    <div className="space-y-3 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {views.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={view.id === v.id}
              onClick={() => setSelected(v.id)}
              className={`h-9 rounded-lg border px-3 text-sm font-medium ${
                view.id === v.id ? "border-zinc-400 bg-zinc-100 text-zinc-900" : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300"
              }`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <Button size="sm" onClick={() => void copy()}>
          {copied === view.code ? <Check size={14} className="mr-1.5" /> : <Copy size={14} className="mr-1.5" />}
          {copied === view.code ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-zinc-900 p-4 font-mono text-xs leading-relaxed text-zinc-100">
        {view.code}
      </pre>
    </div>
  );
}
