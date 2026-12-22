// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../client";
import { WorkflowRepository } from "../repositories/workflowRepository";
import { createTestDb, seedCampaign } from "./test-db";

let db: Database;
let close: () => Promise<void>;
let workflows: WorkflowRepository;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  workflows = new WorkflowRepository(db);
});

afterEach(async () => {
  await close();
});

const item = (projectId: number, planItem = "dunning") => ({
  projectId,
  name: "Failed payment",
  description: "Reminders",
  settings: { kind: "transactional" as const },
  planItem,
});

const graph = (prefix: string) => ({
  nodes: [
    { id: `${prefix}-t`, type: "trigger", data: { event: "payment_failed" } },
    { id: `${prefix}-x`, type: "exit", data: {} },
  ],
  edges: [{ id: `${prefix}-e`, sourceNodeId: `${prefix}-t`, targetNodeId: `${prefix}-x`, sourceHandle: null }],
});

const add = (projectId: number, prefix: string, planItem?: string) => {
  const { nodes, edges } = graph(prefix);
  return workflows.createPlanItem(item(projectId, planItem), nodes, edges);
};

describe("items of the lifecycle plan", () => {
  it("are drafts stored with their graph", async () => {
    const { projectId } = await seedCampaign(db);
    const created = (await add(projectId, "a"))!;
    expect(created).toMatchObject({ ...item(projectId), status: "DRAFT" });
    expect(await workflows.getNodes(created.id)).toHaveLength(2);
    expect(await workflows.getEdges(created.id)).toHaveLength(1);
  });

  it("are in a project once each, and once per project", async () => {
    const { projectId } = await seedCampaign(db);
    const other = await seedCampaign(db);
    expect(await add(projectId, "a")).not.toBeNull();
    expect(await add(projectId, "b")).toBeNull();
    expect(await add(projectId, "c", "win-back")).not.toBeNull();
    expect(await add(other.projectId, "d")).not.toBeNull();
    expect(await workflows.findByProject(projectId)).toHaveLength(2);
  });

  it("can be added again after they were deleted", async () => {
    const { projectId } = await seedCampaign(db);
    const first = (await add(projectId, "a"))!;
    await workflows.delete(first.id);
    expect(await add(projectId, "b")).not.toBeNull();
  });

  it("leave nothing behind when their graph cannot be stored", async () => {
    const { projectId } = await seedCampaign(db);
    await add(projectId, "a", "win-back");
    // The same node ids: they are unique across the instance.
    await expect(add(projectId, "a")).rejects.toThrow();
    expect((await workflows.findByProject(projectId)).map((w) => w.planItem)).toEqual(["win-back"]);
  });

  it("do not limit other automations", async () => {
    const { projectId } = await seedCampaign(db);
    await workflows.create({ projectId, name: "One", status: "DRAFT" });
    const two = await workflows.create({ projectId, name: "Two", status: "DRAFT" });
    expect(two.planItem).toBeNull();
  });
});
