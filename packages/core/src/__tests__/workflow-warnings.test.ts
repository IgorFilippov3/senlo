import { describe, expect, it } from "vitest";
import { automationEventNames, automationWarnings, type AutomationEmail } from "../workflow-warnings";
import type { WorkflowGraphSnapshot } from "../domain";
import { offerByReasonDesign, whatWentWrongDesign, winBackGraph, winBackSettings } from "./fixtures/win-back";

const emails = new Map<string, AutomationEmail>([
  ["n-email1", { triggerId: 6, triggerName: "Win-back 1: What went wrong?", templates: [{ id: 198, design: whatWentWrongDesign }] }],
  ["n-email2", { triggerId: 7, triggerName: "Win-back 2: Offer by reason", templates: [{ id: 199, design: offerByReasonDesign }] }],
]);

const graph = (nodes: WorkflowGraphSnapshot["nodes"]): WorkflowGraphSnapshot => ({ nodes, edges: [] });

describe("automationEventNames", () => {
  it("lists the custom events of the trigger, waits, history rules and goal", () => {
    expect(automationEventNames(winBackGraph, winBackSettings)).toEqual(["subscription_cancel", "subscription_resumed"]);
  });

  it("leaves Senlo's own events out", () => {
    expect(automationEventNames(graph([{ id: "t", type: "trigger", data: { event: "contact_added" } }]), {})).toEqual([]);
  });
});

describe("automationWarnings on the win-back automation", () => {
  it("in a workspace that never got either event: both names, and the fields that cannot be checked", () => {
    const warnings = automationWarnings({ graph: winBackGraph, settings: winBackSettings, seenEvents: new Map(), emails });
    const cancel = warnings.find((w) => w.startsWith('The event "subscription_cancel"'));
    expect(cancel).toContain("(the trigger) has never come to this workspace");
    expect(cancel).toContain("The fields read from it (reason) cannot be checked until it comes.");
    const resumed = warnings.find((w) => w.startsWith('The event "subscription_resumed"'));
    expect(resumed).toContain('(step "n-check", step "n-wait" and the goal)');
    expect(resumed).not.toContain("fields read");
  });

  it("with the trigger event in the log but no reason in it: the field, with every place that reads it", () => {
    const warnings = automationWarnings({
      graph: winBackGraph,
      settings: winBackSettings,
      seenEvents: new Map([["subscription_cancel", ["plan", "period_ends_at"]]]),
      emails,
    });
    const field = warnings.filter((w) => w.startsWith('"reason" is read from the event "subscription_cancel"'));
    expect(field).toHaveLength(1);
    expect(field[0]).toContain(`the trigger's filters and the email of step "n-email2" (template 199)`);
    expect(field[0]).toContain("they carry: period_ends_at, plan");
    expect(warnings.some((w) => w.startsWith('The event "subscription_cancel"'))).toBe(false);
  });

  it("names the wait and the history check on the goal's event", () => {
    const warnings = automationWarnings({ graph: winBackGraph, settings: winBackSettings, seenEvents: new Map(), emails });
    expect(warnings).toContainEqual(expect.stringContaining('Step "n-wait" waits for "subscription_resumed", the goal\'s event.'));
    expect(warnings).toContainEqual(expect.stringContaining('Step "n-check" checks whether the contact did "subscription_resumed", the goal\'s event.'));
  });

  it("passes on the template's warnings once per template, with the step and trigger", () => {
    const warnings = automationWarnings({ graph: winBackGraph, settings: winBackSettings, seenEvents: new Map(), emails });
    const email = warnings.filter((w) => w.startsWith('The email of step "n-email2" (trigger "Win-back 2: Offer by reason", template 199)'));
    expect(email).toHaveLength(2);
    expect(email.join("\n")).toContain("show only when {{event.reason}}");
    expect(email.join("\n")).toContain("links to https://senlo.io");
    expect(warnings.some((w) => w.includes("template 198)"))).toBe(false);
  });

  it("names steps by the caller's ids", () => {
    const ids: Record<string, string> = { "n-wait": "wait1", "n-check": "check1", "n-email2": "offer" };
    const warnings = automationWarnings({
      graph: winBackGraph,
      settings: winBackSettings,
      seenEvents: new Map(),
      emails,
      label: (id) => ids[id] ?? id,
    });
    expect(warnings.join("\n")).toContain('Step "wait1"');
    expect(warnings.join("\n")).toContain('The email of step "offer"');
    expect(warnings.join("\n")).not.toContain("n-wait");
  });

  it("is quiet once the events, fields and email are right", () => {
    const fixed = {
      ...winBackGraph,
      nodes: winBackGraph.nodes.filter((n) => n.id !== "n-check" && n.id !== "n-wait"),
    };
    const warnings = automationWarnings({
      graph: fixed,
      settings: winBackSettings,
      seenEvents: new Map([
        ["subscription_cancel", ["reason", "plan"]],
        ["subscription_resumed", []],
      ]),
      emails: new Map([["n-email1", emails.get("n-email1")!]]),
    });
    expect(warnings).toEqual([]);
  });
});

describe("automationWarnings: where fields are read", () => {
  const seen = new Map<string, string[]>([
    ["order_paid", ["order_id", "total"]],
    ["shipped", ["tracking_url"]],
  ]);

  it("reads a delay until a date in the event, merge tags in HTTP and contact updates, and rules on step outputs", () => {
    const warnings = automationWarnings({
      graph: graph([
        { id: "t", type: "trigger", data: { event: "order_paid" } },
        { id: "d", type: "delay", data: { mode: "until", until: { source: "event", path: "delivery_at" } } },
        { id: "h", type: "http_request", data: { url: "https://x.io/{{event.order_id}}", body: '{"c":"{{event.coupon.code}}"}' } },
        { id: "u", type: "update_contact", data: { updates: { last_order: "{{event.items[0]}}" } } },
        { id: "w", type: "wait_event", data: { event: "shipped", filters: { op: "and", rules: [{ source: "event", path: "carrier", operator: "exists" }] } } },
        {
          id: "c",
          type: "condition",
          data: { mode: "rules", conditions: { op: "or", rules: [{ op: "and", rules: [{ source: "step", nodeId: "w", path: "tracking_url", operator: "exists" }, { source: "step", nodeId: "w", path: "eta", operator: "exists" }] }] } },
        },
      ]),
      settings: {},
      seenEvents: seen,
      emails: new Map(),
    });
    const fields = warnings.map((w) => w.match(/^"(\w+)" is read from the event "(\w+)"/)?.slice(1).join("@")).filter(Boolean);
    expect(fields.sort()).toEqual(["carrier@shipped", "coupon@order_paid", "delivery_at@order_paid", "eta@shipped", "items@order_paid"]);
  });

  it("reads the goal's filters against the goal's event", () => {
    const warnings = automationWarnings({
      graph: graph([{ id: "t", type: "trigger", data: { event: "order_paid" } }]),
      settings: { goal: { event: "shipped", filters: { op: "and", rules: [{ source: "event", path: "carrier", operator: "exists" }] } } },
      seenEvents: seen,
      emails: new Map(),
    });
    expect(warnings).toEqual([expect.stringContaining(`"carrier" is read from the event "shipped" (the goal's filters)`)]);
  });

  it("tells a described event that has not come yet from an unknown one, and checks fields against its description", () => {
    const warningsWith = (described: { fields: string[]; lastSeenAt: Date | null }) =>
      automationWarnings({
        graph: graph([
          {
            id: "t",
            type: "trigger",
            data: {
              event: "trial_extended",
              filters: {
                op: "and",
                rules: [
                  { source: "event", path: "days", operator: "exists" },
                  { source: "event", path: "dayz", operator: "exists" },
                ],
              },
            },
          },
        ]),
        settings: {},
        seenEvents: new Map(),
        describedEvents: new Map([["trial_extended", described]]),
        emails: new Map(),
      });

    const notYet = warningsWith({ fields: ["days"], lastSeenAt: null });
    expect(notYet).toEqual([
      expect.stringContaining('The event "trial_extended" (the trigger) is described in this workspace, but none has come yet'),
      expect.stringContaining(`"dayz" is read from the event "trial_extended" (the trigger's filters), but the event's description does not have it (it lists: days)`),
    ]);
    // It came before the log begins: only the field is wrong.
    expect(warningsWith({ fields: ["days"], lastSeenAt: new Date("2026-01-01") })).toEqual([expect.stringContaining('"dayz"')]);
    // Nothing is said about fields nobody described.
    expect(warningsWith({ fields: [], lastSeenAt: null })).toHaveLength(1);
  });

  it("does not check Senlo's own events, or a condition that asks an API", () => {
    const warnings = automationWarnings({
      graph: graph([
        { id: "t", type: "trigger", data: { event: "contact_added", filters: { op: "and", rules: [{ source: "event", path: "source", operator: "exists" }] } } },
        { id: "c", type: "condition", data: { mode: "api", url: "https://x.io" } },
      ]),
      settings: {},
      seenEvents: new Map(),
      emails: new Map(),
    });
    expect(warnings).toEqual([]);
  });

  it("says when an event's recent payloads carry no fields at all", () => {
    const warnings = automationWarnings({
      graph: graph([{ id: "t", type: "trigger", data: { event: "ping", filters: { op: "and", rules: [{ source: "event", path: "x", operator: "exists" }] } } }]),
      settings: {},
      seenEvents: new Map([["ping", []]]),
      emails: new Map(),
    });
    expect(warnings).toEqual([expect.stringContaining("(they carry no fields)")]);
  });
});

describe("automationWarnings: SMS steps", () => {
  const graph = (text: string) => ({
    nodes: [
      { id: "t", type: "trigger", data: { eventType: "contact_added" } },
      { id: "s", type: "send_sms", data: { text } },
    ],
    edges: [{ id: "e", sourceNodeId: "t", targetNodeId: "s", sourceHandle: null }],
  });
  const of = (text: string, sms?: { hasProvider: boolean; contactsHavePhones: boolean }) =>
    automationWarnings({ graph: graph(text), settings: {}, seenEvents: new Map(), emails: new Map(), sms }).filter((w) =>
      w.includes("SMS"),
    );

  it("is quiet for a short GSM-7 text in a workspace that can send it", () => {
    expect(of("Your code is 1234", { hasProvider: true, contactsHavePhones: true })).toEqual([]);
  });

  it("says when the workspace has no SMS provider, and that the API cannot add one", () => {
    const [w, ...rest] = of("Hi", { hasProvider: false, contactsHavePhones: true });
    expect(rest).toEqual([]);
    expect(w).toContain("the workspace has no SMS provider");
    expect(w).toContain("it cannot be added through the API");
  });

  it("says when no contact has a phone, and where the phone comes from", () => {
    const [w, ...rest] = of("Hi", { hasProvider: true, contactsHavePhones: false });
    expect(rest).toEqual([]);
    expect(w).toContain("no contact in this workspace has a phone number");
    expect(w).toContain('the "phone" field of the events');
  });

  it("does not guess about the workspace when the caller did not look", () => {
    expect(of("Hi")).toEqual([]);
  });

  it("counts a long GSM-7 text in messages", () => {
    const [w] = of("a".repeat(161), { hasProvider: true, contactsHavePhones: true });
    expect(w).toContain('The SMS of step "s" is 161 characters as written');
    expect(w).toContain("billed as 2 messages");
  });

  it("names the characters that make a text Unicode, and the smaller message", () => {
    const [short] = of("Привет", { hasProvider: true, contactsHavePhones: true });
    expect(short).toContain("is sent as Unicode because of");
    expect(short).toContain("holds 70 characters, not 160");
    expect(short).not.toContain("messages before its merge tags");

    const [long] = of("я".repeat(71));
    expect(long).toContain("holds 67 characters, not 153");
    expect(long).toContain("this text is 2 messages before its merge tags are filled");
  });

  it("says nothing about a step with no text: validation does", () => {
    expect(of("", { hasProvider: true, contactsHavePhones: true })).toEqual([]);
  });
});

describe("automationWarnings: an email whose template is HTML (no design, IHO-7)", () => {
  it("reads the event fields from the template's code", () => {
    const htmlEmails = new Map<string, AutomationEmail>([
      ["n-email1", { triggerId: 6, triggerName: "Win-back 1", templates: [{ id: 198, design: null, html: "<p>Because: {{event.reason}}</p>" }] }],
    ]);
    const warnings = automationWarnings({
      graph: winBackGraph,
      settings: winBackSettings,
      seenEvents: new Map([["subscription_cancel", ["plan"]]]),
      emails: htmlEmails,
    });
    const field = warnings.find((w) => w.startsWith('"reason" is read from the event "subscription_cancel"'));
    expect(field).toContain('the email of step "n-email1" (template 198)');
  });
});
