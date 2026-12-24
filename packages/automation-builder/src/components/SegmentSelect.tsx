// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@senlo/ui";
import type { BuilderSegment } from "./BuilderContext";

/** One of the workspace's segments. */
export function SegmentSelect({
  segments,
  value,
  onChange,
  className,
}: {
  segments: BuilderSegment[];
  value: unknown;
  onChange: (segmentId: number) => void;
  className?: string;
}) {
  if (segments.length === 0) {
    return <p className="text-xs text-gray-600">This workspace has no segments yet. Make one under Audience, then choose it here.</p>;
  }
  return (
    <Select value={value ? String(value) : undefined} onValueChange={(id) => onChange(Number(id))}>
      <SelectTrigger className={className} aria-label="Segment">
        <SelectValue placeholder="Choose a segment" />
      </SelectTrigger>
      <SelectContent>
        {segments.map((s) => (
          <SelectItem key={s.id} value={String(s.id)}>
            {s.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
