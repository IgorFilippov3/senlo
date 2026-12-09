// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { DISCORD_TEXT_LIMIT, isDiscordWebhookUrl } from "@senlo/core";
import { FormField, Input, Label, Textarea } from "@senlo/ui";
import { OnErrorField } from "./OnErrorField";

interface Props {
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}

/**
 * Discord message: posts a text to a channel of the user's own Discord
 * server through an incoming webhook. The webhook URL is a secret, as the
 * Slack step's: a saved one comes back sealed and shows as dots; typing
 * replaces it.
 */
export function SendDiscordConfig({ data, onChange }: Props) {
  const typed = (data.webhookUrl as string | undefined) ?? "";
  const saved = typeof data.webhookSealed === "string" && data.webhookSealed !== "";
  const text = (data.text as string | undefined) ?? "";
  const badUrl = typed.trim() !== "" && !isDiscordWebhookUrl(typed);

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
          placeholder={saved ? "•••••••• saved" : "https://discord.com/api/webhooks/..."}
          className="font-mono text-xs"
        />
        {badUrl ? (
          <p className="text-[10px] text-red-600 mt-1">The URL must start with https://discord.com/api/webhooks/.</p>
        ) : (
          <p className="text-[10px] text-gray-400 mt-1">
            In Discord: the channel&apos;s settings, Integrations, Webhooks, New Webhook, Copy Webhook URL. It posts to
            that one channel. Stored encrypted and never shown again; type a new one to replace it.
          </p>
        )}
      </FormField>

      <FormField>
        <Label>Message</Label>
        <Textarea
          value={text}
          onChange={(e) => onChange({ text: e.target.value })}
          placeholder={"**{{contact.email}}** upgraded to {{event.plan}}"}
          className="text-xs min-h-[120px]"
          maxLength={DISCORD_TEXT_LIMIT}
        />
        <p className="text-[10px] text-gray-400 mt-1">
          Discord formatting (**bold**, *italic*, [link](https://example.com)). Merge tags: {"{{contact.*}}"},{" "}
          {"{{event.*}}"}, {"{{steps.<id>.body.*}}"}. Only mentions you write here notify (@here, {"<@user id>"},{" "}
          {"<@&role id>"}); one in a merge tag&apos;s value does not. Up to {DISCORD_TEXT_LIMIT} characters with the
          values filled; a longer message is cut. It goes to your team&apos;s channel, not to the contact.
        </p>
      </FormField>

      <OnErrorField type="send_discord" value={data.onError} onChange={(onError) => onChange({ onError })} />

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
