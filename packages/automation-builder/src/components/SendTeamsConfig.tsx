// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { TEAMS_TEXT_LIMIT, isTeamsWebhookUrl } from "@senlo/core";
import { FormField, Input, Label, Textarea } from "@senlo/ui";
import { OnErrorField } from "./OnErrorField";

interface Props {
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}

/**
 * Microsoft Teams message: posts a text to a channel of the user's own team
 * through a webhook made in Teams' Workflows app. The webhook URL is a
 * secret, as the Slack step's: a saved one comes back sealed and shows as
 * dots; typing replaces it.
 */
export function SendTeamsConfig({ data, onChange }: Props) {
  const typed = (data.webhookUrl as string | undefined) ?? "";
  const saved = typeof data.webhookSealed === "string" && data.webhookSealed !== "";
  const text = (data.text as string | undefined) ?? "";
  const badUrl = typed.trim() !== "" && !isTeamsWebhookUrl(typed);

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
          placeholder={saved ? "•••••••• saved" : "https://….environment.api.powerplatform.com/powerautomate/..."}
          className="font-mono text-xs"
        />
        {badUrl ? (
          <p className="text-[10px] text-red-600 mt-1">
            This is not a Teams workflow URL. It is on …environment.api.powerplatform.com and has /powerautomate/ in it.
          </p>
        ) : (
          <p className="text-[10px] text-gray-400 mt-1">
            In Teams: the channel&apos;s menu (…), Workflows, the template &quot;Post to a channel when a webhook request
            is received&quot;, Save, then copy the webhook link. Not the &quot;from specific users&quot; or &quot;from
            users in my tenant&quot; templates: they refuse requests from Senlo. Private channels are not supported.
            Stored encrypted and never shown again; type a new one to replace it.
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
          maxLength={TEAMS_TEXT_LIMIT}
        />
        <p className="text-[10px] text-gray-400 mt-1">
          Formatting: **bold**, _italic_, lists, [link](https://example.com); no headings and no HTML. Merge tags:{" "}
          {"{{contact.*}}"}, {"{{event.*}}"}, {"{{steps.<id>.body.*}}"}. Mentions do not notify. It goes to your
          team&apos;s channel, not to the contact.
        </p>
      </FormField>

      <OnErrorField type="send_teams" value={data.onError} onChange={(onError) => onChange({ onError })} />

      <FormField>
        <Label>Node Label</Label>
        <Input
          value={(data.label as string) || ""}
          onChange={(e) => onChange({ label: e.target.value })}
          placeholder="e.g. Tell the sales channel"
        />
      </FormField>
    </div>
  );
}
