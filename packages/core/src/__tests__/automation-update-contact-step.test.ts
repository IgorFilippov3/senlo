// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import type { Contact, WorkflowEdge, WorkflowNode, WorkflowVersion } from "../domain";
import type { Logger } from "../logger";
import { AutomationService } from "../services/automationService";
import { fakeExecutions } from "./fakes/executions";

type Node = Omit<WorkflowNode, "workflowId">;
const edge = (from: string, to: string): Omit<WorkflowEdge, "workflowId"> => ({
  id: `${from}-${to}`,
  sourceNodeId: from,
  targetNodeId: to,
  sourceHandle: null,
});

/** trigger → update contact → exit, in workflow 10 of project 1, contact 3. */
function setup(updates: Record<string, unknown>, stored: Partial<Contact> = {}) {
  const nodes: Node[] = [
    { id: "t", type: "trigger", data: { event: "signed_up" } },
    { id: "u", type: "update_contact", data: { updates } },
    { id: "end", type: "exit", data: {} },
  ];
  const version: WorkflowVersion = {
    id: 1,
    workflowId: 10,
    version: 1,
    graph: { nodes, edges: [edge("t", "u"), edge("u", "end")] },
    settings: {},
    createdAt: new Date(),
  };
  const { repo: executions, steps } = fakeExecutions();
  const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const update = vi.fn(async () => null);
  const contactChanged = vi.fn(async () => {});
  const service = new AutomationService(
    {
      findById: async () => ({ id: 10, projectId: 1, status: "ACTIVE", activeVersionId: 1 }),
      getVersion: async () => version,
    } as never,
    executions,
    {
      findById: async () => ({ id: 3, projectId: 1, email: "ann@x.io", name: "Ann", locale: null, meta: { plan: "free" }, ...stored }),
      update,
    } as never,
    { record: vi.fn(), existsSince: vi.fn(), listSince: vi.fn() } as never,
    { add: vi.fn(async () => ({})) } as never,
    { sendTriggeredEmail: vi.fn() } as never,
    logger,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    contactChanged,
  );
  const run = async () => {
    await service.triggerWorkflow({ workflowId: 10, contactId: 3, projectId: 1, event: { name: "signed_up", payload: {} } });
    await service.processStep(1, "u", "https://app.test");
  };
  return { run, update, contactChanged, steps, logger };
}

describe("Update contact step: phone", () => {
  it("writes the number in E.164 to the contact's phone, not to its attributes", async () => {
    const { run, update, steps } = setup({ phone: "+1 (415) 555-2671", plan: "pro" });
    await run();
    expect(update).toHaveBeenCalledWith(3, { meta: { plan: "pro" }, phone: "+14155552671" });
    expect(steps.get("1:u")).toMatchObject({ status: "COMPLETED" });
  });

  it("has the contact's segments checked", async () => {
    const { run, contactChanged } = setup({ plan: "pro" });
    await run();
    expect(contactChanged).toHaveBeenCalledWith(1, 3);
  });

  it("null clears the number", async () => {
    const { run, update } = setup({ phone: null }, { phone: "+14155552671" });
    await run();
    expect(update).toHaveBeenCalledWith(3, { meta: { plan: "free" }, phone: null });
  });

  it("leaves the number alone when the step does not name it", async () => {
    const { run, update } = setup({ plan: "pro" }, { phone: "+14155552671" });
    await run();
    expect(update).toHaveBeenCalledWith(3, { meta: { plan: "pro" } });
  });

  it("skips a phone that is not a number, writes the rest and goes on", async () => {
    const { run, update, steps, logger } = setup({ phone: "555-2671", plan: "pro" });
    await run();
    expect(update).toHaveBeenCalledWith(3, { meta: { plan: "pro" } });
    expect(steps.get("1:u")).toMatchObject({ status: "COMPLETED" });
    expect(logger.warn).toHaveBeenCalledWith("Update contact step: phone skipped, not E.164", { executionId: 1, contactId: 3 });
  });
});
