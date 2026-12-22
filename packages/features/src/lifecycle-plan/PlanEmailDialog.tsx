// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useMemo } from "react";
import { LIFECYCLE_PLAN_SAMPLE, lifecyclePlanEmails, renderEmailDesign } from "@senlo/core";
import { Button, Dialog } from "@senlo/ui";
import { ArrowUpRight } from "lucide-react";
import { useSendTemplateToMe, useTemplatePreview } from "../data/templates";
import { useSenloNavigation } from "../layout/navigation-context";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { emailTitle, type PlanEmailRef } from "./LifecyclePlanList";

/** An email of the plan as a customer sees it: the saved template once added, the plan's own text before. */
export function PlanEmailDialog({ email, productName, onClose }: { email: PlanEmailRef; productName: string; onClose: () => void }) {
  return email.templateId === null ? (
    <PlannedEmail email={email} productName={productName} onClose={onClose} />
  ) : (
    <SavedEmail email={email} templateId={email.templateId} onClose={onClose} />
  );
}

function PlannedEmail({ email, productName, onClose }: { email: PlanEmailRef; productName: string; onClose: () => void }) {
  const shown = useMemo(() => {
    const brand = { productName: productName || "Your product", appUrl: "https://example.com/app" };
    const found = lifecyclePlanEmails(email.item.id, brand).find((e) => e.ref === email.name);
    if (!found) return null;
    const html = renderEmailDesign(found.design, { title: found.subject, data: { custom: LIFECYCLE_PLAN_SAMPLE, unsubscribeUrl: "#" } });
    return { subject: found.subject, html };
  }, [email, productName]);

  return (
    <Dialog
      isOpen
      onClose={onClose}
      size="lg"
      title={shown?.subject ?? emailTitle(email)}
      description="With your product's name and links once you add it. Every word can be changed in the editor."
    >
      {shown && <EmailFrame title={shown.subject} html={shown.html} />}
    </Dialog>
  );
}

function SavedEmail({ email, templateId, onClose }: { email: PlanEmailRef; templateId: number; onClose: () => void }) {
  const { paths } = useSenloNavigation();
  const preview = useTemplatePreview(templateId, LIFECYCLE_PLAN_SAMPLE);
  const send = useSendTemplateToMe();

  return (
    <Dialog
      isOpen
      onClose={onClose}
      size="lg"
      title={preview.data?.subject ?? emailTitle(email)}
      description="As a customer sees it, with a sample plan and amount."
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-3">
          <Button
            variant="outline"
            onClick={() => send.mutate({ templateId, sample: LIFECYCLE_PLAN_SAMPLE })}
            disabled={send.isPending || !preview.data || preview.data.isEmpty}
          >
            {send.isPending ? "Sending..." : "Send it to me"}
          </Button>
          <a
            href={paths.editor(templateId, { campaignId: email.triggerId })}
            target="_blank"
            rel="noopener"
            className="inline-flex h-10 items-center gap-1 rounded-lg border border-zinc-300 bg-white px-4 text-sm font-medium text-zinc-900 hover:bg-zinc-50"
          >
            Edit email <ArrowUpRight size={14} />
          </a>
        </div>
      }
    >
      <div className="space-y-3">
        <FormErrorBanner error={send.error?.message ?? preview.error?.message} />
        {send.data && (
          <p className="text-sm text-emerald-700" role="status">
            Sent to {send.data.to}
            {send.data.viaSandbox ? " through the sandbox" : ""}. Check your inbox.
          </p>
        )}
        {preview.isLoading && <div className="h-[55vh] animate-pulse rounded-lg bg-zinc-100" />}
        {preview.data && <EmailFrame title={preview.data.subject} html={preview.data.html} />}
      </div>
    </Dialog>
  );
}

/** No scripts, and links open nowhere: a new tab is refused in a frame without permissions. */
function EmailFrame({ title, html }: { title: string; html: string }) {
  return (
    <iframe
      title={`Email ${title}`}
      sandbox=""
      srcDoc={html.replace(/<head[^>]*>/i, (head) => `${head}<base target="_blank">`)}
      className="h-[55vh] w-full rounded-lg border border-zinc-200 bg-white"
    />
  );
}
