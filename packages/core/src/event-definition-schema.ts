// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/** What may be written about an event: shared by the Events page's actions and API v1. */

import { z } from "zod";
import { EVENT_FIELD_TYPES } from "./domain";
import { EVENT_NAME_PATTERN, isReservedEvent, isSystemEvent } from "./workflow-events";

export const MAX_EVENT_FIELDS = 50;
export const MAX_FIELD_NAME_LENGTH = 100;

const FieldSchema = z.object({
  name: z.string().trim().min(1, "Every field needs a name").max(MAX_FIELD_NAME_LENGTH, `Field name: ${MAX_FIELD_NAME_LENGTH} characters at most`),
  type: z.enum(EVENT_FIELD_TYPES).default("string"),
  description: z
    .string()
    .trim()
    .max(300, "Field description: 300 characters at most")
    .optional()
    .transform((v) => v || undefined),
});

const about = {
  source: z.enum(["server", "browser"]),
  description: z
    .string()
    .trim()
    .max(500, "Description: 500 characters at most")
    .nullable()
    .transform((v) => v || null),
  fields: z
    .array(FieldSchema)
    .max(MAX_EVENT_FIELDS, `${MAX_EVENT_FIELDS} fields at most`)
    .superRefine((fields, ctx) => {
      const seen = new Set<string>();
      for (const { name } of fields) {
        if (seen.has(name)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `The field "${name}" is listed twice` });
        seen.add(name);
      }
    }),
};

export const CreateEventDefinitionSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(
      EVENT_NAME_PATTERN,
      "Event name: lowercase letters, digits and _ . : -, starting with a letter or digit, 64 characters at most",
    )
    .refine((name) => !isSystemEvent(name), "This is one of Senlo's own events, it is already in the list")
    .refine((name) => !isReservedEvent(name), "Senlo sends this event itself, choose another name"),
  source: about.source.default("server"),
  description: about.description.optional(),
  fields: about.fields.optional(),
});

/** Strict, so an attempt to rename is refused and not silently dropped. */
export const UpdateEventDefinitionSchema = z
  .object({ source: about.source, description: about.description, fields: about.fields })
  .partial()
  .strict();
