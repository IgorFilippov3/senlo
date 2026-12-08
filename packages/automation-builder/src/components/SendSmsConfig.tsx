// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { SMS_TEXT_LIMIT, smsSize, type SmsSize } from "@senlo/core";
import { FormField, Input, Label, Textarea } from "@senlo/ui";
import { OnErrorField } from "./OnErrorField";

interface Props {
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}

/** A character as a person can read it: a line break or a space has no glyph. */
function shown(ch: string): string {
  if (ch === "\n" || ch === "\r") return "line break";
  if (ch.trim() === "") return "special space";
  return ch;
}

/** "142 / 160 · 1 SMS", "71 / 134 · 2 SMS": what the text takes of what its parts hold. */
export function smsCounter(size: SmsSize): string {
  if (size.segments === 0) return "0 / 160 · 1 SMS";
  return `${size.units} / ${size.segments * size.perSegment} · ${size.segments} SMS`;
}

/**
 * Why the count is what it is, or null when there is nothing to say: one
 * character outside the GSM alphabet sends the whole message in Unicode,
 * where a part holds 70 characters, not 160.
 */
export function smsEncodingNote(size: SmsSize): string | null {
  if (size.encoding !== "UCS-2") return null;
  const which = size.nonGsm.map(shown).join(" ");
  return `Sent as Unicode because of ${which}: a part holds ${size.perSegment} characters instead of ${
    size.perSegment === 70 ? 160 : 153
  }.`;
}

/**
 * Send SMS: a text to the contact's phone through the workspace's SMS
 * provider. The text is the step's own, with merge tags; the counter shows
 * how many messages it is billed as.
 */
export function SendSmsConfig({ data, onChange }: Props) {
  const text = (data.text as string | undefined) ?? "";
  const size = smsSize(text);
  const note = smsEncodingNote(size);
  const hasTags = /\{\{[^{}]*\}\}/.test(text);

  return (
    <div className="space-y-4">
      <FormField>
        <Label>Message</Label>
        <Textarea
          value={text}
          onChange={(e) => onChange({ text: e.target.value })}
          placeholder={"Hi {{contact.first_name}}, your order {{event.order_id}} is on its way."}
          className="text-xs min-h-[120px]"
          maxLength={SMS_TEXT_LIMIT}
        />
        <p className="text-[10px] text-gray-500 mt-1 font-medium" aria-live="polite">
          {smsCounter(size)}
          {size.segments > 1 ? ": billed as " + size.segments + " messages" : ""}
        </p>
        {note && <p className="text-[10px] text-amber-700 mt-1">{note}</p>}
        <p className="text-[10px] text-gray-400 mt-1">
          Plain text. Merge tags: {"{{contact.*}}"}, {"{{event.*}}"}, {"{{steps.<id>.body.*}}"}.
          {hasTags ? " The count is of the text as written: filled tags can make it longer." : ""} Sent to the
          contact&apos;s phone; a contact without one skips this step.
        </p>
      </FormField>

      <OnErrorField type="send_sms" value={data.onError} onChange={(onError) => onChange({ onError })} />

      <FormField>
        <Label>Node Label</Label>
        <Input
          value={(data.label as string) || ""}
          onChange={(e) => onChange({ label: e.target.value })}
          placeholder="e.g. Delivery text"
        />
      </FormField>
    </div>
  );
}
