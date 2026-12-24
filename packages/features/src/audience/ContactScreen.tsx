// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React from "react";
import { ChevronLeft } from "lucide-react";
import type { ContactDetails } from "@senlo/core";
import { Badge, Card } from "@senlo/ui";
import { useSenloNavigation } from "../layout/navigation-context";
import { ContactTimeline } from "./ContactTimeline";
import { BLOCK_TEXT, contactFacts, dateText } from "./contactText";

export interface ContactScreenProps {
  details: ContactDetails;
}

/** One contact: who they are, whether email reaches them, and everything that happened to them. */
export function ContactScreen({ details: { contact, block, segments } }: ContactScreenProps) {
  const { paths, renderLink } = useSenloNavigation();
  const { billing, attributes } = contactFacts(contact.meta);
  return (
    <div className="max-w-7xl mx-auto py-10 px-8 space-y-6">
      <div className="space-y-2">
        {renderLink(
          paths.contacts(contact.projectId),
          <>
            <ChevronLeft size={16} /> Contacts
          </>,
          "inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-900",
        )}
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="break-all text-2xl font-semibold tracking-tight text-zinc-900">{contact.email}</h1>
          {block && <Badge variant={BLOCK_TEXT[block].variant}>{BLOCK_TEXT[block].label}</Badge>}
        </div>
        {block && <p className="text-sm text-zinc-600">{BLOCK_TEXT[block].sentence}</p>}
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <Card className="space-y-5 border-zinc-200 p-5">
          <Facts
            facts={[
              ...(contact.name ? [{ key: "name", label: "Name", value: contact.name }] : []),
              ...(contact.phone
                ? [{ key: "phone", label: "Phone", value: contact.smsOptedOut ? `${contact.phone} (no SMS)` : contact.phone }]
                : []),
              { key: "added", label: "Added", value: dateText(contact.createdAt) },
            ]}
          />
          {segments.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-900">Segments</h2>
              <ul className="space-y-1 text-sm">
                {segments.map((s) => (
                  <li key={s.id}>
                    {renderLink(paths.segment(contact.projectId, s.id), s.name, "text-zinc-900 underline-offset-4 hover:underline")}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {billing.length > 0 && <Facts title="Subscription" facts={billing} />}
          {attributes.length > 0 && <Facts title="Attributes" facts={attributes} />}
        </Card>
        <div className="lg:col-span-2">
          <ContactTimeline contact={contact} />
        </div>
      </div>
    </div>
  );
}

function Facts({ title, facts }: { title?: string; facts: Array<{ key: string; label: string; value: string }> }) {
  return (
    <section className="space-y-2">
      {title && <h2 className="text-sm font-semibold text-zinc-900">{title}</h2>}
      <dl className="space-y-2 text-sm">
        {facts.map(({ key, label, value }) => (
          <div key={key} className="flex justify-between gap-4">
            <dt className="shrink-0 text-zinc-500">{label}</dt>
            <dd className="min-w-0 break-words text-right text-zinc-900">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
