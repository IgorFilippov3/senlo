// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus } from "lucide-react";
import { Input } from "@senlo/ui";

const LIST_MAX_HEIGHT = 280;
const LIST_MIN_WIDTH = 280;
const GAP = 4;

/** Where the list goes: under the field, or over it when there is more room there. */
function placeList(field: DOMRect): React.CSSProperties {
  const below = window.innerHeight - field.bottom - GAP * 2;
  const above = field.top - GAP * 2;
  const width = Math.max(field.width, LIST_MIN_WIDTH);
  const left = Math.max(GAP, Math.min(field.left, window.innerWidth - width - GAP));
  return below >= LIST_MAX_HEIGHT || below >= above
    ? { left, width, top: field.bottom + GAP, maxHeight: Math.min(LIST_MAX_HEIGHT, below) }
    : { left, width, bottom: window.innerHeight - field.top + GAP, maxHeight: Math.min(LIST_MAX_HEIGHT, above) };
}

export interface SuggestOption {
  /** What choosing it puts in the field. */
  value: string;
  detail?: string | null;
}

export interface SuggestInputProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  /** The options for what is typed; everything there is while `typed` is empty. */
  match: (typed: string) => SuggestOption[];
  /** A last entry that does something else, e.g. creates what is missing. `isTyping`: the value was typed just now. */
  action?: (isTyping: boolean) => { label: string; onSelect: () => void } | null;
  /** Said in the list when there is nothing to offer and nothing typed. */
  emptyText?: string;
  invalid?: boolean;
  placeholder?: string;
  className?: string;
  "aria-label"?: string;
}

/**
 * A text field with a list of known values. What is typed is the value at
 * once, whether it is in the list or not.
 */
export function SuggestInput({ value, onChange, match, action, emptyText, invalid, placeholder, className, ...rest }: SuggestInputProps) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  // A field that already has a value shows the whole list until something is typed.
  const [isTyping, setIsTyping] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<React.CSSProperties | null>(null);

  const matches = match(isTyping ? value : "");
  const extra = action?.(isTyping) ?? null;
  const hint = matches.length === 0 && !isTyping ? emptyText : undefined;
  const count = matches.length + (extra ? 1 : 0);

  // Fixed to the window, not to the panel: the panel and the settings dialog scroll and would cut the list.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const update = () => inputRef.current && setPlace(placeList(inputRef.current.getBoundingClientRect()));
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [isOpen]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const open = () => {
    if (isOpen) return;
    setIsTyping(false);
    setActive(-1);
    setIsOpen(true);
  };
  const close = () => {
    setIsOpen(false);
    setActive(-1);
  };
  const choose = (index: number) => {
    close();
    const option: SuggestOption | undefined = matches[index];
    if (option) onChange(option.value);
    else extra?.onSelect();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!isOpen) return open();
      if (count === 0) return;
      setActive((i) => (e.key === "ArrowDown" ? (i + 1) % count : (i <= 0 ? count : i) - 1));
    } else if (e.key === "Enter" && isOpen) {
      e.preventDefault();
      if (active >= 0 && active < count) choose(active);
      else close();
    } else if (e.key === "Escape" && isOpen) {
      // Closes the list only, not the dialog the field may be in.
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      close();
    }
  };

  const option = (index: number, key: string, children: React.ReactNode) => (
    <div
      key={key}
      id={`${listId}-${index}`}
      role="option"
      aria-selected={active === index}
      data-index={index}
      className={`cursor-pointer rounded px-2 py-1.5 ${active === index ? "bg-gray-100" : ""}`}
      onMouseMove={() => active !== index && setActive(index)}
      onClick={() => choose(index)}
    >
      {children}
    </div>
  );

  return (
    <>
      <Input
        ref={inputRef}
        value={value}
        placeholder={placeholder}
        className={`font-mono ${className ?? "text-xs"}`}
        autoComplete="off"
        role="combobox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={isOpen && active >= 0 ? `${listId}-${active}` : undefined}
        aria-invalid={invalid || undefined}
        onFocus={open}
        onClick={open}
        onBlur={close}
        onKeyDown={onKeyDown}
        onChange={(e) => {
          open();
          setIsTyping(true);
          setActive(-1);
          onChange(e.target.value.trim());
        }}
        {...rest}
      />
      {isOpen &&
        place &&
        (count > 0 || hint) &&
        createPortal(
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label="Suggestions"
            style={{ position: "fixed", zIndex: "var(--sl-z-dropdown)" as unknown as number, ...place }}
            className="overflow-y-auto rounded-md border border-gray-200 bg-white p-1 text-left shadow-lg"
            // The field keeps the focus, so a click is not a blur that closes the list first.
            onMouseDown={(e) => e.preventDefault()}
          >
            {hint && <p className="px-2 py-1.5 text-[11px] leading-snug text-gray-500">{hint}</p>}
            {matches.map((o, index) =>
              option(
                index,
                o.value,
                <>
                  <span className="block break-all font-mono text-xs text-gray-900">{o.value}</span>
                  {o.detail && <span className="block text-[11px] leading-snug text-gray-500">{o.detail}</span>}
                </>,
              ),
            )}
            {extra &&
              option(
                matches.length,
                "__action__",
                <span className="flex items-center gap-1.5 text-xs font-medium text-gray-900">
                  <Plus size={12} className="shrink-0" />
                  <span className="break-all">{extra.label}</span>
                </span>,
              )}
          </div>,
          document.body,
        )}
    </>
  );
}
