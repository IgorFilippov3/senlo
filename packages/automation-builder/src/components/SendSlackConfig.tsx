// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { SLACK_TEXT_LIMIT, isSlackWebhookUrl } from "@senlo/core";
import { FormField, Input, Label, Textarea } from "@senlo/ui";
import { OnErrorField } from "./OnErrorField";

interface Props {
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}

/**
 * Slack message: posts a text to a channel of the user's own team through
 * an incoming webhook. The webhook URL is a secret (whoever has it can post
 * to the channel): a saved one comes back sealed and shows as dots; typing
 * replaces it.
 */
export function SendSlackConfig({ data, onChange }: Props) {
  const typed = (data.webhookUrl as string | undefined) ?? "";
  const saved = typeof data.webhookSealed === "string" && data.webhookSealed !== "";
  const text = (data.text as string | undefined) ?? "";
  const badUrl = typed.trim() !== "" && !isSlackWebhookUrl(typed);

  return (
    <div className="space-y-4">
      <FormField>
        <Label>Webhook URL</Label>
        <Input
          type="password"
          autoComplete="off"
          value={typed}
          // A typed URL replaces the saved one; the sealed value is never shown.
          onChange={(e) => onChange({ webhookUrl: e.target.value, webhookSealed: undefined })}
          placeholder={saved ? "•••••••• saved" : "https://hooks.slack.com/services/..."}
          className="font-mono text-xs"
        />
        {badUrl ? (
          <p className="text-[10px] text-red-600 mt-1">The URL must start with https://hooks.slack.com/.</p>
        ) : (
          <p className="text-[10px] text-gray-400 mt-1">
            An incoming webhook of your Slack app: it posts to one channel. Stored encrypted and never shown again;
            type a new one to replace it.
          </p>
        )}
      </FormField>

      <FormField>
        <Label>Message</Label>
        <Textarea
          value={text}
          onChange={(e) => onChange({ text: e.target.value })}
          placeholder={"*{{contact.email}}* upgraded to {{event.plan}}"}
          className="text-xs min-h-[120px]"
          maxLength={SLACK_TEXT_LIMIT}
        />
        <p className="text-[10px] text-gray-400 mt-1">
          Slack formatting (*bold*, _italic_, {"<https://example.com|link>"}). Merge tags: {"{{contact.*}}"},{" "}
          {"{{event.*}}"}, {"{{steps.<id>.body.*}}"}. The message goes to your team&apos;s channel, not to the contact.
        </p>
      </FormField>

      <OnErrorField type="send_slack" value={data.onError} onChange={(onError) => onChange({ onError })} />

      <FormField>
        <Label>Node Label</Label>
        <Input
          value={(data.label as string) || ""}
          onChange={(e) => onChange({ label: e.target.value })}
          placeholder="e.g. Tell #sales"
        />
      </FormField>
    </div>
  );
}
