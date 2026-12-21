// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { MailX } from "lucide-react";
import type { SendingSetup } from "@senlo/core";
import type { RenderLink } from "./Sidebar";

/**
 * Under the workspace switcher while the workspace cannot send email, so the
 * user learns it before a test send or an API call fails, with a link to
 * what fixes it.
 */
export function SendingDisabledNotice({
  setup,
  href,
  renderLink,
}: {
  /**
   * Where the host sends all email: `no-domain` until the organization has a
   * verified domain, `in-review` while the host reviews it after that.
   */
  setup: Exclude<SendingSetup, "ready"> | "no-domain" | "in-review";
  href: string;
  renderLink: RenderLink;
}) {
  const text =
    setup === "in-review"
      ? { title: "Waiting for review", body: "Your domain is verified. We are reviewing your organization, usually within a day, and will email you. Until then, tests go through Senlo's sandbox.", link: "Open Domains →" }
      : setup === "no-domain"
      ? { title: "Sending is not on yet", body: "To email your customers, verify a domain; we review it, usually within a day. Until then, tests go through Senlo's sandbox.", link: "Open Domains →" }
      : setup === "no-providers"
        ? { title: "Sending is disabled", body: "Add an email provider, then select it for this workspace.", link: "Add a provider →" }
        : { title: "Sending is disabled", body: "No email provider is selected for this workspace.", link: "Choose a provider →" };
  return (
    <div role="status" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
      <div className="flex items-center gap-1.5 font-semibold">
        <MailX size={14} />
        {text.title}
      </div>
      <p className="mt-1 text-amber-800">{text.body}</p>
      {renderLink(
        href,
        text.link,
        "mt-2 inline-block font-semibold text-amber-900 underline underline-offset-2 hover:text-amber-950",
      )}
    </div>
  );
}
