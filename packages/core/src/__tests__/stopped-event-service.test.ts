// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { QuotaExceededError } from "../errors";
import type { Logger } from "../logger";
import { StoppedEventService } from "../services/stoppedEventService";

const NOW = new Date("2026-12-24T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const LAST_LOGIN = ago(14 * DAY + HOUR / 2);

function setup({
  checkedAt = ago(HOUR) as Date | null,
  data = { event: "event_stopped", stoppedEvent: "logged_in", days: 14 } as Record<string, unknown>,
  lastStartedAt = null as Date | null,
  people = [{ contactId: 5, lastAt: LAST_LOGIN }],
} = {}) {
  const workflows = {
    findLiveStopped: vi.fn(async ({ afterId }: { afterId: number }) => (afterId < 10 ? [{ id: 10, projectId: 1, activeVersionId: 3, checkedAt }] : [])),
    getVersion: async () => ({ graph: { nodes: [{ id: "t", type: "trigger", data }], edges: [] } }) as never,
    markStoppedChecked: vi.fn(async (_id: number, _at: Date) => {}),
  };
  const segments = { lastDidBetween: vi.fn(async () => people) };
  const startOnTrigger = vi.fn(async (_options: Record<string, unknown>) => {});
  const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = new StoppedEventService({ workflows, segments, executions: { lastStartedAt: async () => lastStartedAt } }, { startOnTrigger }, logger);
  return { service, workflows, segments, startOnTrigger, logger };
}

describe("StoppedEventService", () => {
  it("starts for those whose days ran out since the last look", async () => {
    const { service, workflows, segments, startOnTrigger } = setup();
    await service.run(NOW);
    expect(segments.lastDidBetween).toHaveBeenCalledWith(1, expect.objectContaining({ event: "logged_in", from: ago(14 * DAY + HOUR), before: ago(14 * DAY) }));
    expect(startOnTrigger).toHaveBeenCalledWith({
      workflowId: 10,
      projectId: 1,
      contactId: 5,
      event: { name: "event_stopped", payload: { event: "logged_in", days: 14, last_at: LAST_LOGIN.toISOString() } },
    });
    expect(workflows.markStoppedChecked).toHaveBeenCalledWith(10, NOW);
  });

  it("starts nobody the first time: they were silent before it went live", async () => {
    const { service, workflows, startOnTrigger } = setup({ checkedAt: null });
    await service.run(NOW);
    expect(startOnTrigger).not.toHaveBeenCalled();
    expect(workflows.markStoppedChecked).toHaveBeenCalledWith(10, NOW);
  });

  it("takes each silence once, and the next one again", async () => {
    const again = setup({ lastStartedAt: ago(HOUR / 4) });
    await again.service.run(NOW);
    expect(again.startOnTrigger).not.toHaveBeenCalled();
    const next = setup({ lastStartedAt: ago(40 * DAY) });
    await next.service.run(NOW);
    expect(next.startOnTrigger).toHaveBeenCalledTimes(1);
  });

  it("goes through the same hour again after a failure, not after the plan's limit", async () => {
    const failed = setup();
    failed.startOnTrigger.mockRejectedValueOnce(new Error("db down"));
    await failed.service.run(NOW);
    expect(failed.workflows.markStoppedChecked).not.toHaveBeenCalled();
    expect(failed.logger.error).toHaveBeenCalled();

    const limited = setup({ people: [{ contactId: 5, lastAt: LAST_LOGIN }, { contactId: 6, lastAt: LAST_LOGIN }] });
    limited.startOnTrigger.mockRejectedValueOnce(new QuotaExceededError("limit"));
    await limited.service.run(NOW);
    expect(limited.startOnTrigger).toHaveBeenCalledTimes(1);
    expect(limited.workflows.markStoppedChecked).toHaveBeenCalledWith(10, NOW);
  });
});
