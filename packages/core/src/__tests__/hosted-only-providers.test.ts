// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, it, expect } from "vitest";
import { AccessGuard } from "../access";
import { EmailProviderService } from "../services/emailProviderService";
import { ProjectService } from "../services/projectService";
import { ForbiddenError, FormValidationError } from "../errors";
import type { EmailProvider, Project } from "../domain";

const at = new Date();

function providerRepo(seed: EmailProvider[]) {
  const rows = new Map(seed.map((p) => [p.id, p]));
  return {
    rows,
    findById: async (id: number) => rows.get(id) ?? null,
    findAll: async () => [...rows.values()],
    // Methods that read `this`, as the real (class) repository's do: a service that calls them detached fails here too.
    listForUser(this: { rows: Map<number, EmailProvider> }, userId: string) {
      return Promise.resolve([...this.rows.values()].filter((p) => p.userId === userId));
    },
    listForOrganization(this: { rows: Map<number, EmailProvider> }, o: string) {
      return Promise.resolve([...this.rows.values()].filter((p) => p.organizationId === o));
    },
    create: async (data: Omit<EmailProvider, "id" | "createdAt" | "updatedAt">) => ({ ...data, id: 100, createdAt: at, updatedAt: at }),
    update: async (id: number, data: Partial<EmailProvider>) => {
      const p = rows.get(id);
      if (!p) return null;
      const u = { ...p, ...data };
      rows.set(id, u);
      return u;
    },
    delete: async (id: number) => void rows.delete(id),
  };
}

function projectRepo(seed: Project[]) {
  const rows = new Map(seed.map((p) => [p.id, p]));
  let nextId = 50;
  return {
    rows,
    create: async (data: { name: string; userId?: string | null }) => {
      const p = { id: nextId++, name: data.name, userId: data.userId, providerId: null, createdAt: at, updatedAt: at } as Project;
      rows.set(p.id, p);
      return p;
    },
    findById: async (id: number) => rows.get(id) ?? null,
    findAll: async () => [...rows.values()],
    listForUser: async (userId: string) => [...rows.values()].filter((p) => p.userId === userId),
    listForOrganization: async (o: string) => [...rows.values()].filter((p) => p.organizationId === o),
    update: async (id: number, data: Partial<Project>) => {
      const p = rows.get(id);
      if (!p) return null;
      const u = { ...p, ...data };
      rows.set(id, u);
      return u;
    },
    delete: async (id: number) => void rows.delete(id),
  };
}

const senlo: EmailProvider = {
  id: 1, userId: "alice", name: "Senlo sending", channel: "email", type: "SENLO", isActive: true, config: {}, createdAt: at, updatedAt: at,
};
const resend: EmailProvider = {
  id: 2, userId: "alice", name: "Old", channel: "email", type: "RESEND", isActive: true,
  config: { apiKey: "re_1", webhook_secret: "" }, createdAt: at, updatedAt: at,
};
const workspace = { id: 10, userId: "alice", name: "W", providerId: null, createdAt: at, updatedAt: at } as Project;

function setup(customProviders: boolean, seed: EmailProvider[] = [senlo, resend]) {
  const providers = providerRepo(seed);
  const projects = projectRepo([workspace]);
  const guard = new AccessGuard(projects as never);
  return {
    providers,
    projects,
    emailProvider: new EmailProviderService(providers, guard, undefined, projects as never, null, { customProviders }),
    project: new ProjectService({ projects: projects as never, providers }, guard, undefined, { customProviders }),
  };
}

describe("without custom providers (the host sends all email)", () => {
  it("refuses to add, change or point a workspace at another provider", async () => {
    const { emailProvider, project } = setup(false);
    expect(emailProvider.customProviders).toBe(false);
    await expect(emailProvider.create("alice", { name: "Mine", type: "RESEND", apiKey: "re_x" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(emailProvider.update("alice", 2, { name: "Renamed" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(project.update("alice", 10, { providerId: 2 })).rejects.toBeInstanceOf(FormValidationError);
  });

  it("keeps the host's provider: renaming works, deleting does not", async () => {
    const { emailProvider, providers } = setup(false);
    await emailProvider.update("alice", 1, { name: "Senlo" });
    expect(providers.rows.get(1)!.name).toBe("Senlo");
    await expect(emailProvider.delete("alice", 1)).rejects.toBeInstanceOf(ForbiddenError);
    await emailProvider.delete("alice", 2);
    expect(providers.rows.has(2)).toBe(false);
  });

  it("gives a new workspace the host's provider, or none before it exists", async () => {
    expect((await setup(false).project.create("alice", { name: "New" })).providerId).toBe(1);
    expect((await setup(false, [resend]).project.create("alice", { name: "New" })).providerId).toBeNull();
  });
});

describe("with custom providers (self-hosted)", () => {
  it("leaves a new workspace without a provider and lets providers be added", async () => {
    const { emailProvider, project } = setup(true);
    expect(emailProvider.customProviders).toBe(true);
    expect((await project.create("alice", { name: "New" })).providerId).toBeNull();
    await expect(project.update("alice", 10, { providerId: 2 })).resolves.toMatchObject({ providerId: 2 });
  });
});
