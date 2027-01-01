// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, count, desc, eq, exists, ilike, lt, or, sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type {
  Contact,
  ContactBlock,
  ContactListFilter,
  ContactListItem,
  ContactTimelineCursor,
  ContactTimelineEntry,
  IContactDirectoryRepository,
} from "@senlo/core";
import { MAX_VISIT_PAGES } from "@senlo/core";
import * as schema from "../schema";
import { contacts, segmentMembers, suppressions } from "../schema";

/** Contacts to look at: the list with its search, and one contact's timeline. */
export class ContactDirectoryRepository implements IContactDirectoryRepository {
  constructor(private readonly db: NodePgDatabase<typeof schema>) {}

  async list(projectId: number, { search, segmentId, beforeId, limit }: ContactListFilter): Promise<ContactListItem[]> {
    const rows = await this.db
      .select({
        id: contacts.id,
        email: contacts.email,
        name: contacts.name,
        meta: contacts.meta,
        createdAt: contacts.createdAt,
        unsubscribed: contacts.unsubscribed,
        reason: suppressions.reason,
      })
      .from(contacts)
      .leftJoin(suppressions, and(eq(suppressions.projectId, contacts.projectId), eq(suppressions.email, contacts.email)))
      .where(and(matching(projectId, search), this.inSegment(segmentId), beforeId === undefined ? undefined : lt(contacts.id, beforeId)))
      .orderBy(desc(contacts.id))
      .limit(limit);
    return rows.map(({ unsubscribed, reason, meta, ...row }) => ({
      ...row,
      meta: meta as Record<string, unknown> | null,
      // The order `findSendBlock` asks in.
      block: (reason as ContactBlock | null) ?? (unsubscribed ? "UNSUBSCRIBE" : null),
    }));
  }

  async count(projectId: number, { search, segmentId }: Pick<ContactListFilter, "search" | "segmentId"> = {}): Promise<number> {
    const [row] = await this.db
      .select({ n: count() })
      .from(contacts)
      .where(and(matching(projectId, search), this.inSegment(segmentId)));
    return Number(row.n);
  }

  private inSegment(segmentId: number | undefined): SQL | undefined {
    if (segmentId === undefined) return undefined;
    return exists(
      this.db
        .select({ one: sql`1` })
        .from(segmentMembers)
        .where(and(eq(segmentMembers.segmentId, segmentId), eq(segmentMembers.contactId, contacts.id))),
    );
  }

  async timeline(
    contact: Pick<Contact, "id" | "projectId" | "email">,
    { limit, after }: { limit: number; after?: ContactTimelineCursor },
  ): Promise<{ entries: ContactTimelineEntry[]; last: ContactTimelineCursor | null }> {
    // Each part reads its own newest rows through its index; the page is the newest of them all.
    const page = (kind: string, at: SQL, id: SQL) => sql`
      ${
        after
          ? sql`AND ${at} <= ${after.at}::timestamptz
                AND (${at}, ${kind}::text, ${id}::bigint) < (${after.at}::timestamptz, ${after.kind}::text, ${after.id}::bigint)`
          : sql``
      }
      ORDER BY ${at} DESC, ${id} DESC
      LIMIT ${limit}`;
    const result = (await this.db.execute(sql`
      SELECT kind, id, data, to_char(happened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
      FROM (
        (SELECT 'event'::text AS kind, e.id::bigint AS id, e.created_at AS happened_at,
          jsonb_build_object('name', e.name, 'payload', e.payload) AS data
        FROM contact_events e
        WHERE e.contact_id = ${contact.id}
        ${page("event", sql`e.created_at`, sql`e.id`)})
        UNION ALL
        (SELECT 'email'::text, l.id::bigint, l.sent_at,
          jsonb_build_object('name', c.name, 'recipient', l.email, 'status', l.status, 'error', l.error,
            'runId', l.workflow_execution_id,
            'opened', EXISTS (SELECT 1 FROM campaign_events o WHERE o.send_log_id = l.id AND o.type = 'OPEN'),
            'clicked', EXISTS (SELECT 1 FROM campaign_events k WHERE k.send_log_id = l.id AND k.type = 'CLICK'))
        FROM triggered_send_logs l
        JOIN campaigns c ON c.id = l.campaign_id
        WHERE l.email = ${contact.email} AND c.project_id = ${contact.projectId}
        ${page("email", sql`l.sent_at`, sql`l.id`)})
        UNION ALL
        (SELECT 'sms'::text, m.id::bigint, m.sent_at,
          jsonb_build_object('recipient', m.recipient, 'status', m.status, 'error', m.error, 'runId', m.workflow_execution_id)
        FROM message_logs m
        WHERE m.contact_id = ${contact.id} AND m.channel = 'sms'
        ${page("sms", sql`m.sent_at`, sql`m.id`)})
        UNION ALL
        (SELECT 'visit'::text, v.day, v.last_at, v.data
        FROM (
          SELECT d.day, max(d.last_at) AS last_at,
            jsonb_build_object('views', sum(d.n)::int,
              'pages', jsonb_agg(jsonb_build_object('path', d.path, 'count', d.n) ORDER BY d.n DESC, d.path)) AS data
          FROM (
            SELECT (extract(epoch FROM date_trunc('day', p.created_at AT TIME ZONE 'UTC')) / 86400)::bigint AS day,
              p.path, count(*)::int AS n, max(p.created_at) AS last_at
            FROM page_views p
            WHERE p.contact_id = ${contact.id}
            GROUP BY 1, 2
          ) d
          GROUP BY d.day
        ) v
        WHERE TRUE
        ${page("visit", sql`v.last_at`, sql`v.day`)})
        UNION ALL
        (SELECT 'run'::text, r.id::bigint, r.started_at,
          jsonb_build_object('workflowId', w.id, 'workflowName', w.name, 'status', r.status, 'exitReason', r.exit_reason,
            'isTest', r.is_test)
        FROM workflow_executions r
        JOIN workflows w ON w.id = r.workflow_id
        WHERE r.contact_id = ${contact.id}
        ${page("run", sql`r.started_at`, sql`r.id`)})
      ) x
      ORDER BY x.happened_at DESC, x.kind DESC, x.id DESC
      LIMIT ${limit}
    `)) as unknown as { rows: Array<{ kind: string; id: string | number; at: string; data: Record<string, unknown> }> };

    const last = result.rows.at(-1);
    return {
      entries: result.rows.map((row) => toEntry(row.kind, Number(row.id), new Date(row.at), row.data)),
      last: last ? { at: last.at, kind: last.kind, id: Number(last.id) } : null,
    };
  }
}

function matching(projectId: number, search: string | undefined): SQL | undefined {
  if (!search) return eq(contacts.projectId, projectId);
  // `%` and `_` in the search are letters to find, not wildcards.
  const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  return and(eq(contacts.projectId, projectId), or(ilike(contacts.email, pattern), ilike(contacts.name, pattern)));
}

function toEntry(kind: string, id: number, at: Date, data: Record<string, unknown>): ContactTimelineEntry {
  const text = (key: string) => (data[key] as string | null | undefined) ?? null;
  switch (kind) {
    case "event":
      return { kind: "event", id, at, name: String(data.name), payload: (data.payload as Record<string, unknown> | null) ?? {} };
    case "visit":
      return {
        kind: "visit",
        id,
        at,
        views: Number(data.views),
        pages: ((data.pages as Array<{ path: string; count: number }> | null) ?? []).slice(0, MAX_VISIT_PAGES),
      };
    case "run":
      return {
        kind: "run",
        id,
        at,
        workflowId: Number(data.workflowId),
        workflowName: String(data.workflowName),
        status: data.status as Extract<ContactTimelineEntry, { kind: "run" }>["status"],
        exitReason: text("exitReason"),
        isTest: data.isTest === true,
      };
    default:
      return {
        kind: "message",
        channel: kind === "sms" ? "sms" : "email",
        id,
        at,
        name: text("name"),
        recipient: String(data.recipient),
        status: String(data.status),
        error: text("error"),
        opened: data.opened === true,
        clicked: data.clicked === true,
        runId: data.runId == null ? null : Number(data.runId),
      };
  }
}
