// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import { AccessGuard, listInScope, type AccessAction, type OwnerScope } from "../access";
import { ServiceHooks } from "../hooks";
import type { Project, ProjectAutomationSettings } from "../domain";
import { FormValidationError, NotFoundError } from "../errors";
import type {
  IEmailProviderRepository,
  IProjectRepository,
} from "../ports";
import { parseInput } from "../validation";
import { channelOfProvider } from "../provider-channels";

export const CreateWorkspaceSchema = z.object({
  name: z.string().trim().min(1, "Project name is required").max(255),
  description: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .transform((v) => v || null),
});

/**
 * A reference in an update: absent keeps the stored one; "", "none" or null
 * clears it. (It used to clear on absent too, so a form that did not send a
 * picker unlinked that provider.)
 */
const referenceUpdate = z.preprocess(
  (val) => (val === "" || val === "none" ? null : val),
  z.coerce.number().int().positive().nullable().optional(),
);

/**
 * A partial update: every field may be left out, and a left-out field keeps
 * its stored value. Clearing is explicit: "" for the description, "", "none"
 * or null for a provider.
 */
export const UpdateWorkspaceSchema = z.object({
  name: CreateWorkspaceSchema.shape.name.optional(),
  description: z
    .string()
    .trim()
    .max(1000)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null)),
  providerId: referenceUpdate,
  /** The SMS provider; cleared like `providerId`. */
  smsProviderId: referenceUpdate,
});

/** A workspace's automation limits; `frequencyCap: null` removes the cap. */
export const AutomationSettingsSchema = z
  .object({
    frequencyCap: z
      .object({
        emails: z.number().int().min(1, "At least 1 email").max(1000),
        days: z.number().int().min(1, "At least 1 day").max(365),
      })
      .strict()
      .nullable(),
  })
  .strict();

export type CreateWorkspaceInput = z.input<typeof CreateWorkspaceSchema>;
export type UpdateWorkspaceInput = z.input<typeof UpdateWorkspaceSchema>;

export interface ProjectServiceRepositories {
  projects: IProjectRepository;
  /** The listings find the host's provider for a new workspace; needed only without custom providers. */
  providers: Pick<IEmailProviderRepository, "findById"> &
    Partial<Pick<IEmailProviderRepository, "listForUser" | "listForOrganization">>;
}

export interface ProjectServiceOptions {
  /**
   * False where the host sends all email (`EmailProviderService.customProviders`):
   * a new workspace sends through the host's `SENLO` provider at once, and
   * a workspace cannot be pointed at any other provider. Default: true.
   */
  customProviders?: boolean;
}

/**
 * Workspaces (projects). The providers a project points at must be ones the
 * user may access too, or a workspace could be pointed at someone else's
 * credentials.
 */
export class ProjectService {
  private readonly access: AccessGuard;

  constructor(
    private readonly repos: ProjectServiceRepositories,
    access?: AccessGuard,
    private readonly hooks: ServiceHooks = ServiceHooks.none,
    private readonly options: ProjectServiceOptions = {},
  ) {
    this.access = access ?? new AccessGuard(repos.projects);
  }

  /** The scope's `SENLO` provider, for a new workspace where the host sends all email. */
  private async hostedProviderId(scope: OwnerScope): Promise<number | null> {
    // Called on the repository itself: a class repository's methods need their `this`.
    const repo = this.repos.providers;
    if (!repo.listForUser || !repo.listForOrganization) return null;
    const providers = scope.organizationId
      ? await repo.listForOrganization(scope.organizationId)
      : await repo.listForUser(scope.userId);
    return providers.find((p) => p.type === "SENLO")?.id ?? null;
  }

  /** The projects in the user's scope (their own, or their organization's). */
  async listForUser(userId: string): Promise<Project[]> {
    return listInScope(await this.access.scopeFor(userId), this.repos.projects);
  }

  /** The project, if it is the user's. */
  require(userId: string, projectId: number, action: AccessAction): Promise<Project> {
    return this.access.requireProject(userId, projectId, action);
  }

  /**
   * How long the project keeps each email's details (delivery log, raw
   * events); `days: null` is forever. Statistics are kept either way.
   */
  async getLogRetention(userId: string, projectId: number): Promise<{ days: number | null }> {
    await this.access.requireProject(userId, projectId, "read");
    return { days: await this.hooks.logRetentionDays(projectId) };
  }

  /** The workspace's automation limits (the frequency cap of automation emails). */
  async getAutomationSettings(userId: string, projectId: number): Promise<ProjectAutomationSettings> {
    const project = await this.access.requireProject(userId, projectId, "read");
    return project.automationSettings ?? {};
  }

  /**
   * Sets or removes the frequency cap: at most N automation emails per
   * contact in D days. An email step over it is skipped and the run goes on.
   */
  async updateAutomationSettings(
    userId: string,
    projectId: number,
    rawInput: unknown,
  ): Promise<ProjectAutomationSettings> {
    const project = await this.access.requireProject(userId, projectId, "write");
    const input = parseInput(AutomationSettingsSchema, rawInput);
    const { frequencyCap: _before, ...others } = project.automationSettings ?? {};
    const settings: ProjectAutomationSettings = { ...others, ...(input.frequencyCap ? { frequencyCap: input.frequencyCap } : {}) };
    const updated = await this.repos.projects.update(projectId, { automationSettings: settings });
    if (!updated) throw new NotFoundError("Workspace");
    await this.hooks.audit({
      actor: { userId },
      action: "project.automation_settings_updated",
      target: { type: "project", id: projectId, projectId },
      details: { frequencyCap: input.frequencyCap },
    });
    return settings;
  }

  async create(userId: string, rawInput: unknown): Promise<Project> {
    const input = parseInput(CreateWorkspaceSchema, rawInput);
    const scope = await this.access.requireCreate(userId, "Workspace");
    await this.hooks.requireQuota({ type: "project.create", scope });
    const created = await this.repos.projects.create({
      name: input.name,
      description: input.description,
      userId,
      organizationId: scope.organizationId,
    });
    // Where the host sends all email, a new workspace sends through it from the start.
    const hosted = this.options.customProviders === false ? await this.hostedProviderId(scope) : null;
    const project = (hosted && (await this.repos.projects.update(created.id, { providerId: hosted }))) || created;
    await this.hooks.recordUsage({ type: "project.created", projectId: project.id, scope });
    await this.hooks.audit({
      actor: { userId },
      action: "project.created",
      target: { type: "project", id: project.id, projectId: project.id },
    });
    return project;
  }

  async update(userId: string, projectId: number, rawInput: unknown): Promise<Project> {
    await this.access.requireProject(userId, projectId, "write");
    const input = parseInput(UpdateWorkspaceSchema, rawInput);

    // A workspace has one provider per channel, each in its own field: an
    // SMS provider as the email one would fail at the first send.
    for (const [field, channel, label] of [
      ["providerId", "email", "Email provider"],
      ["smsProviderId", "sms", "SMS provider"],
    ] as const) {
      const id = input[field];
      if (!id) continue;
      const provider = await this.access.requireOwned(
        userId,
        await this.repos.providers.findById(id),
        label,
        // Linking uses the provider; it does not change it.
        "read",
      );
      if (channelOfProvider(provider) !== channel) {
        throw new FormValidationError({
          [field]: [channel === "sms" ? "Choose an SMS provider" : "Choose an email provider"],
        });
      }
      if (this.options.customProviders === false && provider.type !== "SENLO") {
        throw new FormValidationError({ [field]: ["Workspaces here send through Senlo sending only."] });
      }
    }

    // Absent fields are left out, not passed as undefined: a repository
    // should not have to know that undefined means "keep".
    const changes = Object.fromEntries(
      Object.entries({
        name: input.name,
        description: input.description,
        providerId: input.providerId,
        smsProviderId: input.smsProviderId,
      }).filter(([, v]) => v !== undefined),
    );
    const updated = await this.repos.projects.update(projectId, changes);
    if (!updated) throw new NotFoundError("Workspace");
    await this.hooks.audit({
      actor: { userId },
      action: "project.updated",
      target: { type: "project", id: projectId, projectId },
      // Only what the update named: an absent field was not touched.
      details: {
        ...(input.providerId === undefined ? {} : { providerId: input.providerId }),
        ...(input.smsProviderId === undefined ? {} : { smsProviderId: input.smsProviderId }),
      },
    });
    return updated;
  }

  async delete(userId: string, projectId: number): Promise<void> {
    await this.access.requireProject(userId, projectId, "write");
    await this.repos.projects.delete(projectId);
    await this.hooks.audit({
      actor: { userId },
      action: "project.deleted",
      target: { type: "project", id: projectId, projectId },
    });
  }
}
