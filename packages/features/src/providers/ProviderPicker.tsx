// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import type { ProviderType } from "@senlo/core";
import { Input, ProviderIcon } from "@senlo/ui";
import { Search } from "lucide-react";
import {
  PROVIDER_CHANNEL_LABELS,
  PROVIDER_OPTIONS,
  filterProviderOptions,
  groupProviderOptions,
  type EmailProviderOption,
} from "./catalog";

export interface ProviderPickerProps {
  onPick: (type: ProviderType) => void;
  /** Marked as the current choice. */
  selected?: ProviderType | null;
  /** A search field above the grid. */
  search?: boolean;
  /** Focus the search field when the picker appears (a dialog; not a page). */
  autoFocus?: boolean;
  /**
   * Keep the grid to a fixed height and scroll it, with the search field
   * staying in place above: for a dialog, where a long catalog would
   * otherwise scroll the whole dialog. On a page the page itself scrolls.
   */
  scroll?: boolean;
  /** Cards per row on a wide screen. */
  columns?: 2 | 3;
  options?: EmailProviderOption[];
}

/**
 * The providers as a grid of cards, under a heading per channel (Email,
 * SMS) when there is more than one: one click picks a type. Used as the
 * first step of the provider dialog and as the empty state of the providers
 * page.
 */
export function ProviderPicker({
  onPick,
  selected,
  search = false,
  autoFocus = false,
  scroll = false,
  columns = 3,
  options = PROVIDER_OPTIONS,
}: ProviderPickerProps) {
  const [query, setQuery] = useState("");
  const found = filterProviderOptions(query, options);
  const groups = groupProviderOptions(found);
  // Headings follow the catalog, not the search: they must not come and go while typing.
  const headings = groupProviderOptions(options).length > 1;
  const smtp = options.find((option) => option.type === "SMTP");

  return (
    <div className="space-y-4">
      {search && (
        <div className="relative">
          <Search
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // Enter picks the only match: type a name, press Enter.
              if (e.key === "Enter" && found.length === 1) {
                e.preventDefault();
                onPick(found[0].type);
              }
            }}
            placeholder="Search providers"
            aria-label="Search providers"
            // `.sl-input` is unlayered CSS: a `pl-*` utility would lose to its padding.
            style={{ paddingLeft: "2.25rem" }}
            autoFocus={autoFocus}
          />
        </div>
      )}

      {found.length === 0 ? (
        <div className="rounded-lg border border-dashed border-zinc-200 px-4 py-10 text-center text-sm text-zinc-500">
          <p>No provider matches “{query.trim()}”.</p>
          {smtp && (
            <p className="mt-1">
              Most services also accept mail over SMTP:{" "}
              <button
                type="button"
                className="cursor-pointer font-medium text-zinc-900 underline underline-offset-2"
                onClick={() => onPick(smtp.type)}
              >
                use {smtp.name}
              </button>
              .
            </p>
          )}
        </div>
      ) : (
        <div
          // The padding (undone by the margin) keeps the cards' focus ring from being clipped by the scroll box.
          className={`space-y-5 ${scroll ? "-m-1 max-h-[min(52vh,30rem)] overflow-y-auto overscroll-contain p-1" : ""}`}
        >
          {groups.map((group) => (
            <section key={group.channel} aria-label={`${PROVIDER_CHANNEL_LABELS[group.channel]} providers`}>
              {headings && (
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                  {PROVIDER_CHANNEL_LABELS[group.channel]}
                </h4>
              )}
              <ul className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${columns === 3 ? "lg:grid-cols-3" : ""}`}>
                {group.options.map((option) => {
                  const current = option.type === selected;
                  return (
                    <li key={option.type}>
                      <button
                        type="button"
                        onClick={() => onPick(option.type)}
                        aria-pressed={selected ? current : undefined}
                        className={`flex h-full w-full cursor-pointer items-start gap-3 rounded-lg border p-4 text-left transition-colors hover:border-[color:var(--sl-color-accent)] hover:bg-[color:var(--sl-color-accent-tint)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--sl-color-accent)] ${
                          current
                            ? "border-[color:var(--sl-color-accent)] bg-[color:var(--sl-color-accent-tint)]"
                            : "border-zinc-200 bg-white"
                        }`}
                      >
                        <ProviderIcon type={option.type} tile size={36} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-zinc-900">{option.name}</span>
                          <span className="mt-0.5 block text-xs leading-snug text-zinc-500">{option.description}</span>
                          <span className="mt-2 block text-[11px] font-medium uppercase tracking-wide text-zinc-400">
                            {option.events ? "Delivery events" : "Sent status only"}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
