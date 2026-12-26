// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LIFECYCLE_PLAN, findLifecyclePlanItem, type LifecyclePlanItemId, type RegistryEvent } from "@senlo/core";
import { StarterAutomationsList, activityEventGuess, planEmailsLabel, similarWarning, starterPlace } from "@senlo/features";

describe("the starter automations in words", () => {
  it("says that the emails go out one after another", () => {
    expect(planEmailsLabel(findLifecyclePlanItem("dunning")!)).toBe("3 emails over 7 days");
    expect(planEmailsLabel(findLifecyclePlanItem("new-customer")!)).toBe("1 email");
  });

  it("warns of the user's own automations for the same moment, not of archived ones", () => {
    expect(similarWarning([])).toBeNull();
    expect(similarWarning([{ id: 1, name: "Old", status: "ARCHIVED" }])).toBeNull();
    expect(similarWarning([{ id: 1, name: "My dunning", status: "ACTIVE" }])).toContain('"My dunning"');
  });
});

describe("starterPlace", () => {
  const items = (added: number) =>
    LIFECYCLE_PLAN.map((item, i) => ({ id: item.id, workflow: i < added ? { id: i + 1, name: item.name, status: "DRAFT" as const } : null, similar: [] }));

  it("is the list of automations, then the page for a new one, never both", () => {
    expect(starterPlace({ items: items(0), hidden: false })).toBe("list");
    expect(starterPlace({ items: items(0), hidden: true })).toBe("new");
    expect(starterPlace({ items: items(1), hidden: true })).toBe("new");
  });

  it("is nowhere once all are added", () => {
    for (const hidden of [true, false]) expect(starterPlace({ items: items(LIFECYCLE_PLAN.length), hidden })).toBeNull();
  });
});

describe("activityEventGuess", () => {
  const event = (name: string, over: Partial<RegistryEvent> = {}) => ({ name, kind: "described", source: "server", lastSeenAt: null, ...over }) as RegistryEvent;

  it("takes a sign of use for what it is, and nothing else", () => {
    expect(activityEventGuess([event("project_created"), event("user_logged_in")])).toBe("user_logged_in");
    expect(activityEventGuess([event("login"), event("session_started")])).toBe("login");
    expect(activityEventGuess([event("project_created")])).toBe("");
    expect(activityEventGuess([event("session_started", { source: "integration" })])).toBe("");
  });
});

describe("StarterAutomationsList", () => {
  const render = (chosen: LifecyclePlanItemId[], items = LIFECYCLE_PLAN) =>
    renderToStaticMarkup(
      createElement(StarterAutomationsList, {
        offered: items.map((item) => ({ item, similar: [] })),
        chosen: new Set(chosen),
        onToggle: () => {},
        onToggleAll: () => {},
        onOpenEmail: () => {},
      }),
    );
  const checked = (html: string) => (html.match(/checked=""/g) ?? []).length;

  it("has a checkbox for each automation and one for all", () => {
    const html = render(LIFECYCLE_PLAN.map((i) => i.id));
    for (const item of LIFECYCLE_PLAN) expect(html).toContain(item.name);
    expect(html).toContain("Select all");
    expect(checked(html)).toBe(LIFECYCLE_PLAN.length + 1);
    expect(checked(render(["dunning"]))).toBe(1);
    expect(checked(render([]))).toBe(0);
  });

  it("offers no Select all for a single one", () => {
    const html = render(["dunning"], [findLifecyclePlanItem("dunning")!]);
    expect(html).not.toContain("Select all");
  });
});
