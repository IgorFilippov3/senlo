// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import type { Campaign } from "@senlo/core";
import { Button, Dialog } from "@senlo/ui";
import { ArrowUpRight, Maximize2 } from "lucide-react";
import { useEmailDefaults } from "../data/campaigns";
import { useSendTemplateToMe, useTemplatePreview } from "../data/templates";
import { useSenloSendingMode } from "../data/sending-mode";
import { useSenloNavigation } from "../layout/navigation-context";
import { EmailFrame } from "../shared/EmailFrame";
import { FormErrorBanner } from "../shared/FormErrorBanner";

/** The width emails are drawn at, and how much the thumbnail shrinks it to fit the step's panel. */
const EMAIL_WIDTH = 640;
const THUMBNAIL_SCALE = 0.4;
const THUMBNAIL_HEIGHT = 220;

/**
 * What an email step sends, in its panel: the email as it looks, its subject
 * and sender. "Edit email" leads to the template, since that is what people
 * come for; the trigger, which only adds the sender, is the second link. Both
 * open a new browser tab: leaving the page would lose unsaved steps.
 */
export function StepEmail({
  trigger,
  subject,
  sample,
}: {
  trigger: Campaign;
  /** The step's own subject (an A/B variant's); wins over the template's. */
  subject?: string;
  /** Values to show and test the email with, when the automation's event is one whose fields are known. */
  sample?: Record<string, unknown>;
}) {
  const { paths } = useSenloNavigation();
  const { customProviders } = useSenloSendingMode();
  const { data: email, error, isLoading } = useTemplatePreview(trigger.templateId, sample);
  const send = useSendTemplateToMe();
  const [isOpen, setIsOpen] = useState(false);

  const shownSubject = subject?.trim() || email?.subject;
  // Asked only where the host picks the default sender; 0 turns the query off.
  const defaults = useEmailDefaults(customProviders || trigger.fromEmail ? 0 : trigger.projectId);
  const address = trigger.fromEmail || defaults.data?.defaultSender;
  const sender = address ? (trigger.fromName ? `${trigger.fromName} <${address}>` : address) : null;
  const notSet = !sender && !customProviders && !defaults.isLoading;

  return (
    <div className="space-y-3">
      {isLoading ? (
        <div className="animate-pulse rounded-lg bg-zinc-100" style={{ height: THUMBNAIL_HEIGHT }} />
      ) : error ? (
        <p className="text-xs text-red-600">The email could not be shown: {error.message}</p>
      ) : email?.isEmpty ? (
        <a
          href={paths.editor(trigger.templateId, { campaignId: trigger.id })}
          target="_blank"
          rel="noopener"
          className="block rounded-lg border border-dashed border-zinc-300 p-6 text-center text-xs text-zinc-600 hover:border-zinc-500 hover:text-zinc-900"
        >
          This email is empty. <span className="font-medium underline underline-offset-2">Write it in the editor</span>
        </a>
      ) : email ? (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          aria-label={`Show the email ${email.name}`}
          className="group relative block w-full overflow-hidden rounded-lg border border-zinc-200 bg-white hover:border-zinc-400"
          style={{ height: THUMBNAIL_HEIGHT }}
        >
          {/* Centered by hand: the frame keeps its full size in the layout, only its picture shrinks. */}
          <span
            className="pointer-events-none absolute top-0 left-1/2 block"
            style={{ width: EMAIL_WIDTH * THUMBNAIL_SCALE, marginLeft: (-EMAIL_WIDTH * THUMBNAIL_SCALE) / 2 }}
          >
            <iframe
              title=""
              tabIndex={-1}
              aria-hidden="true"
              sandbox=""
              srcDoc={email.html}
              className="block origin-top-left border-0 bg-white"
              style={{ width: EMAIL_WIDTH, height: THUMBNAIL_HEIGHT / THUMBNAIL_SCALE, transform: `scale(${THUMBNAIL_SCALE})` }}
            />
          </span>
          <span className="absolute bottom-2 right-2 rounded-md border border-zinc-200 bg-white p-1.5 text-zinc-600 shadow-sm group-hover:text-zinc-900">
            <Maximize2 size={14} />
          </span>
        </button>
      ) : null}

      <dl className="space-y-1 text-xs">
        <div className="flex gap-2">
          <dt className="w-12 shrink-0 text-zinc-500">Subject</dt>
          <dd className="min-w-0 break-words text-zinc-900">{shownSubject || "—"}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-12 shrink-0 text-zinc-500">From</dt>
          <dd className={`min-w-0 break-all ${notSet ? "text-red-600" : "text-zinc-900"}`}>
            {sender ??
              (customProviders
                ? "The server's default sender"
                : defaults.isLoading
                  ? "…"
                  : defaults.error
                    ? "Could not be loaded"
                    : "Not set: verify your domain to send this email")}
          </dd>
        </div>
      </dl>

      <div className="flex items-center gap-4">
        <a
          href={paths.editor(trigger.templateId, { campaignId: trigger.id })}
          target="_blank"
          rel="noopener"
          className="inline-flex h-9 items-center gap-1 rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium text-zinc-900 hover:bg-zinc-50"
        >
          Edit email <ArrowUpRight size={14} />
        </a>
        <a
          href={paths.trigger(trigger.projectId, trigger.id)}
          target="_blank"
          rel="noopener"
          className="inline-flex items-center gap-1 text-xs text-zinc-600 underline underline-offset-2 hover:text-zinc-900"
        >
          Sender settings <ArrowUpRight size={12} />
        </a>
      </div>

      {email && (
        <Dialog
          isOpen={isOpen}
          onClose={() => {
            setIsOpen(false);
            send.reset();
          }}
          size="lg"
          title={shownSubject || email.name}
          description={
            sample
              ? "As a customer sees it, with a sample plan and amount."
              : email.hasConditions
                ? "Conditional parts are all shown here, and repeated rows once; a recipient gets only what matches them."
                : undefined
          }
          footer={
            <Button variant="outline" onClick={() => send.mutate({ templateId: trigger.templateId, sample })} disabled={send.isPending}>
              {send.isPending ? "Sending..." : "Send it to me"}
            </Button>
          }
        >
          <div className="space-y-3">
            <FormErrorBanner error={send.error?.message} />
            {send.data && (
              <p className="text-sm text-emerald-700" role="status">
                Sent to {send.data.to}
                {send.data.viaSandbox ? " through the sandbox" : ""}. Check your inbox.
              </p>
            )}
            <EmailFrame title={email.name} html={email.html} className="h-[50vh]" />
          </div>
        </Dialog>
      )}
    </div>
  );
}
