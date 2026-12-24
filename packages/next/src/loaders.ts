// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { notFound } from "next/navigation";
import { ForbiddenError, NotFoundError, UnauthorizedError, providersOfChannel, sendingSetupOf } from "@senlo/core";
import type { ContactScreenProps, EventsScreenProps, SegmentScreenProps, TriggerDetailsScreenProps } from "@senlo/features";
import type { WorkflowEditorScreenProps } from "@senlo/features/workflow-editor";
import type { EditorScreenProps } from "./editor-screen";
import type { SenloHost } from "./host";

/*
 * Server page loaders: what a server page reads before it renders its
 * screen. Each takes the page's own props (Next passes `params` and
 * `searchParams` as promises) and returns the screen's props, so a host page
 * is the loader call plus the screen.
 *
 * One rule for failures: a bad id, a record the user may not see (or that
 * is gone) and a missing session are a 404, as the services already answer
 * "not found" for a foreign record; anything else is a fault and goes to the
 * route's error boundary instead of hiding behind a 404.
 */

/** A positive integer id from a route segment, or a 404. */
function pageId(value: string | undefined): number {
  const id = Number(value);
  if (!value || !Number.isInteger(id) || id <= 0) notFound();
  return id;
}

/** Runs a read; an expected "you cannot see this" becomes a 404, a fault is rethrown. */
async function orNotFound<T>(read: () => Promise<T | null>): Promise<T> {
  let result: T | null;
  try {
    result = await read();
  } catch (error) {
    if (
      error instanceof NotFoundError ||
      error instanceof ForbiddenError ||
      error instanceof UnauthorizedError
    ) {
      notFound();
    }
    throw error;
  }
  if (result === null) notFound();
  return result;
}

export interface EditorPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ campaignId?: string }>;
}

/** What `EditorScreen` needs besides the host's `call` (and `endpoints`, if not the defaults). */
export type EditorPageData = Omit<EditorScreenProps, "call" | "endpoints">;

/**
 * The editor page: the template, its trigger's variables and the project's
 * base URL, through the same access check as the editor's save and test
 * send. `?campaignId=` must be a trigger of the template's project.
 */
export async function loadEditorPage(host: SenloHost, page: EditorPageProps): Promise<EditorPageData> {
  const [{ id }, { campaignId: campaignParam }] = await Promise.all([page.params, page.searchParams]);
  const templateId = pageId(id);
  const campaignId = campaignParam ? pageId(campaignParam) : null;

  const { template, project, design, html, mergeTags, baseUrl, providerCount, testSandbox } = await orNotFound(async () => {
    const userId = await host.requireUserId();
    const services = host.getServices();
    const data = await services.template.loadEditorData(userId, templateId, campaignId);
    // Only counted when it matters: which message the test send dialog shows.
    // Email providers only: an SMS provider does not make the workspace able to send this template.
    const providerCount = data.project.providerId
      ? 0
      : providersOfChannel(await services.emailProvider.listForUser(userId), "email").length;
    return { ...data, providerCount };
  });

  return {
    initialDesign: design,
    html,
    templateId,
    projectId: template.projectId,
    campaignId,
    baseUrl,
    sendingSetup: sendingSetupOf(project, providerCount, testSandbox),
    previewData: { workspaceName: project.name },
    templateName: template.name,
    templateSubject: template.subject,
    templateLocale: template.locale,
    templatePreheader: template.preheader,
    mergeTags,
  };
}

export interface TriggerPageProps {
  params: Promise<{ id: string; triggerId: string }>;
}

/** The trigger page: the trigger with its template, project and stats. */
export async function loadTriggerPage(
  host: SenloHost,
  page: TriggerPageProps,
): Promise<TriggerDetailsScreenProps> {
  const triggerId = pageId((await page.params).triggerId);
  const details = await orNotFound(async () =>
    host.getServices().campaign.getDetails(await host.requireUserId(), triggerId),
  );
  const { appUrl, defaultFromEmail } = host.getConfig();
  return {
    details,
    apiEndpointUrl: `${appUrl}/api/triggered`,
    // Where the host restricts senders the service knows better than the server's config.
    defaultFromEmail: details.defaultFromEmail === undefined ? defaultFromEmail : details.defaultFromEmail,
  };
}

export interface WorkflowPageProps {
  /** `tab` on `/automations/[workflowId]/[tab]`; absent on `/automations/[workflowId]`. */
  params: Promise<{ id: string; workflowId: string; tab?: string }>;
}

/** The tabs of an automation's page (`WORKFLOW_TABS` in `@senlo/features`), checked here on the server. */
const WORKFLOW_PAGE_TABS = ["overview", "workflow", "messages", "ab-tests", "runs", "sent", "connect"] as const;

/**
 * An automation's page: the workflow, its saved graph, the address its test
 * run dialog starts with, and the tab the address names (an unknown tab is
 * a 404; without one the screen picks by status).
 */
export async function loadWorkflowPage(
  host: SenloHost,
  page: WorkflowPageProps,
): Promise<WorkflowEditorScreenProps> {
  const params = await page.params;
  const workflowId = pageId(params.workflowId);
  const tab = params.tab;
  if (tab !== undefined && !(WORKFLOW_PAGE_TABS as readonly string[]).includes(tab)) notFound();
  return orNotFound(async () => {
    const userId = await host.requireUserId();
    const services = host.getServices();
    const [graph, defaults] = await Promise.all([
      services.workflow.getGraph(userId, workflowId),
      services.automationRuns.testRunDefaults(userId, workflowId),
    ]);
    return {
      ...graph,
      testEmail: defaults.email,
      eventsEndpoint: `${host.getConfig().appUrl}/api/events`,
      ...(tab ? { initialTab: tab as NonNullable<WorkflowEditorScreenProps["initialTab"]> } : {}),
    };
  });
}

/** The Events page. The screen reads the events itself; only the address apps send to comes from the server's config. */
export async function loadEventsPage(host: SenloHost, page: { params: Promise<{ id: string }> }): Promise<EventsScreenProps> {
  // Reading the params keeps the page dynamic, so the address is the running server's and not the build's.
  pageId((await page.params).id);
  return { eventsEndpoint: `${host.getConfig().appUrl}/api/events` };
}

export interface ContactPageProps {
  params: Promise<{ id: string; contactId: string }>;
}

/** A contact's page. A contact of another workspace is a 404, even one the user may see: the page is inside this one. */
export async function loadContactPage(host: SenloHost, page: ContactPageProps): Promise<ContactScreenProps> {
  const params = await page.params;
  const [workspaceId, contactId] = [pageId(params.id), pageId(params.contactId)];
  return orNotFound(async () => {
    const details = await host.getServices().contact.get(await host.requireUserId(), contactId);
    return details.contact.projectId === workspaceId ? { details } : null;
  });
}

export interface SegmentPageProps {
  params: Promise<{ id: string; segmentId: string }>;
}

/** A segment's page; one of another workspace is a 404, as with contacts. */
export async function loadSegmentPage(host: SenloHost, page: SegmentPageProps): Promise<SegmentScreenProps> {
  const params = await page.params;
  const [workspaceId, segmentId] = [pageId(params.id), pageId(params.segmentId)];
  return orNotFound(async () => {
    const segment = await host.getServices().segment.get(await host.requireUserId(), segmentId);
    return segment.projectId === workspaceId ? { segment } : null;
  });
}
