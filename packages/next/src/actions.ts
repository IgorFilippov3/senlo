// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  AppError,
  logError,
  type ActionResult,
  type ApiPermission,
  type EmailDesignDocument,
  type EmailTemplateVersion,
  type EmailTemplateVersionSummary,
  type RowBlock,
  type SavedRow,
} from "@senlo/core";
import type { Services } from "@senlo/core/server";
import type { ActionNameOf, SenloActions } from "@senlo/features";
import { validateId, withErrorHandling, withFormErrors } from "./errors";
import type { SenloHost } from "./host";

/** The editor's server calls, shaped as `EditorLayout` takes them (`onSave`, `onSendTest`, saved rows). */
export interface SenloEditorActions {
  save(
    id: number,
    design: EmailDesignDocument,
    html: string,
    metadata?: { name: string; subject: string; locale?: string; preheader?: string | null },
  ): Promise<{ success: boolean; error?: string }>;
  sendTest(
    id: number,
    targetEmail: string,
    fromEmail: string,
    design: EmailDesignDocument,
    subject: string,
  ): Promise<{ success: boolean; error?: string }>;
  /** The HTML editor's save (an HTML template: imported code, no design). */
  saveHtml(
    id: number,
    html: string,
    metadata: { name: string; subject: string; locale?: string; preheader?: string | null },
  ): Promise<{ success: boolean; error?: string }>;
  /** The HTML editor's test send: the code as it is in the editor, saved or not. */
  sendTestHtml(
    id: number,
    targetEmail: string,
    fromEmail: string,
    html: string,
    subject: string,
  ): Promise<{ success: boolean; error?: string }>;
  listSavedRows(): Promise<SavedRow[]>;
  saveRow(name: string, data: RowBlock, projectId?: number): Promise<{ success: boolean; data?: SavedRow }>;
  deleteSavedRow(id: number): Promise<{ success: boolean }>;
  listVersions(
    templateId: number,
  ): Promise<{ success: boolean; data?: EmailTemplateVersionSummary[]; error?: string }>;
  getVersion(
    templateId: number,
    versionId: number,
  ): Promise<{ success: boolean; data?: EmailTemplateVersion; error?: string }>;
}

/** Everything a signed-in user's client may call: the data layer plus the editor. */
export interface SenloServerActions extends SenloActions {
  editor: SenloEditorActions;
}

/** Calls that need no session. */
export interface SenloPublicActions {
  unsubscribe: {
    /** The unsubscribe page; `confirmEmail` answers a legacy link's "type your address". */
    process(
      token: string,
      confirmEmail?: string,
    ): Promise<ActionResult<{ alreadyUnsubscribed?: boolean; needsEmail?: boolean }>>;
  };
}

export type SenloServerActionName = ActionNameOf<SenloServerActions>;
export type SenloPublicActionName = ActionNameOf<SenloPublicActions>;

type MethodOf<A, N> = N extends `${infer G}.${infer M}`
  ? G extends keyof A
    ? M extends keyof A[G]
      ? A[G][M]
      : never
    : never
  : never;

/**
 * How one action runs on the server. `refresh` actions change data: after
 * one succeeds the dispatcher calls `host.onMutated`, where a Next.js host
 * revalidates its pages.
 */
interface Handler<F> {
  refresh: boolean;
  run: F extends (...args: infer P) => infer R ? (host: SenloHost, ...args: P) => R : never;
}

type HandlerTable<A> = { [N in ActionNameOf<A>]: Handler<MethodOf<A, N>> };

type Run<P extends unknown[], T> = (services: Services, userId: string, ...args: P) => Promise<T>;

/** A call that changes nothing, as an `ActionResult`. */
const read = <P extends unknown[], T>(fn: Run<P, T>) => ({
  refresh: false,
  run: (host: SenloHost, ...args: P) =>
    withErrorHandling(async () => fn(host.getServices(), await host.requireUserId(), ...args)),
});

/** A change, as an `ActionResult`. */
const write = <P extends unknown[], T>(fn: Run<P, T>, refresh = true) => ({
  ...read(fn),
  refresh,
});

/** A change behind a form: a `FormValidationError` keeps its fields. */
const form = <P extends unknown[], T>(fn: Run<P, T>) => ({
  refresh: true,
  run: (host: SenloHost, ...args: P) =>
    withFormErrors(async () => fn(host.getServices(), await host.requireUserId(), ...args)),
});

/** Sample values as an object; whatever else a client sends is no sample. */
const sampleOf = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/**
 * Every server action behind `SenloActions` and the editor, as today's
 * self-hosted Server Actions ran them. A member added to `SenloActions`
 * without an entry here fails to compile.
 */
const handlers: HandlerTable<SenloServerActions> = {
  "workspaces.list": read((s, userId) => s.project.listForUser(userId)),
  "workspaces.create": form((s, userId, values) => s.project.create(userId, values)),
  "workspaces.update": form((s, userId, projectId: number, values) => s.project.update(userId, projectId, values)),
  "workspaces.logRetention": read((s, userId, projectId: number) => s.project.getLogRetention(userId, projectId)),
  "workspaces.automationSettings": read((s, userId, projectId: number) =>
    s.project.getAutomationSettings(userId, projectId),
  ),
  "workspaces.updateAutomationSettings": write((s, userId, projectId: number, settings: unknown) =>
    s.project.updateAutomationSettings(userId, projectId, settings),
  ),
  "workspaces.delete": write(async (s, userId, projectId: number) => {
    await s.project.delete(userId, projectId);
  }),

  "templates.list": read((s, userId, projectId: number) =>
    s.template.listProjectTemplates(userId, validateId(projectId, "projectId")),
  ),
  "templates.preview": read((s, userId, templateId: number, sample?: unknown) =>
    s.template.preview(userId, validateId(templateId, "templateId"), sampleOf(sample)),
  ),
  "templates.sendToMe": write(
    (s, userId, templateId: number, sample?: unknown) => s.template.sendToMe(userId, validateId(templateId, "templateId"), sampleOf(sample)),
    false,
  ),
  "templates.create": write((s, userId, projectId: number, values) =>
    s.template.create(userId, validateId(projectId, "projectId"), values),
  ),
  "templates.delete": write(async (s, userId, projectId: number, templateId: number) => {
    await s.template.delete(userId, validateId(projectId, "projectId"), templateId);
  }),
  // The key goes to Mandrill and nowhere else: not stored, and errors never carry it.
  "templates.mandrillList": read((s, userId, projectId: number, key: string) =>
    s.templateImport.listMandrill(userId, validateId(projectId, "projectId"), key),
  ),
  "templates.mandrillImport": write(
    (s, userId, projectId: number, key: string, slugs: string[], options?: { createTriggers?: boolean; importRejects?: boolean }) =>
      s.templateImport.importMandrill(userId, validateId(projectId, "projectId"), key, slugs, {
        createTriggers: options?.createTriggers !== false,
        importRejects: options?.importRejects === true,
      }),
  ),

  "campaigns.listForProject": read((s, userId, projectId: number) => s.campaign.listForProject(userId, projectId)),
  "campaigns.events": read((s, userId, campaignId: number, { page, pageSize, type, search }) =>
    s.campaign.getEvents(userId, campaignId, { page, pageSize, type, search }),
  ),
  "campaigns.linkStats": read((s, userId, campaignId: number) => s.campaign.getLinkStats(userId, campaignId)),
  "campaigns.timeSeries": read((s, userId, campaignId: number, options) =>
    s.campaign.getTimeSeriesStats(userId, campaignId, options),
  ),
  "campaigns.createTriggered": form((s, userId, values) => s.campaign.createTriggered(userId, values)),
  "campaigns.emailDefaults": read((s, userId, projectId: number) => s.campaign.emailDefaults(userId, validateId(projectId, "projectId"))),
  // The automation editor keeps its canvas; refreshing the page under it would reset it.
  "campaigns.createEmail": {
    ...form((s, userId, projectId: number, values) => s.campaign.createEmail(userId, validateId(projectId, "projectId"), values)),
    refresh: false,
  },
  "campaigns.updateTriggered": form((s, userId, campaignId: number, values) =>
    s.campaign.updateTriggered(userId, campaignId, values),
  ),
  "campaigns.delete": write(async (s, userId, campaignId: number) => {
    await s.campaign.delete(userId, campaignId);
  }),

  "emailProviders.list": read((s, userId) => s.emailProvider.listForUser(userId)),
  "emailProviders.create": form((s, userId, values) => s.emailProvider.create(userId, values)),
  "emailProviders.update": form((s, userId, providerId: number, values) =>
    s.emailProvider.update(userId, providerId, values),
  ),
  "emailProviders.delete": write(async (s, userId, providerId: number, options?: { replacementId?: number | null }) => {
    await s.emailProvider.delete(userId, providerId, options ?? {});
  }),

  "apiKeys.list": read((s, userId, projectId: number) =>
    s.settings.listApiKeys(userId, validateId(projectId, "projectId")),
  ),
  // The only response that carries the plain key; the list never does.
  "apiKeys.create": write((s, userId, projectId: number, name: string, permissions?: ApiPermission[]) =>
    s.settings.createApiKey(userId, validateId(projectId, "projectId"), name, permissions),
  ),
  "apiKeys.delete": write(async (s, userId, apiKeyId: number) => {
    await s.settings.deleteApiKey(userId, validateId(apiKeyId, "apiKeyId"));
  }),

  "contacts.list": read((s, userId, projectId: number, filter) =>
    s.contact.list(userId, validateId(projectId, "projectId"), filter),
  ),
  "contacts.timeline": read((s, userId, contactId: number, cursor?: string | null) =>
    s.contact.timeline(userId, validateId(contactId, "contactId"), cursor),
  ),

  "segments.list": read((s, userId, projectId: number) => s.segment.list(userId, validateId(projectId, "projectId"))),
  "segments.get": read((s, userId, segmentId: number) => s.segment.get(userId, validateId(segmentId, "segmentId"))),
  "segments.uses": read((s, userId, segmentId: number) => s.segment.uses(userId, validateId(segmentId, "segmentId"))),
  "segments.create": form((s, userId, projectId: number, values) =>
    s.segment.create(userId, validateId(projectId, "projectId"), values),
  ),
  "segments.update": form((s, userId, segmentId: number, values) =>
    s.segment.update(userId, validateId(segmentId, "segmentId"), values),
  ),
  "segments.delete": write((s, userId, segmentId: number) => s.segment.delete(userId, validateId(segmentId, "segmentId"))),
  "segments.preview": read((s, userId, projectId: number, rules) =>
    s.segment.preview(userId, validateId(projectId, "projectId"), rules),
  ),

  "suppressions.listForProject": read((s, userId, projectId: number) =>
    s.audience.listProjectSuppressions(userId, projectId),
  ),
  "suppressions.delete": write(async (s, userId, suppressionId: number) => {
    await s.audience.removeSuppression(userId, suppressionId);
  }),

  "dashboard.get": read((s, userId, projectId: number, { days, eventLimit }) =>
    s.dashboard.getData(userId, projectId, { days, eventLimit }),
  ),

  "events.list": read((s, userId, projectId: number) => s.eventRegistry.list(userId, validateId(projectId, "projectId"))),
  "events.suggestFields": read((s, userId, projectId: number, name: string) =>
    s.eventRegistry.suggestFields(userId, validateId(projectId, "projectId"), name),
  ),
  // Events are read through queries only. An event is also made from the automation
  // editor, where refreshing the page would put the saved graph over unsaved steps.
  "events.create": {
    ...form((s, userId, projectId: number, values: unknown) =>
      s.eventRegistry.create(userId, validateId(projectId, "projectId"), values),
    ),
    refresh: false,
  },
  "events.update": {
    ...form((s, userId, projectId: number, name: string, values: unknown) =>
      s.eventRegistry.update(userId, validateId(projectId, "projectId"), name, values),
    ),
    refresh: false,
  },
  "events.delete": write(async (s, userId, projectId: number, name: string) => {
    await s.eventRegistry.delete(userId, validateId(projectId, "projectId"), name);
  }, false),

  // Read through queries only, like the events.
  "integrations.list": read((s, userId, projectId: number) => s.integrations.list(userId, validateId(projectId, "projectId"))),
  "integrations.connect": {
    ...form((s, userId, projectId: number, provider: string, values: unknown) =>
      s.integrations.connect(userId, validateId(projectId, "projectId"), provider, values),
    ),
    refresh: false,
  },
  "integrations.disconnect": write(
    (s, userId, projectId: number, provider: string) =>
      s.integrations.disconnect(userId, validateId(projectId, "projectId"), provider),
    false,
  ),
  "integrations.import": write(
    (s, userId, projectId: number, provider: string) =>
      s.integrations.startImport(userId, validateId(projectId, "projectId"), provider),
    false,
  ),
  "integrations.recentWebhooks": read((s, userId, projectId: number, provider: string) =>
    s.integrations.recentWebhooks(userId, validateId(projectId, "projectId"), provider),
  ),

  // Read through queries only.
  "siteTracking.get": read((s, userId, projectId: number) => s.siteTracking.get(userId, validateId(projectId, "projectId"))),
  "siteTracking.setDomains": {
    ...form((s, userId, projectId: number, values: unknown) =>
      s.siteTracking.setDomains(userId, validateId(projectId, "projectId"), values),
    ),
    refresh: false,
  },
  "siteTracking.rotateKey": write((s, userId, projectId: number) => s.siteTracking.rotateKey(userId, validateId(projectId, "projectId")), false),
  "siteTracking.rotateIdentitySecret": write(
    (s, userId, projectId: number) => s.siteTracking.rotateIdentitySecret(userId, validateId(projectId, "projectId")),
    false,
  ),

  "lifecyclePlan.get": read((s, userId, projectId: number) => s.lifecyclePlan.get(userId, validateId(projectId, "projectId"))),
  "lifecyclePlan.install": form((s, userId, projectId: number, values: unknown) =>
    s.lifecyclePlan.install(userId, validateId(projectId, "projectId"), values),
  ),
  "lifecyclePlan.hide": write((s, userId, projectId: number) => s.lifecyclePlan.hide(userId, validateId(projectId, "projectId")), false),

  "workflows.list": read((s, userId, projectId: number) => s.workflow.listForProject(userId, projectId)),
  "workflows.create": write((s, userId, projectId: number, name: string, segmentId?: number) =>
    s.workflow.create(userId, projectId, { name, segmentId }),
  ),
  // The editor keeps its own canvas; refreshing the page under it would reset it.
  "workflows.saveGraph": write(async (s, userId, workflowId: number, { nodes, edges }) => {
    await s.workflow.saveGraph(userId, workflowId, { nodes, edges });
  }, false),
  "workflows.setStatus": write(async (s, userId, workflowId: number, status) => {
    await s.workflow.setStatus(userId, workflowId, status);
  }),
  "workflows.delete": write(async (s, userId, workflowId: number) => {
    await s.workflow.delete(userId, workflowId);
  }),
  "workflows.stats": read(async (s, userId, workflowId: number) => {
    await s.workflow.requireWorkflow(userId, workflowId, "read");
    return s.automation.getWorkflowStats(workflowId);
  }),
  // Like a graph save: the editor keeps its own state.
  "workflows.updateSettings": write(async (s, userId, workflowId: number, settings: unknown) => {
    return s.workflow.updateSettings(userId, workflowId, settings);
  }, false),
  "workflows.runStats": read(async (s, userId, workflowId: number) => {
    await s.workflow.requireWorkflow(userId, workflowId, "read");
    return s.automation.getRunStats(workflowId);
  }),
  "workflows.connect": read((s, userId, workflowId: number) => s.workflow.connectInfo(userId, workflowId)),
  "workflows.fieldSuggestions": read((s, userId, projectId: number, eventName: string | null) =>
    s.workflow.fieldSuggestions(userId, projectId, eventName),
  ),
  "workflows.createFromTemplate": write((s, userId, projectId: number, input: unknown) =>
    s.workflow.createFromTemplate(userId, projectId, input),
  ),
  "workflows.export": read((s, userId, workflowId: number) => s.workflow.exportWorkflow(userId, workflowId)),
  "workflows.import": write((s, userId, projectId: number, input: unknown) =>
    s.workflow.importWorkflow(userId, projectId, input),
  ),
  "workflows.runs": read((s, userId, workflowId: number, filter: unknown) =>
    s.automationRuns.listRuns(userId, workflowId, filter),
  ),
  "workflows.run": read((s, userId, runId: number) => s.automationRuns.getRun(userId, runId)),
  // The runs list and the timeline refetch through their queries; no page refresh.
  "workflows.cancelRun": write((s, userId, runId: number) => s.automationRuns.cancelRun(userId, runId), false),
  "workflows.testRun": write((s, userId, workflowId: number, input: unknown) =>
    s.automationRuns.startTestRun(userId, workflowId, input), false),
  "workflows.contactRuns": read((s, userId, projectId: number, email: string) =>
    s.automationRuns.contactRuns(userId, projectId, email),
  ),
  "workflows.report": read((s, userId, workflowId: number, period: unknown) =>
    s.automationRuns.report(userId, workflowId, period),
  ),
  "workflows.sent": read((s, userId, workflowId: number, filter: unknown) =>
    s.automationRuns.sentMessages(userId, workflowId, filter),
  ),
  "workflows.abTests": read((s, userId, workflowId: number) => s.automationRuns.abTests(userId, workflowId)),
  // The A/B tests tab refetches through its query; the editor keeps its canvas.
  "workflows.selectAbWinner": write(
    (s, userId, workflowId: number, input: unknown) => s.automationRuns.selectAbWinner(userId, workflowId, input),
    false,
  ),

  "editor.save": {
    refresh: true,
    run: async (host, id, design, html, metadata) => {
      try {
        const userId = await host.requireUserId();
        await host.getServices().template.saveFromEditor(userId, id, { design, html, metadata });
        return { success: true };
      } catch (error) {
        logError(host.logger, "Failed to save template from editor", error, { templateId: id });
        // The detail is in the log; the client gets a generic message so
        // driver output and internal paths do not reach the browser.
        return { success: false, error: "Could not save the template. Please try again." };
      }
    },
  },
  "editor.sendTest": {
    refresh: false,
    run: async (host, templateId, targetEmail, fromEmail, design, subject) => {
      try {
        const userId = await host.requireUserId();
        // Sent now, not queued: the dialog shows what the provider answered.
        const { sandbox } = await host.getServices().template.sendTest(userId, templateId, {
          to: targetEmail,
          from: fromEmail,
          design,
          subject,
        });
        return sandbox ? { success: true, sandbox } : { success: true };
      } catch (error) {
        logError(host.logger, "Failed to send test email from editor", error, { templateId });
        // Typed errors carry a message meant for the user; anything else stays in the log.
        const message = error instanceof AppError ? error.message : "Could not send the test email.";
        return { success: false, error: message };
      }
    },
  },
  "editor.saveHtml": {
    refresh: true,
    run: async (host, id, html, metadata) => {
      try {
        const userId = await host.requireUserId();
        await host.getServices().template.saveHtml(userId, id, { html, ...metadata });
        return { success: true };
      } catch (error) {
        logError(host.logger, "Failed to save HTML template", error, { templateId: id });
        // A typed error (empty or oversized HTML, a missing name) is for the user.
        const message = error instanceof AppError ? error.message : "Could not save the template. Please try again.";
        return { success: false, error: message };
      }
    },
  },
  "editor.sendTestHtml": {
    refresh: false,
    run: async (host, templateId, targetEmail, fromEmail, html, subject) => {
      try {
        const userId = await host.requireUserId();
        const { sandbox } = await host.getServices().template.sendTest(userId, templateId, {
          to: targetEmail,
          from: fromEmail,
          html: typeof html === "string" ? html : "",
          subject,
        });
        return sandbox ? { success: true, sandbox } : { success: true };
      } catch (error) {
        logError(host.logger, "Failed to send test email from the HTML editor", error, { templateId });
        const message = error instanceof AppError ? error.message : "Could not send the test email.";
        return { success: false, error: message };
      }
    },
  },
  "editor.listVersions": {
    refresh: false,
    run: async (host, templateId) => {
      try {
        const userId = await host.requireUserId();
        return { success: true, data: await host.getServices().template.listVersions(userId, validateId(templateId, "templateId")) };
      } catch (error) {
        logError(host.logger, "Failed to list template versions", error, { templateId });
        return { success: false, error: "Could not load the history." };
      }
    },
  },
  "editor.getVersion": {
    refresh: false,
    run: async (host, templateId, versionId) => {
      try {
        const userId = await host.requireUserId();
        const data = await host
          .getServices()
          .template.getVersion(userId, validateId(templateId, "templateId"), validateId(versionId, "versionId"));
        return { success: true, data };
      } catch (error) {
        logError(host.logger, "Failed to load a template version", error, { templateId, versionId });
        return { success: false, error: "Could not load this version." };
      }
    },
  },
  "editor.listSavedRows": {
    refresh: false,
    run: async (host) => {
      const userId = await host.currentUserId();
      if (!userId) return [];
      return host.getServices().savedRow.list(userId);
    },
  },
  "editor.saveRow": {
    refresh: false,
    run: async (host, name, data, projectId) => {
      try {
        const userId = await host.requireUserId();
        const savedRow = await host.getServices().savedRow.save(userId, { name, data, projectId });
        return { success: true, data: savedRow };
      } catch (error) {
        logError(host.logger, "Failed to save row", error);
        return { success: false };
      }
    },
  },
  "editor.deleteSavedRow": {
    refresh: false,
    run: async (host, id) => {
      try {
        const userId = await host.requireUserId();
        await host.getServices().savedRow.delete(userId, id);
        return { success: true };
      } catch (error) {
        logError(host.logger, "Failed to delete saved row", error, { id });
        return { success: false };
      }
    },
  },
};

const publicHandlers: HandlerTable<SenloPublicActions> = {
  "unsubscribe.process": {
    refresh: false,
    run: (host, token, confirmEmail) =>
      withErrorHandling(async () => {
        // Tight: a legacy link is confirmed by typing the address, and that
        // must not be guessable by trying addresses in a loop. Per IP and per
        // link, so the limit holds even when the IP is unknown.
        await host.rateLimit.limitAction("unsubscribe", `token:${String(token).slice(0, 128)}`);
        const result = await host.getServices().unsubscribe.process(token, { confirmEmail });

        if (!result.ok) {
          if (result.reason === "confirm_email") return { needsEmail: true };
          throw result.reason === "invalid"
            ? new AppError("VALIDATION_ERROR", "This unsubscribe link is not valid.")
            : new AppError(
                "NOT_FOUND",
                confirmEmail ? "That address does not match this link." : "Recipient not found",
              );
        }

        return result.alreadyUnsubscribed ? { alreadyUnsubscribed: true } : {};
      }),
  },
};

const unknownAction = (): ActionResult<never> => ({
  success: false,
  error: new AppError("VALIDATION_ERROR", "Unknown action").toJSON(),
});

const succeeded = (result: unknown) =>
  typeof result === "object" && result !== null && (result as { success?: unknown }).success === true;

async function dispatch(
  table: Record<string, Handler<(...args: never[]) => Promise<unknown>>>,
  host: SenloHost,
  name: unknown,
  args: unknown,
): Promise<unknown> {
  // Both come from the browser: only a listed name with an argument list runs.
  if (typeof name !== "string" || !Object.hasOwn(table, name) || !Array.isArray(args)) {
    return unknownAction();
  }
  const handler = table[name];
  const result = await (handler.run as (host: SenloHost, ...args: unknown[]) => Promise<unknown>)(host, ...args);
  if (handler.refresh && succeeded(result)) {
    await host.onMutated?.(name);
  }
  return result;
}

/**
 * Runs a signed-in user's action by name: the body of the host's one Server
 * Action. Every call checks the session itself; without one a data-layer
 * call resolves to `UNAUTHORIZED`.
 *
 * ```ts
 * "use server";
 * export async function senloAction(name: string, args: unknown[]) {
 *   return dispatchSenloAction(host, name, args);
 * }
 * ```
 */
export function dispatchSenloAction(host: SenloHost, name: unknown, args: unknown): Promise<unknown> {
  return dispatch(handlers as never, host, name, args);
}

/** Runs an action that needs no session (the unsubscribe page). */
export function dispatchPublicAction(host: SenloHost, name: unknown, args: unknown): Promise<unknown> {
  return dispatch(publicHandlers as never, host, name, args);
}
