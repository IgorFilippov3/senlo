import { describe, expect, it } from "vitest";
import { automationEvents, connectPrompt, eventExampleBody, eventSnippet } from "../workflow-connect";
import { automationEventFields, type AutomationEmail } from "../workflow-warnings";
import type { WorkflowGraphSnapshot } from "../domain";
import { offerByReasonDesign, winBackGraph, winBackSettings } from "./fixtures/win-back";

const ENDPOINT = "https://senlo.example/api/events";
const graph = (nodes: WorkflowGraphSnapshot["nodes"]): WorkflowGraphSnapshot => ({ nodes, edges: [] });

describe("automationEvents", () => {
  it("lists the starting event first, then waits and the goal, one entry per name", () => {
    const events = automationEvents(winBackGraph, winBackSettings);
    expect(events[0]).toMatchObject({ name: "subscription_cancel", system: false, roles: ["trigger"] });
    const resumed = events.find((e) => e.name === "subscription_resumed")!;
    expect(resumed.roles).toEqual(["wait", "goal"]);
    expect(events).toHaveLength(2);
  });

  it("keeps Senlo's own events, marked, and leaves out a trigger with no event yet", () => {
    expect(automationEvents(graph([{ id: "t", type: "trigger", data: { event: "contact_added" } }]), {})).toEqual([
      { name: "contact_added", system: true, roles: ["trigger"] },
    ]);
    expect(automationEvents(graph([{ id: "t", type: "trigger", data: { event: "" } }]), {})).toEqual([]);
  });
});

describe("an external app's trigger", () => {
  it("is marked with the app, the automation's other events are not", () => {
    const nodes = [
      { id: "t", type: "trigger", data: { event: "payment_failed", provider: "stripe" } },
      { id: "w", type: "wait_event", data: { event: "card_updated" } },
    ];
    expect(automationEvents(graph(nodes), { goal: { event: "payment_succeeded" } })).toEqual([
      { name: "payment_failed", system: false, roles: ["trigger"], provider: "stripe" },
      { name: "card_updated", system: false, roles: ["wait"] },
      { name: "payment_succeeded", system: false, roles: ["goal"] },
    ]);
  });
});

describe("automationEventFields", () => {
  it("names the fields the trigger's filters and the emails read", () => {
    const emails = new Map<string, AutomationEmail>([
      ["n-email2", { triggerId: 7, triggerName: "Offer", templates: [{ id: 199, design: offerByReasonDesign }] }],
    ]);
    expect(automationEventFields(winBackGraph, winBackSettings, emails).get("subscription_cancel")).toEqual(["reason"]);
  });
});

describe("eventSnippet", () => {
  const event = { name: "trial_started", fields: ["plan", "trial_ends_at"] };

  it("writes a curl whose body is the example event", () => {
    const curl = eventSnippet("curl", ENDPOINT, event);
    expect(curl).toContain(`curl -X POST ${ENDPOINT}`);
    expect(curl).toContain("Bearer $SENLO_API_KEY");
    const body = curl.slice(curl.indexOf("-d '") + 4, -1);
    expect(JSON.parse(body)).toEqual(eventExampleBody(event));
    expect(JSON.parse(body)).toMatchObject({ event: "trial_started", payload: { plan: "<plan>" } });
  });

  it("leaves the payload out when there are no fields, and gives tag_added its tags", () => {
    expect(eventExampleBody({ name: "project_created", fields: [] })).not.toHaveProperty("payload");
    expect(eventExampleBody({ name: "tag_added", fields: [] })).toMatchObject({ payload: { tags: ["vip"] } });
  });

  it("gives a described field a value of its type, whatever its name suggests", () => {
    const body = eventExampleBody({
      name: "paid",
      fields: ["amount", "trial", "ends", "items", "extra", "total"],
      types: { amount: "string", trial: "boolean", ends: "date", items: "array", extra: "object" },
    });
    expect(body.payload).toEqual({
      amount: "<amount>",
      trial: true,
      ends: "2027-01-15T09:00:00Z",
      items: ["<items>"],
      extra: {},
      total: 10,
    });
  });

  it("keeps a quote in a field name inside the shell string", () => {
    expect(eventSnippet("curl", ENDPOINT, { name: "x", fields: ["user's plan"] })).toContain(`user'\\''s plan`);
  });

  it("reads the key from the environment in Node", () => {
    const node = eventSnippet("node", ENDPOINT, event);
    expect(node).toContain("process.env.SENLO_API_KEY");
    expect(node).toContain('"event": "trial_started"');
  });
});

describe("connectPrompt", () => {
  it("names every event with what it is for, its payload and the endpoint", () => {
    const prompt = connectPrompt("Win-back", ENDPOINT, [
      { name: "subscription_cancel", roles: ["trigger"], fields: ["reason"] },
      { name: "subscription_resumed", roles: ["wait", "goal"], fields: [] },
    ]);
    expect(prompt).toContain('automation "Win-back"');
    expect(prompt).toContain(`POST ${ENDPOINT}`);
    expect(prompt).toContain("- subscription_cancel: starts the automation. Payload: reason.");
    expect(prompt).toContain("- subscription_resumed: the automation waits for it; the goal");
    expect(prompt).toContain("never from the browser");
  });
});
