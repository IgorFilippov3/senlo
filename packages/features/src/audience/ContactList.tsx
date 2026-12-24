// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useState } from "react";
import type { ContactListItem } from "@senlo/core";
import { Badge, Button, Card, Input } from "@senlo/ui";
import { useContacts } from "../data/contacts";
import { useSenloNavigation } from "../layout/navigation-context";
import { LINK_ROW_LINK, LinkRow } from "../shared/LinkRow";
import { LoadingState } from "../shared/Loading";
import { timeAgo } from "../shared/timeAgo";
import { BLOCK_TEXT, planText } from "./contactText";

export interface ContactListProps {
  projectId: number;
  /** Only who is in this segment. */
  segmentId?: number;
  /** In place of the list when there is nobody at all. */
  empty: React.ReactNode;
}

/** Contacts, newest first, a page at a time, with a search by email or name. */
export function ContactList({ projectId, segmentId, empty }: ContactListProps) {
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  /** The pages passed so far, each as the contact it starts after. */
  const [starts, setStarts] = useState<Array<number | undefined>>([undefined]);
  const beforeId = starts[starts.length - 1];
  const { data, error, isLoading, isPlaceholderData } = useContacts(projectId, {
    ...(search ? { search } : {}),
    ...(segmentId === undefined ? {} : { segmentId }),
    ...(beforeId === undefined ? {} : { beforeId }),
  });

  const find = (text: string) => {
    setSearch(text.trim());
    setStarts([undefined]);
  };

  if (error) return <p className="text-sm text-red-600">{error.message}</p>;
  if (isLoading || !data) return <LoadingState className="h-64" />;
  if (data.total === 0 && !search) return empty;
  return (
    <>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          find(input);
        }}
      >
        <div className="w-72">
          <Input
            type="search"
            placeholder="Email or name"
            aria-label="Search contacts"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              // The field's own "x" sends no submit.
              if (e.target.value === "") find("");
            }}
          />
        </div>
        <Button type="submit" variant="outline">
          Search
        </Button>
        <span className="ml-auto text-sm text-zinc-500">
          {data.total.toLocaleString("en-US")} {data.total === 1 ? "contact" : "contacts"}
          {search && " found"}
        </span>
      </form>

      {data.contacts.length === 0 ? (
        <Card className="border-zinc-200 p-10 text-center text-sm text-zinc-500">Nobody matches “{search}”.</Card>
      ) : (
        <ContactTable projectId={projectId} contacts={data.contacts} dimmed={isPlaceholderData} />
      )}

      {(starts.length > 1 || data.nextBeforeId !== null) && (
        <div className="flex justify-between">
          <Button variant="ghost" size="sm" disabled={starts.length <= 1} onClick={() => setStarts(starts.slice(0, -1))}>
            Newer
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={data.nextBeforeId === null || isPlaceholderData}
            onClick={() => data.nextBeforeId !== null && setStarts([...starts, data.nextBeforeId])}
          >
            Older
          </Button>
        </div>
      )}
    </>
  );
}

function ContactTable({ projectId, contacts, dimmed }: { projectId: number; contacts: ContactListItem[]; dimmed: boolean }) {
  const { paths, renderLink } = useSenloNavigation();
  const head = "px-5 py-3 font-semibold text-zinc-700";
  return (
    <Card className={`overflow-hidden border-zinc-200 shadow-sm ${dimmed ? "opacity-60" : ""}`}>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-zinc-200 bg-zinc-50/80">
              <th className={head}>Contact</th>
              <th className={head}>Plan</th>
              <th className={head}>Email</th>
              <th className={head}>Added</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {contacts.map((c) => (
              <LinkRow key={c.id} href={paths.contact(projectId, c.id)}>
                <td className="px-5 py-3">
                  {renderLink(paths.contact(projectId, c.id), c.email, LINK_ROW_LINK)}
                  {c.name && <span className="block text-zinc-500">{c.name}</span>}
                </td>
                <td className="px-5 py-3 text-zinc-600">{planText(c.meta) ?? "—"}</td>
                <td className="px-5 py-3">
                  {c.block ? (
                    <Badge variant={BLOCK_TEXT[c.block].variant}>{BLOCK_TEXT[c.block].label}</Badge>
                  ) : (
                    <span className="text-zinc-500">Can get email</span>
                  )}
                </td>
                <td className="whitespace-nowrap px-5 py-3 text-zinc-500">{timeAgo(c.createdAt)}</td>
              </LinkRow>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
