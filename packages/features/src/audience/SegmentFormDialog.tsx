// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useEffect, useState } from "react";
import { validateConditionGroup, type ConditionGroup, type Segment } from "@senlo/core";
import { newRule } from "@senlo/automation-builder/rules";
import { Button, Dialog, FormField, Input } from "@senlo/ui";
import { useSaveSegment, useSegmentPreview } from "../data/segments";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { SegmentRulesEditor } from "./SegmentRulesEditor";
import { SEGMENT_STARTERS } from "./segmentText";

const PREVIEW_DELAY_MS = 500;

export interface SegmentFormDialogProps {
  projectId: number;
  /** The segment to edit; without one, a new segment. */
  segment?: Segment;
  onClose: () => void;
  onSaved: (segment: Segment) => void;
}

/** A segment's name and rules, with how many contacts match them now. */
export function SegmentFormDialog({ projectId, segment, onClose, onSaved }: SegmentFormDialogProps) {
  const [name, setName] = useState(segment?.name ?? "");
  const [rules, setRules] = useState<ConditionGroup>(segment?.rules ?? { op: "and", rules: [newRule("contact")] });
  const save = useSaveSegment(projectId, segment?.id);

  return (
    <Dialog
      isOpen
      onClose={onClose}
      size="xl"
      title={segment ? "Edit segment" : "New segment"}
      description="People come in and go out by themselves, as their data and what they do change."
    >
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ name, rules }, { onSuccess: onSaved });
        }}
      >
        {!segment && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-zinc-600">Start from</span>
            {SEGMENT_STARTERS.map((starter) => (
              <Button
                key={starter.name}
                variant="outline"
                size="sm"
                onClick={() => {
                  setName(starter.name);
                  setRules(starter.rules);
                  save.reset();
                }}
              >
                {starter.name}
              </Button>
            ))}
          </div>
        )}
        <FormField label="Name" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Active on Pro" maxLength={100} required autoFocus />
        </FormField>
        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-medium text-zinc-900">Who is in it</legend>
          <SegmentRulesEditor projectId={projectId} rules={rules} onChange={setRules} />
        </fieldset>
        <FormErrorBanner error={save.error?.message} />
        <div className="flex flex-wrap items-center gap-3">
          <Preview projectId={projectId} rules={rules} />
          <Button className="ml-auto" variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Saving..." : segment ? "Save" : "Create segment"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Preview({ projectId, rules }: { projectId: number; rules: ConditionGroup }) {
  const [settled, setSettled] = useState(rules);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(rules), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [rules]);
  const complete = validateConditionGroup(rules, "segment").length === 0;
  const usable = validateConditionGroup(settled, "segment").length === 0;
  const { data, error, isFetching } = useSegmentPreview(projectId, usable ? settled : null);

  const text = !complete
    ? "Fill in the rules to see who matches."
    : error
      ? error.message
      : !data
        ? "Counting..."
        : data.complete
          ? `${data.matching.toLocaleString("en-US")} ${data.matching === 1 ? "contact matches" : "contacts match"} now`
          : `${data.matching.toLocaleString("en-US")} of the newest ${data.checked.toLocaleString("en-US")} contacts match now`;
  return (
    <p role="status" className={`text-sm text-zinc-600 ${complete && (isFetching || settled !== rules) ? "opacity-60" : ""}`}>
      {text}
    </p>
  );
}
