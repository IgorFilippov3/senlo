import { eq, desc, and, asc, gt, inArray, isNotNull, lt, max, min, ne, sql } from "drizzle-orm";
import { BaseRepositoryWithTimestamps } from "./baseRepository";
import * as schema from "../schema";
import {
  IWorkflowRepository,
  Workflow,
  WorkflowNode,
  WorkflowEdge,
  WorkflowGraphSnapshot,
  WorkflowSettings,
  WorkflowVersion,
  type WorkflowSteps,
  type SecretCipher,
} from "@senlo/core";
import type { Database } from "../client";

/** The trigger node's event name in a graph, or null. */
export function graphTriggerEvent(graph: WorkflowGraphSnapshot): string | null {
  const trigger = graph.nodes.find((n) => n.type === "trigger");
  const event = trigger?.data?.event;
  return typeof event === "string" && event !== "" ? event : null;
}

/** For a repository built without a cipher: sealing refuses, nothing opens. */
const noSecrets: SecretCipher = {
  seal: async () => {
    throw new Error("WorkflowRepository was built without a SecretCipher: pass `secrets`");
  },
  open: async () => null,
};

function mapVersion(row: typeof schema.workflowVersions.$inferSelect): WorkflowVersion {
  return {
    id: row.id,
    workflowId: row.workflowId,
    version: row.version,
    graph: row.graph as WorkflowGraphSnapshot,
    settings: (row.settings as WorkflowSettings | null) ?? {},
    isTest: row.isTest,
    createdAt: row.createdAt,
  };
}

/** The steps and edges of a workflow that has none, inside the caller's transaction. */
async function insertGraph(
  tx: Pick<Database, "insert">,
  workflowId: number,
  nodes: Omit<WorkflowNode, "workflowId">[],
  edges: Omit<WorkflowEdge, "workflowId">[],
): Promise<void> {
  if (nodes.length > 0) {
    await tx.insert(schema.workflowNodes).values(
      nodes.map((n) => ({
        ...n,
        workflowId,
      })),
    );
  }

  if (edges.length > 0) {
    await tx.insert(schema.workflowEdges).values(
      edges.map((e) => ({
        ...e,
        workflowId,
      })),
    );
  }
}

export class WorkflowRepository
  extends BaseRepositoryWithTimestamps<
    typeof schema.workflows,
    typeof schema.workflows.$inferSelect,
    Workflow
  >
  implements IWorkflowRepository
{
  protected table = schema.workflows;

  /**
   * `secrets` seals step secrets (HTTP request header values); see
   * `sealSecret`. `createRepositories` passes the app's cipher; a script that
   * only reads and publishes graphs may leave it out.
   */
  constructor(
    db: Database,
    private readonly secrets: SecretCipher = noSecrets,
  ) {
    super(db);
  }

  sealSecret(value: string): Promise<string> {
    return this.secrets.seal(value);
  }

  async openSecret(token: string): Promise<string | null> {
    const value = await this.secrets.open(token);
    return typeof value === "string" ? value : null;
  }

  protected mapToEntity(row: typeof schema.workflows.$inferSelect): Workflow {
    return {
      ...row,
      status: row.status as Workflow["status"],
      settings: (row.settings as WorkflowSettings | null) ?? {},
    };
  }

  async create(
    data: Omit<Workflow, "id" | "createdAt" | "updatedAt">,
  ): Promise<Workflow> {
    const [row] = await this.db.insert(this.table).values(data).returning();
    return this.mapToEntity(row);
  }

  async createPlanItem(
    data: Pick<Workflow, "projectId" | "name" | "description" | "settings"> & { planItem: string },
    nodes: Omit<WorkflowNode, "workflowId">[],
    edges: Omit<WorkflowEdge, "workflowId">[],
  ): Promise<Workflow | null> {
    return this.db.transaction(async (tx) => {
      // The unique (project_id, plan_item) decides a race: only the insert that wins returns a row.
      const [row] = await tx
        .insert(this.table)
        .values({ ...data, status: "DRAFT" })
        .onConflictDoNothing({ target: [this.table.projectId, this.table.planItem] })
        .returning();
      if (!row) return null;
      await insertGraph(tx, row.id, nodes, edges);
      return this.mapToEntity(row);
    });
  }

  async findByProject(projectId: number): Promise<Workflow[]> {
    const rows = await this.db
      .select()
      .from(this.table)
      .where(eq(this.table.projectId, projectId))
      .orderBy(desc(this.table.createdAt));

    return rows.map((row) => this.mapToEntity(row));
  }

  async countByProject(projectId: number): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(this.table)
      .where(eq(this.table.projectId, projectId));
    return row?.count ?? 0;
  }

  async findPageByProject(projectId: number, limit: number, beforeId: number | null): Promise<Workflow[]> {
    const rows = await this.db
      .select()
      .from(this.table)
      .where(
        beforeId === null
          ? eq(this.table.projectId, projectId)
          : and(eq(this.table.projectId, projectId), lt(this.table.id, beforeId)),
      )
      .orderBy(desc(this.table.id))
      .limit(limit);
    return rows.map((row) => this.mapToEntity(row));
  }

  async update(
    id: number,
    data: Partial<
      Omit<Workflow, "id" | "projectId" | "createdAt" | "updatedAt">
    >,
  ): Promise<Workflow | null> {
    const [row] = await this.db
      .update(this.table)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(this.table.id, id))
      .returning();

    return row ? this.mapToEntity(row) : null;
  }

  async getNodes(workflowId: number): Promise<WorkflowNode[]> {
    const rows = await this.db
      .select()
      .from(schema.workflowNodes)
      .where(eq(schema.workflowNodes.workflowId, workflowId));

    return rows.map((row) => ({
      ...row,
      data: row.data as Record<string, any>,
    }));
  }

  async getEdges(workflowId: number): Promise<WorkflowEdge[]> {
    const rows = await this.db
      .select()
      .from(schema.workflowEdges)
      .where(eq(schema.workflowEdges.workflowId, workflowId));

    return rows.map((row) => ({
      ...row,
      sourceHandle: row.sourceHandle || null,
    }));
  }

  async saveGraph(
    workflowId: number,
    nodes: Omit<WorkflowNode, "workflowId">[],
    edges: Omit<WorkflowEdge, "workflowId">[],
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Delete existing nodes and edges
      await tx
        .delete(schema.workflowEdges)
        .where(eq(schema.workflowEdges.workflowId, workflowId));
      await tx
        .delete(schema.workflowNodes)
        .where(eq(schema.workflowNodes.workflowId, workflowId));

      await insertGraph(tx, workflowId, nodes, edges);

      // Update workflow updatedAt
      await tx
        .update(schema.workflows)
        .set({ updatedAt: new Date() })
        .where(eq(schema.workflows.id, workflowId));
    });
  }

  async publishVersion(
    workflowId: number,
    graph: WorkflowGraphSnapshot,
    settings: WorkflowSettings = {},
  ): Promise<WorkflowVersion> {
    return this.db.transaction(async (tx) => {
      // Lock the workflow row: two publishes of one workflow take turns, so
      // the next number is never taken twice.
      await tx
        .select({ id: schema.workflows.id })
        .from(schema.workflows)
        .where(eq(schema.workflows.id, workflowId))
        .for("update");
      const [{ last }] = await tx
        .select({ last: max(schema.workflowVersions.version) })
        .from(schema.workflowVersions)
        .where(and(eq(schema.workflowVersions.workflowId, workflowId), eq(schema.workflowVersions.isTest, false)));
      const [row] = await tx
        .insert(schema.workflowVersions)
        .values({
          workflowId,
          version: (last ?? 0) + 1,
          graph: { nodes: graph.nodes, edges: graph.edges },
          settings,
        })
        .returning();
      await tx
        .update(schema.workflows)
        .set({ activeVersionId: row.id, triggerEvent: graphTriggerEvent(graph), updatedAt: new Date() })
        .where(eq(schema.workflows.id, workflowId));
      return mapVersion(row);
    });
  }

  async createTestVersion(
    workflowId: number,
    graph: WorkflowGraphSnapshot,
    settings: WorkflowSettings = {},
  ): Promise<WorkflowVersion> {
    return this.db.transaction(async (tx) => {
      // The same lock as a publish: two test runs take turns for the next number.
      await tx
        .select({ id: schema.workflows.id })
        .from(schema.workflows)
        .where(eq(schema.workflows.id, workflowId))
        .for("update");
      const [{ first }] = await tx
        .select({ first: min(schema.workflowVersions.version) })
        .from(schema.workflowVersions)
        .where(and(eq(schema.workflowVersions.workflowId, workflowId), eq(schema.workflowVersions.isTest, true)));
      const [row] = await tx
        .insert(schema.workflowVersions)
        .values({
          workflowId,
          version: Math.min(first ?? 0, 0) - 1,
          graph: { nodes: graph.nodes, edges: graph.edges },
          settings,
          isTest: true,
        })
        .returning();
      return mapVersion(row);
    });
  }

  async getVersion(id: number): Promise<WorkflowVersion | null> {
    const [row] = await this.db
      .select()
      .from(schema.workflowVersions)
      .where(eq(schema.workflowVersions.id, id));
    return row ? mapVersion(row) : null;
  }

  async findIdleByTrigger(
    projectId: number,
    eventName: string,
  ): Promise<Array<Pick<Workflow, "id" | "name" | "status">>> {
    const nodes = schema.workflowNodes;
    const rows = await this.db
      .selectDistinct({ id: this.table.id, name: this.table.name, status: this.table.status })
      .from(this.table)
      .innerJoin(nodes, eq(nodes.workflowId, this.table.id))
      .where(
        and(
          eq(this.table.projectId, projectId),
          sql`${this.table.status} IN ('DRAFT', 'PAUSED')`,
          eq(nodes.type, "trigger"),
          sql`${nodes.data} ->> 'event' = ${eventName}`,
        ),
      )
      .orderBy(this.table.id)
      .limit(5);
    return rows.map((r) => ({ ...r, status: r.status as Workflow["status"] }));
  }

  async findStepsByProject(projectId: number): Promise<WorkflowSteps[]> {
    const versions = schema.workflowVersions;
    const rows = await this.db
      .select({
        id: this.table.id,
        name: this.table.name,
        status: this.table.status,
        settings: this.table.settings,
        // The nodes alone: a version's edges are not needed here.
        liveNodes: sql<WorkflowGraphSnapshot["nodes"] | null>`${versions.graph} -> 'nodes'`,
        liveSettings: versions.settings,
      })
      .from(this.table)
      .leftJoin(
        versions,
        and(eq(versions.id, this.table.activeVersionId), inArray(this.table.status, ["ACTIVE", "PAUSED"])),
      )
      .where(and(eq(this.table.projectId, projectId), ne(this.table.status, "ARCHIVED")))
      .orderBy(this.table.id);
    if (rows.length === 0) return [];

    const drafts = new Map<number, WorkflowGraphSnapshot["nodes"]>(rows.map((r) => [r.id, []]));
    const nodes = await this.db
      .select()
      .from(schema.workflowNodes)
      .where(inArray(schema.workflowNodes.workflowId, [...drafts.keys()]));
    for (const { workflowId, ...node } of nodes) {
      drafts.get(workflowId)!.push({ ...node, data: node.data as Record<string, any> });
    }

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status as Workflow["status"],
      draft: { nodes: drafts.get(r.id)!, settings: (r.settings as WorkflowSettings | null) ?? {} },
      live: r.liveNodes ? { nodes: r.liveNodes, settings: (r.liveSettings as WorkflowSettings | null) ?? {} } : null,
    }));
  }

  async findLiveStopped({ afterId, limit }: { afterId: number; limit: number }) {
    const rows = await this.db
      .select({
        id: this.table.id,
        projectId: this.table.projectId,
        activeVersionId: this.table.activeVersionId,
        checkedAt: this.table.stoppedCheckedAt,
      })
      .from(this.table)
      .where(
        and(
          eq(this.table.triggerEvent, "event_stopped"),
          eq(this.table.status, "ACTIVE"),
          isNotNull(this.table.activeVersionId),
          gt(this.table.id, afterId),
        ),
      )
      .orderBy(asc(this.table.id))
      .limit(limit);
    return rows.map((row) => ({ ...row, activeVersionId: row.activeVersionId! }));
  }

  async markStoppedChecked(id: number, at: Date): Promise<void> {
    await this.db.update(this.table).set({ stoppedCheckedAt: at }).where(eq(this.table.id, id));
  }

  async findActiveByTrigger(projectId: number, eventName: string): Promise<Workflow[]> {
    const rows = await this.db
      .select()
      .from(this.table)
      .where(
        and(
          eq(this.table.projectId, projectId),
          eq(this.table.triggerEvent, eventName),
          eq(this.table.status, "ACTIVE"),
        ),
      )
      .orderBy(this.table.id);
    return rows.map((row) => this.mapToEntity(row));
  }
}
