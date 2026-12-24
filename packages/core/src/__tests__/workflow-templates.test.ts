import { describe, expect, it } from "vitest";
import { WORKFLOW_TEMPLATES, WORKFLOW_TEMPLATE_CATEGORIES, findWorkflowTemplate } from "../workflow-templates";
import { exportEmailRefs, instantiateWorkflowExport, parseWorkflowExport } from "../workflow-export";
import { validateWorkflowGraph } from "../workflow-graph";
import { validateWorkflowSettings } from "../workflow-settings";
import { WORKFLOW_NODE_TYPES } from "../services/workflowService";
import { smsSize, validateSmsStep } from "../workflow-sms";

const graphOf = (nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>, edges: Array<{ source: string; target: string; sourceHandle: string | null }>) =>
  validateWorkflowGraph(nodes, edges);

describe("template gallery", () => {
  it("has the 16 reference flows with unique ids, in known categories, some popular", () => {
    expect(WORKFLOW_TEMPLATES).toHaveLength(16);
    expect(new Set(WORKFLOW_TEMPLATES.map((t) => t.id)).size).toBe(16);
    const categories = WORKFLOW_TEMPLATE_CATEGORIES.map((c) => c.id);
    for (const t of WORKFLOW_TEMPLATES) expect(categories).toContain(t.category);
    expect(WORKFLOW_TEMPLATES.filter((t) => t.popular).length).toBeGreaterThanOrEqual(3);
    expect(findWorkflowTemplate("trial-ending")?.name).toBe("Trial ending");
    expect(findWorkflowTemplate("digest")).toBeUndefined();
  });

  it("dunning does not start over when a late retry of the card is declined", () => {
    const { settings } = findWorkflowTemplate("dunning")!.workflow;
    expect(settings.entry).toEqual({ mode: "after_exit", cooldown: { duration: 28, unit: "days" } });
  });

  it("one of them shows the Slack step: a team alert next to the customer's email", () => {
    const t = findWorkflowTemplate("upgrade-team-alert")!;
    const slack = t.workflow.nodes.find((n) => n.type === "send_slack")!;
    expect(slack.data).toEqual({
      label: "Tell the team",
      text: ":tada: *{{contact.email}}* upgraded to {{event.plan}}",
      // A revoked webhook must not stop the customer's thank-you email.
      onError: "continue",
    });
    expect(t.events).toEqual([{ name: "plan_upgraded", role: "trigger", payload: { plan: "pro" } }]);
  });

  it("one of them shows the SMS step: a text after the email, in one GSM-7 message", () => {
    const t = findWorkflowTemplate("order-shipped-sms")!;
    const step = t.workflow.nodes.find((n) => n.type === "send_sms")!;
    expect(step.data).toEqual({
      label: "Text the tracking link",
      text: "Your order {{event.order_id}} has shipped. Track it: {{event.tracking_url}}",
      // A contact without a phone, or a refused number, must not fail the run.
      onError: "continue",
    });
    expect(validateSmsStep(step.data)).toEqual([]);
    expect(smsSize(String(step.data.text))).toMatchObject({ encoding: "GSM-7", segments: 1 });
    // Every field the text reads is in the event the template says the app sends.
    expect(Object.keys(t.events[0].payload ?? {}).sort()).toEqual(["order_id", "tracking_url"]);
    // The email comes first: the text is the extra.
    expect(t.workflow.nodes.map((n) => n.type)).toEqual(["trigger", "action", "send_sms"]);
  });

  for (const template of WORKFLOW_TEMPLATES) {
    it(`${template.id}: a valid export that only needs its emails chosen (and a Slack webhook entered) to go live`, () => {
      const parsed = parseWorkflowExport(template.workflow);
      expect(parsed.success).toBe(true);
      expect(validateWorkflowSettings(template.workflow.settings)).toEqual([]);
      for (const node of template.workflow.nodes) expect(WORKFLOW_NODE_TYPES as readonly string[]).toContain(node.type);

      // Its trigger is the event it lists as the trigger; its goal is listed too.
      const trigger = template.workflow.nodes.find((n) => n.type === "trigger")!;
      expect(template.events.find((e) => e.role === "trigger" || e.role === "stopped")?.name).toBe(trigger.data.stoppedEvent ?? trigger.data.event);
      const goal = template.workflow.settings.goal?.event;
      if (goal) expect(template.events.some((e) => e.name === goal && e.role === "goal")).toBe(true);

      // A Slack step comes with its text but never with a webhook URL: that is the user's own.
      const slackSteps = template.workflow.nodes.filter((n) => n.type === "send_slack");
      for (const step of slackSteps) {
        expect(step.data.webhookUrl).toBeUndefined();
        expect(step.data.webhookSealed).toBeUndefined();
        expect(String(step.data.text).trim()).not.toBe("");
      }
      const slackReasons = slackSteps.map(() => "A Slack message has no webhook URL; enter it.");

      // As created: only the email steps (and the Slack webhook) are missing.
      const empty = instantiateWorkflowExport(template.workflow, new Map(), (() => { let i = 0; return () => `n${++i}`; })());
      const before = graphOf(empty.nodes, empty.edges);
      expect(before.valid).toBe(false);
      expect([...(before.valid ? [] : before.reasons)].sort()).toEqual(
        ["Choose the email for every Send email step.", ...slackReasons].sort(),
      );

      // With every email chosen it can go live.
      const refs = exportEmailRefs(template.workflow);
      expect(refs.length).toBeGreaterThan(0);
      const chosen = instantiateWorkflowExport(template.workflow, new Map(refs.map((r) => [r, 1])), (() => { let i = 0; return () => `n${++i}`; })());
      // The user pastes their webhook URL in the editor; the service seals it.
      const ready = chosen.nodes.map((n) => (n.type === "send_slack" ? { ...n, data: { ...n.data, webhookSealed: "sealed" } } : n));
      if (slackSteps.length > 0) {
        expect(graphOf(chosen.nodes, chosen.edges)).toEqual({ valid: false, reasons: slackReasons });
      }
      expect(graphOf(ready, chosen.edges)).toEqual({ valid: true });
    });
  }
});
