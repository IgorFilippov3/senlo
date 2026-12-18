// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import {
  AB_MAX_VARIANTS,
  AB_MIN_VARIANTS,
  AB_VARIANT_IDS,
  abVariants,
  evenAbWeights,
  validateAbTestStep,
  type AbVariant,
} from "@senlo/core";
import {
  Button,
  FormField,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  cn,
} from "@senlo/ui";
import { Plus, Trash2 } from "lucide-react";
import { useBuilderContext, type BuilderTrigger } from "./BuilderContext";
import { AB_VARIANT_TONES } from "./nodes/AbTestNode";
import { OnErrorField } from "./OnErrorField";

interface Props {
  data: Record<string, unknown>;
  triggers: BuilderTrigger[];
  onChange: (data: Record<string, unknown>) => void;
  /** Turns the step back into a Send email step (the winner's email, else A's). */
  onEndTest: () => void;
  /** The winner, once chosen on the A/B tests tab. */
  winner?: string | null;
}

/** Variants renumbered A, B, C… in their order (after one is removed). */
function renumber(variants: AbVariant[]): AbVariant[] {
  return variants.map((v, i) => ({ ...v, id: AB_VARIANT_IDS[i] }));
}

/** The A/B test step's settings: each variant's email, subject and share, and the step's label. */
export function AbTestConfig({ data, triggers, onChange, onEndTest, winner }: Props) {
  const { renderEmail } = useBuilderContext();
  const variants = abVariants(data);
  const total = variants.reduce((sum, v) => sum + (Number(v.weight) || 0), 0);
  const problems = validateAbTestStep(data).filter((p) => !p.startsWith("Choose the email"));

  const setVariants = (next: AbVariant[]) => onChange({ variants: next });
  const update = (id: string, patch: Partial<AbVariant>) =>
    setVariants(variants.map((v) => (v.id === id ? { ...v, ...patch } : v)));
  const evenly = (list: AbVariant[]) => {
    const weights = evenAbWeights(list.length);
    return list.map((v, i) => ({ ...v, weight: weights[i] }));
  };

  return (
    <div className="space-y-4">
      {winner && (
        <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          Variant {winner} won: every contact gets it now. The others are kept for the results.
        </p>
      )}

      {variants.map((variant) => (
        <div key={variant.id} className="rounded-lg border border-gray-200 p-3 space-y-3">
          <div className="flex items-center gap-2">
            <span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", AB_VARIANT_TONES[variant.id])}>
              {variant.id}
            </span>
            <Input
              type="number"
              min={0}
              max={100}
              className="h-8 w-20 text-sm"
              value={String(variant.weight ?? 0)}
              onChange={(e) => update(variant.id, { weight: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) })}
              aria-label={`Share of variant ${variant.id}`}
            />
            <span className="text-xs text-gray-500">%</span>
            {variants.length > AB_MIN_VARIANTS && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-auto text-gray-400 hover:text-red-600"
                onClick={() => setVariants(evenly(renumber(variants.filter((v) => v.id !== variant.id))))}
                aria-label={`Remove variant ${variant.id}`}
              >
                <Trash2 size={14} />
              </Button>
            )}
          </div>
          <FormField>
            <Label>Email</Label>
            <Select
              value={variant.triggerId !== undefined ? String(variant.triggerId) : ""}
              onValueChange={(val) => update(variant.id, { triggerId: val })}
            >
              <SelectTrigger>
                <SelectValue placeholder={variant.emailRef ?? "Choose an email"} />
              </SelectTrigger>
              <SelectContent>
                {triggers.length > 0 ? (
                  triggers.map((t) => (
                    <SelectItem key={t.id} value={String(t.id)}>
                      {t.name}
                    </SelectItem>
                  ))
                ) : (
                  <SelectItem value="none" disabled>
                    No emails yet: create a trigger first
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
          </FormField>
          {Number(variant.triggerId) > 0 && renderEmail?.(Number(variant.triggerId), variant.subject)}
          <FormField>
            <Label>Subject</Label>
            <Input
              value={variant.subject ?? ""}
              onChange={(e) => update(variant.id, { subject: e.target.value })}
              placeholder="The template's subject"
            />
          </FormField>
          <FormField>
            <Label>Name</Label>
            <Input
              value={variant.label ?? ""}
              onChange={(e) => update(variant.id, { label: e.target.value })}
              placeholder={variant.id === "A" ? "e.g. Control" : "e.g. Short subject"}
            />
          </FormField>
        </div>
      ))}

      <div className="flex items-center gap-2">
        {variants.length < AB_MAX_VARIANTS && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setVariants(evenly([...variants, { ...variants[variants.length - 1], id: AB_VARIANT_IDS[variants.length], weight: 0, label: undefined }]))
            }
          >
            <Plus size={14} className="mr-1" /> Add variant
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => setVariants(evenly(variants))}>
          Split evenly
        </Button>
        <span className={cn("ml-auto text-xs tabular-nums", total === 100 ? "text-gray-500" : "text-red-600")}>
          {total}% of 100%
        </span>
      </div>
      {problems.length > 0 && (
        <ul className="list-disc pl-4 text-xs text-red-600 space-y-0.5">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-gray-500">
        A contact always gets the same variant. Results and the winner are on the automation's A/B tests tab.
      </p>

      <FormField>
        <Label>Step name</Label>
        <Input
          value={(data.label as string) || ""}
          onChange={(e) => onChange({ label: e.target.value })}
          placeholder="e.g. Welcome email test"
        />
      </FormField>
      <OnErrorField type="action" value={data.onError} onChange={(onError) => onChange({ onError })} />

      <Button variant="outline" className="w-full" onClick={onEndTest}>
        End test: keep {winner ? `variant ${winner}` : "variant A"} as a Send email step
      </Button>
    </div>
  );
}
