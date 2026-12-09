// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import { TELEGRAM_TEXT_LIMIT, isTelegramBotToken, isTelegramChatId } from "@senlo/core";
import { FormField, Input, Label, Textarea } from "@senlo/ui";
import { OnErrorField } from "./OnErrorField";

interface Props {
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}

/**
 * Telegram message: sends a text through the user's own bot to a group or
 * channel of their team. The bot token is a secret: a saved one comes back
 * sealed and shows as dots; typing replaces it. The chat id is not secret.
 */
export function SendTelegramConfig({ data, onChange }: Props) {
  const typed = (data.botToken as string | undefined) ?? "";
  const saved = typeof data.botTokenSealed === "string" && data.botTokenSealed !== "";
  const chatId = (data.chatId as string | undefined) ?? "";
  const text = (data.text as string | undefined) ?? "";
  const badToken = typed.trim() !== "" && !isTelegramBotToken(typed);
  const badChat = chatId.trim() !== "" && !isTelegramChatId(chatId);

  return (
    <div className="space-y-4">
      <FormField>
        <Label>Bot token</Label>
        <Input
          type="password"
          autoComplete="off"
          value={typed}
          // A typed token replaces the saved one; the sealed value is never shown.
          onChange={(e) => onChange({ botToken: e.target.value, botTokenSealed: undefined })}
          placeholder={saved ? "•••••••• saved" : "123456789:AA..."}
          className="font-mono text-xs"
        />
        {badToken ? (
          <p className="text-[10px] text-red-600 mt-1">A bot token looks like 123456789:AA… (from @BotFather).</p>
        ) : (
          <p className="text-[10px] text-gray-400 mt-1">
            Create a bot with @BotFather (/newbot) and paste the token it gives. Stored encrypted and never shown again;
            type a new one to replace it.
          </p>
        )}
      </FormField>

      <FormField>
        <Label>Chat id</Label>
        <Input
          value={chatId}
          onChange={(e) => onChange({ chatId: e.target.value })}
          placeholder="-1001234567890 or @yourchannel"
          className="font-mono text-xs"
        />
        {badChat ? (
          <p className="text-[10px] text-red-600 mt-1">A number like -1001234567890, or @username of a public chat.</p>
        ) : (
          <p className="text-[10px] text-gray-400 mt-1">
            Add the bot to the group (to a channel as an admin who can post). A public channel or group can use its
            @username. Otherwise: send /start@your_bot_name in the group (a bot does not see ordinary messages
            there, mentions included), open https://api.telegram.org/bot&lt;token&gt;/getUpdates in a browser and
            copy &quot;chat&quot;: {"{"}&quot;id&quot;{"}"}, a negative number. Still empty: check with /getMe that the bot in the chat is this one, or remove it and add it again. Step by step: docs, Team alerts.
          </p>
        )}
      </FormField>

      <FormField>
        <Label>Message</Label>
        <Textarea
          value={text}
          onChange={(e) => onChange({ text: e.target.value })}
          placeholder={"<b>{{contact.email}}</b> upgraded to {{event.plan}}"}
          className="text-xs min-h-[120px]"
          maxLength={TELEGRAM_TEXT_LIMIT}
        />
        <p className="text-[10px] text-gray-400 mt-1">
          Telegram HTML: {"<b>bold</b>"}, {"<i>italic</i>"}, {'<a href="https://example.com">link</a>'},{" "}
          {"<code>"}. Write any other &lt; &gt; &amp; as &amp;lt; &amp;gt; &amp;amp;, or Telegram refuses the message.
          Merge tags: {"{{contact.*}}"}, {"{{event.*}}"}, {"{{steps.<id>.body.*}}"}; their values are escaped. It goes
          to your team&apos;s chat, not to the contact.
        </p>
      </FormField>

      <OnErrorField type="send_telegram" value={data.onError} onChange={(onError) => onChange({ onError })} />

      <FormField>
        <Label>Node Label</Label>
        <Input
          value={(data.label as string) || ""}
          onChange={(e) => onChange({ label: e.target.value })}
          placeholder="e.g. Tell the team chat"
        />
      </FormField>
    </div>
  );
}
