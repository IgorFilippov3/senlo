// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Event names and the trigger match, shared by the events API, the run
 * engine and the automation builder. No server dependencies: the builder
 * imports it in the browser.
 */

/** Events with a side effect on the contact. Any other valid name is a custom event. */
export const SYSTEM_EVENT_TYPES = ["contact_added", "contact_updated", "tag_added"] as const;
export type SystemEventType = (typeof SYSTEM_EVENT_TYPES)[number];

/**
 * Triggers Senlo itself pulls: a contact came into or left a segment
 * (`data.segmentId`), or has not done `data.stoppedEvent` for `data.days`
 * days. The names are refused from outside.
 */
export const RESERVED_EVENT_NAMES = ["segment_entered", "segment_exited", "event_stopped"] as const;
export type ReservedEventName = (typeof RESERVED_EVENT_NAMES)[number];

/** The longest an "event stopped" trigger can wait: ten years. */
export const MAX_STOPPED_DAYS = 3650;

/** Lowercase, starts with a letter or digit, then `_ . : -`, 64 characters at most. */
export const EVENT_NAME_PATTERN = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;

/** Largest event payload, as serialized JSON. */
export const MAX_EVENT_PAYLOAD_BYTES = 32 * 1024;

export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

export function isSystemEvent(name: string): name is SystemEventType {
  return (SYSTEM_EVENT_TYPES as readonly string[]).includes(name);
}

export function isReservedEvent(name: string): name is ReservedEventName {
  return (RESERVED_EVENT_NAMES as readonly string[]).includes(name);
}

export function isValidEventName(name: string): boolean {
  return EVENT_NAME_PATTERN.test(name);
}

export function isSegmentEvent(name: unknown): name is "segment_entered" | "segment_exited" {
  return name === "segment_entered" || name === "segment_exited";
}

/** What an "event stopped" trigger watches; null for any other trigger, and for one not filled in. */
export function stoppedEventOf(data: Record<string, unknown> | undefined): { event: string; days: number } | null {
  if (data?.event !== "event_stopped") return null;
  const { stoppedEvent: event, days } = data;
  if (typeof event !== "string" || !isValidEventName(event) || isReservedEvent(event)) return null;
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > MAX_STOPPED_DAYS) return null;
  return { event, days };
}

/** An event as the engine sees it. */
export interface WorkflowEvent {
  name: string;
  payload: Record<string, unknown>;
}
