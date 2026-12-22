// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LIFECYCLE_PLAN, findLifecyclePlanItem, lifecyclePlanEvent, type LifecyclePlanItemState, type WorkflowStatus } from "@senlo/core";
import {
  LifecyclePlanList,
  emailTitle,
  isPlanDone,
  planEventLine,
  planRunsLine,
  planStatus,
  similarWarning,
  turnOnDescription,
} from "@senlo/features";

const RUNS = { started: 0, running: 0, completed: 0, goal: 0, failed: 0, cancelled: 0 };

const stateOf = (item: (typeof LIFECYCLE_PLAN)[number], status: WorkflowStatus | null = null, over: Partial<LifecyclePlanItemState> = {}): LifecyclePlanItemState => ({
  id: item.id,
  workflow: status && { id: 7, name: item.name, status },
  emails: [],
  runs: status && RUNS,
  event: { name: lifecyclePlanEvent(item), lastSeenAt: null },
  similar: [],
  ...over,
});
const dunning = findLifecyclePlanItem("dunning")!;
const newCustomer = findLifecyclePlanItem("new-customer")!;

describe("the lifecycle plan in words", () => {
  it("names the state of an automation without its event's name", () => {
    expect(planStatus(stateOf(dunning)).label).toBe("Not added");
    expect(planStatus(stateOf(dunning, "DRAFT")).label).toBe("Draft");
    expect(planStatus(stateOf(dunning, "ACTIVE")).label).toBe("On");
    expect(planStatus(stateOf(dunning, "PAUSED")).label).toBe("Paused");
    for (const item of LIFECYCLE_PLAN) expect(planEventLine(stateOf(item)), item.id).not.toContain("_");
  });

  it("says whether what starts it has happened", () => {
    expect(planEventLine(stateOf(dunning))).toBe("Waits for the first failed payment");
    const event = { name: "payment_failed", lastSeenAt: new Date("2026-12-20T12:00:00Z") };
    expect(planEventLine({ event }, new Date("2026-12-22T13:00:00Z"))).toBe("Last failed payment: 2 days ago");
  });

  it("counts runs, and the goal where there is one", () => {
    expect(planRunsLine(dunning, { runs: null })).toBeNull();
    expect(planRunsLine(dunning, { runs: RUNS })).toBeNull();
    expect(planRunsLine(dunning, { runs: { ...RUNS, started: 1200, goal: 300 } })).toBe("Started 1,200 times, 300 reached the goal (25%)");
    expect(planRunsLine(newCustomer, { runs: { ...RUNS, started: 1 } })).toBe("Started 1 time");
  });

  it("warns of the user's own automations for the same moment, not of archived ones", () => {
    expect(similarWarning([])).toBeNull();
    expect(similarWarning([{ id: 1, name: "Old", status: "ARCHIVED" }])).toBeNull();
    expect(similarWarning([{ id: 1, name: "My dunning", status: "ACTIVE" }])).toContain('"My dunning"');
  });

  it("says what turning on does", () => {
    const email = { name: "x", triggerId: 1, templateId: 1 };
    expect(turnOnDescription(stateOf(dunning, "DRAFT", { emails: [email, email, email] }))).toContain("every failed payment starts it, and it sends its 3 emails");
    expect(turnOnDescription(stateOf(newCustomer, "DRAFT", { emails: [email] }))).toContain("sends its email");
  });

  it("is done when nothing is left to add or to turn on for the first time", () => {
    const all = (status: WorkflowStatus | null) => LIFECYCLE_PLAN.map((i) => stateOf(i, status));
    expect(isPlanDone({ items: all(null) })).toBe(false);
    expect(isPlanDone({ items: [...all("ACTIVE").slice(1), stateOf(LIFECYCLE_PLAN[0]!, "DRAFT")] })).toBe(false);
    expect(isPlanDone({ items: [...all("ACTIVE").slice(1), stateOf(LIFECYCLE_PLAN[0]!, "PAUSED")] })).toBe(true);
  });

  it("drops the automation's name from its emails", () => {
    expect(emailTitle({ item: dunning, name: "Failed payment: Your payment failed" })).toBe("Your payment failed");
    expect(emailTitle({ item: dunning, name: "My own email" })).toBe("My own email");
  });
});

describe("LifecyclePlanList", () => {
  const render = (items: LifecyclePlanItemState[]) =>
    renderToStaticMarkup(
      createElement(LifecyclePlanList, { items, onTurnOn: () => {}, onPause: () => {}, onOpenEmail: () => {}, renderLink: (_id, children) => children }),
    );

  it("shows every automation, and what is not possible yet", () => {
    const html = render(LIFECYCLE_PLAN.map((i) => stateOf(i)));
    for (const item of LIFECYCLE_PLAN) expect(html).toContain(item.name);
    expect(html).toContain("Inactive customers");
    expect(html).not.toContain("Turn on");
  });

  it("offers to turn on a draft and to pause a live one", () => {
    expect(render([stateOf(dunning, "DRAFT")])).toContain("Turn on");
    expect(render([stateOf(dunning, "PAUSED")])).toContain("Turn on");
    const live = render([stateOf(dunning, "ACTIVE")]);
    expect(live).toContain("Pause");
    expect(live).not.toContain("Turn on");
  });
});
