// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import type { Contact } from "../domain";
import { NotFoundError } from "../errors";
import type { ContactRepository, IContactEventRepository, IPhoneSuppressionRepository } from "../ports";
import { readPhoneField } from "../phone";
import { parseInput } from "../validation";
import {
  EVENT_NAME_PATTERN,
  isReservedEvent,
  MAX_EVENT_PAYLOAD_BYTES,
  MAX_IDEMPOTENCY_KEY_LENGTH,
} from "../workflow-events";
import type { AudienceService } from "./audienceService";
import type { AutomationService } from "./automationService";
import type { RevenueService } from "./revenueService";

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** Body of `POST /api/events`. */
export const EventRequestSchema = z
  .object({
    /** A system event (`SYSTEM_EVENT_TYPES`) or any custom name. */
    event: z
      .string()
      .trim()
      .regex(
        EVENT_NAME_PATTERN,
        "Event name: lowercase letters, digits and _ . : -, starting with a letter or digit, 64 characters at most",
      )
      .refine((name) => !isReservedEvent(name), "Senlo sends this event itself, choose another name"),
    email: z.string().trim().min(1, "Email is required").email(),
    name: z.string().optional(),
    /**
     * The contact's number in E.164; `null` clears it. Not validated here on
     * purpose: a bad number is skipped with a warning (`readPhoneField`), the
     * event still goes through.
     */
    phone: z.unknown().optional(),
    /**
     * `true`: the contact does not want SMS, and SMS steps skip them.
     * `false`: they want it again. About SMS only; email has its own
     * unsubscribe.
     */
    smsOptedOut: z.boolean().optional(),
    locale: z.string().optional(),
    /** Contact attributes, merged into the contact. Never part of the event. */
    metadata: z.record(z.unknown()).optional(),
    /** The event's own data: `{{event.*}}` in emails, trigger filters. Not stored on the contact. */
    payload: z
      .record(z.unknown())
      .optional()
      .refine((p) => p === undefined || jsonBytes(p) <= MAX_EVENT_PAYLOAD_BYTES, {
        message: `Payload must be at most ${MAX_EVENT_PAYLOAD_BYTES / 1024} KB of JSON`,
      }),
    /** Same as the `Idempotency-Key` header, which wins when both are sent. */
    idempotencyKey: z.string().trim().min(1).max(MAX_IDEMPOTENCY_KEY_LENGTH).optional(),
  })
  .superRefine((req, ctx) => {
    if (req.event !== "tag_added") return;
    const tags = req.payload?.tags;
    const valid =
      Array.isArray(tags) && tags.length > 0 && tags.every((t) => typeof t === "string" && t.trim() !== "");
    if (!valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["payload"],
        message: "tag_added needs payload.tags: a non-empty array of strings",
      });
    }
  });

export type EventRequest = z.infer<typeof EventRequestSchema>;

export interface IngestResult {
  event: EventRequest;
  /** The contact as it is afterwards. */
  contact: Contact;
  /** The idempotency key was seen before: nothing was changed or dispatched. */
  duplicate: boolean;
  /** What was accepted but not applied (a `phone` that is not a number). Empty when all went in. */
  warnings: string[];
}

type Meta = Record<string, unknown>;

/** The request's SMS choice as contact fields; nothing when the request does not make one. */
function smsChoice(req: Pick<EventRequest, "smsOptedOut">): { smsOptedOut?: boolean; smsOptedOutAt?: Date | null } {
  if (req.smsOptedOut === undefined) return {};
  return { smsOptedOut: req.smsOptedOut, smsOptedOutAt: req.smsOptedOut ? new Date() : null };
}

/**
 * Why an event started nothing, when automations would have run on it:
 * they are drafts or paused. The event is still stored; the request
 * succeeds, so an app does not fail because someone paused an automation.
 */
export function idleAutomationsWarning(
  eventName: string,
  automations: ReadonlyArray<{ name: string; status: string }>,
): string {
  const state = (status: string) => (status === "PAUSED" ? "paused" : "a draft");
  if (automations.length === 1) {
    const [a] = automations;
    const fix = a.status === "PAUSED" ? "Resume it" : "Go live";
    return `No live automation starts on "${eventName}": "${a.name}" is ${state(a.status)}. ${fix} to run it on this event.`;
  }
  const list = automations.map((a) => `"${a.name}" (${a.status === "PAUSED" ? "paused" : "draft"})`).join(", ");
  return `No live automation starts on "${eventName}": ${list}. Go live to run them on this event.`;
}

function metaOf(contact: Contact): Meta {
  return (contact.meta as Meta | null | undefined) ?? {};
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The public events API. Each event identifies a contact by email, applies
 * its side effect (system events) or finds/creates the contact (custom
 * events), merges `metadata` into the contact's attributes, then is stored
 * and dispatched to automations. The project comes from the API key that
 * authenticated the request, never from the body.
 */
export class EventIngestionService {
  constructor(
    private readonly contacts: Pick<ContactRepository, "findByEmail" | "findById" | "update">,
    private readonly events: Pick<IContactEventRepository, "findByIdempotencyKey">,
    private readonly audience: Pick<AudienceService, "createContact">,
    private readonly automation: Pick<AutomationService, "handleEvent">,
    /** Numbers the provider refuses; an opt-in from the user's app lifts an opt-out block. */
    private readonly phoneSuppressions?: Pick<IPhoneSuppressionRepository, "remove">,
    private readonly revenue: Pick<RevenueService, "record"> | null = null,
  ) {}

  /** `rawBody` is the request body as received; `idempotencyKey` the `Idempotency-Key` header, if any. */
  async ingest(
    projectId: number,
    rawBody: unknown,
    options: { idempotencyKey?: string | null } = {},
  ): Promise<IngestResult> {
    const body =
      options.idempotencyKey != null && isObject(rawBody)
        ? { ...rawBody, idempotencyKey: options.idempotencyKey }
        : rawBody;
    const event = parseInput(EventRequestSchema, body);
    // Read before the idempotency check, so a retry answers like the first request did.
    const { phone, warning } = readPhoneField(event.phone);
    const warnings = warning ? [warning] : [];

    if (event.idempotencyKey) {
      const seen = await this.events.findByIdempotencyKey(projectId, event.idempotencyKey);
      if (seen) {
        const contact = await this.contacts.findById(seen.contactId);
        if (!contact) throw new NotFoundError("Contact");
        // The first request may have failed at this alone; counted already, it changes nothing.
        await this.revenue?.record(seen);
        return { event, contact, duplicate: true, warnings };
      }
    }

    const { contact, duplicate, warning: automationWarning } = await this.apply(projectId, event, phone);
    if (automationWarning) warnings.push(automationWarning);
    // The user's app says the contact wants SMS again: a block left by an
    // earlier STOP is lifted. If the provider still refuses the number, the
    // next send blocks it again. A number blocked as invalid stays blocked.
    if (event.smsOptedOut === false && contact.phone && this.phoneSuppressions) {
      await this.phoneSuppressions.remove(projectId, contact.phone, "OPT_OUT");
    }
    return { event, contact, duplicate, warnings };
  }

  /** `phone`: the request's number as `readPhoneField` read it (undefined: leave the stored one). */
  private async apply(
    projectId: number,
    req: EventRequest,
    phone: string | null | undefined,
  ): Promise<{ contact: Contact; duplicate: boolean; warning?: string }> {
    const payload = req.payload ?? {};

    switch (req.event) {
      case "contact_added": {
        // The audience service fires `contact_added` itself, for every source.
        const contact = await this.audience.createContact(
          { projectId, email: req.email, name: req.name, phone, ...smsChoice(req), locale: req.locale, meta: req.metadata },
          { payload, idempotencyKey: req.idempotencyKey },
        );
        return { contact, duplicate: false };
      }

      case "contact_updated": {
        const contact = await this.mergeAttributes(await this.requireContact(projectId, req.email), req, phone);
        return this.dispatch(projectId, contact, req, payload);
      }

      case "tag_added": {
        const existing = await this.requireContact(projectId, req.email);
        const current = metaOf(existing);
        const currentTags = Array.isArray(current.tags) ? current.tags : [];
        const tags = (payload.tags as string[]).map((t) => t.trim());
        const contact = await this.mergeAttributes(existing, req, phone, {
          tags: Array.from(new Set([...currentTags, ...tags])),
        });
        return this.dispatch(projectId, contact, req, { ...payload, tags });
      }

      default: {
        // A custom event: the contact is created when missing (which fires
        // `contact_added` for it first), otherwise its attributes are merged.
        const known = await this.contacts.findByEmail(projectId, req.email);
        const contact = known
          ? await this.mergeAttributes(known, req, phone)
          : await this.audience.createContact({
              projectId,
              email: req.email,
              name: req.name,
              phone,
              ...smsChoice(req),
              locale: req.locale,
              meta: req.metadata,
            });
        return this.dispatch(projectId, contact, req, payload);
      }
    }
  }

  /** `name`, `phone`, `locale` and `metadata` (plus `extra` attributes) onto the contact; no write when nothing changes. */
  private async mergeAttributes(
    contact: Contact,
    req: EventRequest,
    phone: string | null | undefined,
    extra?: Meta,
  ): Promise<Contact> {
    if (
      req.name === undefined &&
      phone === undefined &&
      req.smsOptedOut === undefined &&
      req.locale === undefined &&
      !req.metadata &&
      !extra
    ) {
      return contact;
    }
    const updated = await this.contacts.update(contact.id, {
      name: req.name,
      ...(phone !== undefined ? { phone } : {}),
      // The time is of the choice: repeating the same one does not move it.
      ...(req.smsOptedOut !== undefined && req.smsOptedOut !== (contact.smsOptedOut ?? false) ? smsChoice(req) : {}),
      locale: req.locale,
      meta: { ...metaOf(contact), ...req.metadata, ...extra },
    });
    return updated ?? contact;
  }

  private async requireContact(projectId: number, email: string): Promise<Contact> {
    const contact = await this.contacts.findByEmail(projectId, email);
    if (!contact) throw new NotFoundError("Contact");
    return contact;
  }

  private async dispatch(
    projectId: number,
    contact: Contact,
    req: EventRequest,
    payload: Record<string, unknown>,
  ): Promise<{ contact: Contact; duplicate: boolean; warning?: string }> {
    const { duplicate, idleAutomations } = await this.automation.handleEvent({
      projectId,
      contactId: contact.id,
      name: req.event,
      payload,
      idempotencyKey: req.idempotencyKey,
    });
    const warning = idleAutomations?.length ? idleAutomationsWarning(req.event, idleAutomations) : undefined;
    return { contact, duplicate, ...(warning ? { warning } : {}) };
  }
}
