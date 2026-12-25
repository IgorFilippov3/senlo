import { describe, expect, it } from "vitest";
import { BILLING_EVENT_INFO, triggerProviderProblem, type BillingEventType } from "../billing-events";
import { emailDesignDocumentSchema } from "../emailDesign";
import { LIFECYCLE_PLAN, LIFECYCLE_PLAN_ITEM_IDS, findLifecyclePlanItem, lifecyclePlanEmails, lifecyclePlanWorkflow, startsOnBilling, OWN_PAYMENTS } from "../lifecycle-plan";
import { htmlToPlainText } from "../renderer/htmlToText";
import { renderEmailDesign } from "../renderer/renderEmailDesign";
import { INTEGRATION_ADAPTERS } from "../services/integrations/adapters";
import { templateDesignWarnings } from "../template-warnings";
import { stoppedEventOf } from "../workflow-events";
import { evaluateConditions, lookupKey, triggerAccepts, type ConditionGroup, type ConditionSnapshot } from "../workflow-conditions";
import { exportEmailRefs, instantiateWorkflowExport, parseWorkflowExport } from "../workflow-export";
import { validateWorkflowGraph } from "../workflow-graph";
import { validateWorkflowSettings } from "../workflow-settings";
import { automationEventFields, automationEventNames, type AutomationEmail } from "../workflow-warnings";

const BRAND = { productName: "Acme", appUrl: "https://app.acme.com/home", billingUrl: "https://app.acme.com/billing" };

const snapshotOf = (item: (typeof LIFECYCLE_PLAN)[number]) => ({
  nodes: item.workflow.nodes,
  edges: item.workflow.edges.map((e) => ({ id: e.id, sourceNodeId: e.source, targetNodeId: e.target, sourceHandle: e.sourceHandle })),
});

const triggerOf = (item: (typeof LIFECYCLE_PLAN)[number]) =>
  item.workflow.nodes.find((n) => n.type === "trigger")!.data.event as BillingEventType;

/** The email as a contact from a billing service gets it: no first name, the event's payload as given. */
const received = (design: Parameters<typeof renderEmailDesign>[0], event: Record<string, unknown>) =>
  renderEmailDesign(design, {
    data: {
      custom: { contact: { email: "ann@example.com", name: null }, event },
      contact: { email: "ann@example.com" },
      unsubscribeUrl: "https://senlo.test/unsubscribe/t",
    },
  });

describe("lifecycle plan", () => {
  it("has the six automations, each once, in order", () => {
    expect(LIFECYCLE_PLAN.map((i) => i.id)).toEqual([...LIFECYCLE_PLAN_ITEM_IDS]);
    expect(findLifecyclePlanItem("dunning")?.name).toBe("Failed payment");
    expect(findLifecyclePlanItem("welcome")).toBeUndefined();
  });

  it("gives every email of the plan a name of its own", () => {
    const refs = LIFECYCLE_PLAN.flatMap((i) => exportEmailRefs(i.workflow));
    expect(new Set(refs).size).toBe(refs.length);
  });

  for (const item of LIFECYCLE_PLAN) {
    describe(item.id, () => {
      const emails = lifecyclePlanEmails(item.id, BRAND);

      it("can go live as it is: a valid export with an email for every step", () => {
        expect(parseWorkflowExport(item.workflow).success).toBe(true);
        expect(validateWorkflowSettings(item.workflow.settings)).toEqual([]);
        expect(emails.map((e) => e.ref)).toEqual(exportEmailRefs(item.workflow));
        let i = 0;
        const graph = instantiateWorkflowExport(item.workflow, new Map(emails.map((e) => [e.ref, 1])), () => `n${++i}`);
        expect(validateWorkflowGraph(graph.nodes, graph.edges)).toEqual({ valid: true });
      });

      it("uses only events every billing service sends, and the one of the app it asks for", () => {
        const names = automationEventNames(snapshotOf(item), item.workflow.settings);
        if (item.usesActivityEvent) expect(names).toContain("logged_in");
        for (const name of names) {
          if (item.usesActivityEvent && name === "logged_in") continue;
          for (const adapter of INTEGRATION_ADAPTERS) expect(adapter.events, `${adapter.provider}: ${name}`).toContain(name);
        }
      });

      it("reads only fields those events carry", () => {
        const ids = new Map(emails.map((e) => [e.ref, e]));
        const byNode = new Map<string, AutomationEmail>(
          item.workflow.nodes
            .filter((n) => n.type === "action")
            .map((n) => [n.id, { triggerId: 1, triggerName: "x", templates: [{ id: 1, design: ids.get(n.data.emailRef as string)!.design }] }]),
        );
        for (const [event, fields] of automationEventFields(snapshotOf(item), item.workflow.settings, byNode)) {
          const known = BILLING_EVENT_INFO[event as BillingEventType].fields.map((f) => f.name);
          for (const field of fields) expect(known, `${event}.${field}`).toContain(field);
        }
      });

      it("has emails the editor opens, without warnings", () => {
        for (const { ref, design } of emails) {
          expect(emailDesignDocumentSchema.safeParse(design).success, ref).toBe(true);
          expect(templateDesignWarnings(design), ref).toEqual([]);
        }
      });

      it("shows no raw merge tag when the service left every field null", () => {
        const { fields } = item.usesActivityEvent ? { fields: [] } : BILLING_EVENT_INFO[triggerOf(item)];
        const payload = Object.fromEntries(fields.map((f) => [f.name, null]));
        for (const { ref, subject, preheader, design } of emails) {
          expect(`${subject} ${preheader}`, ref).not.toContain("{{");
          expect(received(design, payload), ref).not.toContain("{{");
        }
      });

      it("links to unsubscribe exactly when it is lifecycle mail", () => {
        const lifecycle = item.workflow.settings.kind === "lifecycle";
        for (const { design } of emails) {
          expect(received(design, {}).includes("https://senlo.test/unsubscribe/t")).toBe(lifecycle);
        }
      });

      it("tells when each of its emails goes out", () => {
        expect(item.emails.map((e) => e.ref)).toEqual(exportEmailRefs(item.workflow));
        // The days as its steps wait them: the label and the automation must not drift apart.
        let day = 0;
        const days = item.workflow.nodes.flatMap((n) => {
          if (n.type === "delay" && n.data.unit === "days") day += Number(n.data.duration);
          return n.type === "action" ? [day] : [];
        });
        if (item.id !== "trial-ending" && item.id !== "inactive") expect(item.emails.map((e) => e.when)).toEqual(days.map((d) => (d === 0 ? "Right away" : `Day ${d}`)));
      });

      it("asks for the billing page exactly when an email links to it", () => {
        const links = lifecyclePlanEmails(item.id, { ...BRAND, billingUrl: "https://pay.example.org/card" });
        expect(links.some((e) => JSON.stringify(e.design).includes("https://pay.example.org/card"))).toBe(item.usesBillingPage);
      });

      it("names the source of its number", () => {
        if (item.proof) expect(item.proof.url).toMatch(/^https:\/\//);
        expect(item.why).not.toBe("");
      });
    });
  }
});

describe("inactive customers", () => {
  const item = findLifecyclePlanItem("inactive")!;
  const triggerData = (activityEvent?: string) => lifecyclePlanWorkflow(item, { activityEvent }).nodes.find((n) => n.type === "trigger")!.data;

  it("watch the event the user named", () => {
    expect(stoppedEventOf(triggerData("project_opened"))).toEqual({ event: "project_opened", days: 14 });
    // The plan itself stays as it is.
    expect(stoppedEventOf(triggerData())).toEqual({ event: "logged_in", days: 14 });
  });

  it("leave out those who cancelled, not those whose status is unknown", () => {
    const starts = (meta: Record<string, unknown>) => triggerAccepts(triggerData(), { name: "event_stopped", payload: {} }, { email: "a@b.co", meta });
    expect(starts({ billing_status: "active" })).toBe(true);
    expect(starts({})).toBe(true);
    expect(starts({ billing_status: "canceled" })).toBe(false);
  });

  it("change nothing in an item that watches no event of the app", () => {
    const dunning = findLifecyclePlanItem("dunning")!;
    expect(lifecyclePlanWorkflow(dunning, { activityEvent: "project_opened" })).toBe(dunning.workflow);
  });
});

describe("the service customers pay through", () => {
  const triggerData = (item: (typeof LIFECYCLE_PLAN)[number], provider: "stripe" | "paddle") =>
    lifecyclePlanWorkflow(item, { provider }).nodes.find((n) => n.type === "trigger")!.data;

  it("starts every item but the one that watches the app", () => {
    expect(LIFECYCLE_PLAN.filter((i) => !startsOnBilling(i)).map((i) => i.id)).toEqual(["inactive"]);
    for (const item of LIFECYCLE_PLAN) {
      for (const { provider } of INTEGRATION_ADAPTERS) {
        const data = triggerData(item, provider);
        expect(data.provider, item.id).toBe(startsOnBilling(item) ? provider : undefined);
        expect(triggerProviderProblem(data), item.id).toBeNull();
      }
    }
  });

  it("can be the user's own app: then the event starts them wherever it comes from", () => {
    const dunning = findLifecyclePlanItem("dunning")!;
    const data = lifecyclePlanWorkflow(dunning, { provider: OWN_PAYMENTS }).nodes.find((n) => n.type === "trigger")!.data;
    expect(data).not.toHaveProperty("provider");
    expect(triggerAccepts(data, { name: "payment_failed", payload: {} }, { email: "a@b.co" })).toBe(true);
  });

  it("is the only one that starts them", () => {
    const data = triggerData(findLifecyclePlanItem("dunning")!, "stripe");
    const starts = (provider: string) => triggerAccepts(data, { name: "payment_failed", payload: { provider } }, { email: "a@b.co" });
    expect(starts("stripe")).toBe(true);
    expect(starts("paddle")).toBe(false);
  });
});

describe("lifecycle plan emails", () => {
  const [first] = lifecyclePlanEmails("dunning", BRAND);

  it("link a failed payment to the service's page, or to the user's when there is none", () => {
    const known = received(first.design, { amount_formatted: "$29.00", update_url: "https://pay.example.com/in_1" });
    expect(known).toContain("https://pay.example.com/in_1");
    expect(known).not.toContain(BRAND.billingUrl);
    expect(htmlToPlainText(known)).toContain("$29.00");

    const unknown = received(first.design, { amount_formatted: null, update_url: null });
    expect(unknown).toContain(BRAND.billingUrl);
    expect(htmlToPlainText(unknown)).toContain("We couldn't charge your card");
  });

  it("fall back to the app without a billing page", () => {
    const [email] = lifecyclePlanEmails("dunning", { ...BRAND, billingUrl: " " });
    expect(received(email.design, {})).toContain(BRAND.appUrl);
  });

  it("take the product's name as text, not as markup or a merge tag", () => {
    const [email] = lifecyclePlanEmails("trial-onboarding", { ...BRAND, productName: " <b>Q&A</b> {{contact.email}} " });
    expect(email.subject).toBe("Welcome to <b>Q&A</b> contact.email");
    const html = received(email.design, {});
    expect(html).toContain("&lt;b&gt;Q&amp;A&lt;/b&gt; contact.email");
    expect(html).not.toContain("<b>Q");
  });
});

describe("lifecycle plan conditions", () => {
  const conditionsOf = (id: string, node: string) =>
    findLifecyclePlanItem(id)!.workflow.nodes.find((n) => n.id === node)!.data.conditions as ConditionGroup;
  const snapshot = (over: Partial<ConditionSnapshot>): ConditionSnapshot => ({ contact: { email: "ann@example.com" }, event: {}, steps: {}, ...over });

  it("stop trial emails for someone who cancelled, not for a contact whose status is unknown", () => {
    for (const [id, node] of [["trial-onboarding", "c1"], ["trial-ending", "c1"], ["trial-ending", "c2"]] as const) {
      const passes = (meta: Record<string, unknown>) => evaluateConditions(conditionsOf(id, node), snapshot({ contact: { email: "a@b.co", meta } }));
      expect(passes({ billing_status: "trialing" })).toBe(true);
      expect(passes({})).toBe(true);
      expect(passes({ billing_status: "canceled" })).toBe(false);
    }
  });

  it("ask only those who left on their own", () => {
    const group = conditionsOf("win-back", "c1");
    const failed = lookupKey({ source: "history", event: "payment_failed", did: false, withinDays: 30 });
    const asks = (reason: string | null, paymentFailed = false) =>
      evaluateConditions(group, snapshot({ event: { reason }, lookups: new Map([[failed, paymentFailed]]) }));
    expect(asks("too_expensive")).toBe(true);
    expect(asks(null)).toBe(true);
    expect(asks("payment_failed")).toBe(false);
    expect(asks("payment_disputed")).toBe(false);
    // Paddle gives no reason: the event log tells.
    expect(asks(null, true)).toBe(false);
  });
});
