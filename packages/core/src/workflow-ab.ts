// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The A/B test step (`ab_test`): an email step with two to four variants,
 * each its own email (a trigger: template and sender) and subject. A
 * contact gets one variant, picked from the contact and the step by the
 * variants' weights, so the same contact always gets the same one. Once a
 * winner is chosen (kept outside the graph, `workflow_ab_tests`), every
 * contact gets the winner. Isomorphic: the builder checks the same rules.
 */

/** Variant ids, in order: a test has the first two to four. */
export const AB_VARIANT_IDS = ["A", "B", "C", "D"] as const;
export type AbVariantId = (typeof AB_VARIANT_IDS)[number];

export const AB_MIN_VARIANTS = 2;
export const AB_MAX_VARIANTS = 4;

export interface AbVariant {
  id: string;
  /** Share of contacts, 0-100; a test's weights add up to 100. */
  weight: number;
  /** The trigger whose email (template, sender) the variant sends. */
  triggerId?: string | number;
  /** An export or a template names the trigger instead (`emailRef`, like a Send email step). */
  emailRef?: string;
  /** Overrides the template's subject; merge tags work. */
  subject?: string;
  /** A name for the variant ("Short subject"); the trigger's name otherwise. */
  label?: string;
}

export interface AbTestStepData {
  variants?: AbVariant[];
  label?: string;
  onError?: "fail" | "continue";
}

/** The step's variants as stored, tolerating a missing or malformed list. */
export function abVariants(data: unknown): AbVariant[] {
  const list = (data as AbTestStepData | null | undefined)?.variants;
  return Array.isArray(list) ? list.filter((v): v is AbVariant => !!v && typeof v === "object" && typeof v.id === "string") : [];
}

/** The trigger id a variant sends, or null when it has none. */
export function abVariantTriggerId(variant: AbVariant): number | null {
  const raw = variant.triggerId;
  if (raw === undefined || raw === null || raw === "") return null;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** What is wrong with an A/B test step's data, as messages for the user; empty when it can run. */
export function validateAbTestStep(data: unknown): string[] {
  const variants = abVariants(data);
  const reasons: string[] = [];
  if (variants.length < AB_MIN_VARIANTS || variants.length > AB_MAX_VARIANTS) {
    return [`An A/B test needs ${AB_MIN_VARIANTS} to ${AB_MAX_VARIANTS} variants.`];
  }
  const expected = AB_VARIANT_IDS.slice(0, variants.length);
  if (variants.some((v, i) => v.id !== expected[i])) {
    reasons.push(`An A/B test's variants are ${expected.join(", ")}, in that order.`);
  }
  if (variants.some((v) => !Number.isInteger(v.weight) || v.weight < 0 || v.weight > 100)) {
    reasons.push("An A/B test's weights are whole percents from 0 to 100.");
  } else if (variants.reduce((sum, v) => sum + v.weight, 0) !== 100) {
    reasons.push("An A/B test's weights must add up to 100%.");
  }
  if (variants.some((v) => abVariantTriggerId(v) === null)) {
    reasons.push("Choose the email for every variant of an A/B test.");
  }
  if (variants.some((v) => v.subject !== undefined && typeof v.subject !== "string")) {
    reasons.push("An A/B test variant's subject must be text.");
  }
  return reasons;
}

/** FNV-1a, 32 bits: the same input gives the same bucket on every server, forever. */
function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** The contact's bucket for the step, 0-99. */
export function abBucket(contactId: number, nodeId: string): number {
  return fnv1a(`${contactId}:${nodeId}`) % 100;
}

/**
 * The variant the contact gets: the winner once there is one, else the
 * variant whose share of 0-99 holds the contact's bucket. A variant with
 * weight 0 never wins a bucket. Null only for a step without variants.
 */
export function pickAbVariant(
  variants: readonly AbVariant[],
  contactId: number,
  nodeId: string,
  winner?: string | null,
): AbVariant | null {
  if (variants.length === 0) return null;
  if (winner) {
    const chosen = variants.find((v) => v.id === winner);
    if (chosen) return chosen;
  }
  const bucket = abBucket(contactId, nodeId);
  let upTo = 0;
  for (const variant of variants) {
    upTo += Math.max(0, Number(variant.weight) || 0);
    if (bucket < upTo) return variant;
  }
  // Weights under 100 (an unchecked graph): the rest falls to the last one.
  return variants[variants.length - 1];
}

/** Even weights for `count` variants that add up to 100 (the first ones get the remainder). */
export function evenAbWeights(count: number): number[] {
  const base = Math.floor(100 / count);
  return Array.from({ length: count }, (_, i) => base + (i < 100 - base * count ? 1 : 0));
}
