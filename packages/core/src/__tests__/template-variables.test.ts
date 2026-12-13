import { describe, expect, it } from "vitest";
import { templateVariables, triggerVariableWarnings, type TemplateText } from "../template-variables";
import type { EmailDesignDocument } from "../emailDesign";

const design = (rows: unknown[]) => ({ version: 1, settings: {}, rows }) as unknown as EmailDesignDocument;
const row = (blocks: unknown[], extra: Record<string, unknown> = {}) => ({
  id: "r",
  type: "row",
  settings: {},
  columns: [{ id: "c", width: 100, blocks }],
  ...extra,
});
const paragraph = (text: string, extra: Record<string, unknown> = {}) => ({ id: "p", type: "paragraph", data: { text }, ...extra });

const template = (over: Partial<TemplateText>): TemplateText => ({ subject: "", preheader: null, designJson: null, ...over });

describe("templateVariables", () => {
  it("reads subject, preheader and every block, by the tag's root", () => {
    const used = templateVariables(
      template({
        subject: "Order {{ order.id }} for {{userName}}",
        preheader: "{{eta}}",
        designJson: design([row([paragraph("Total: {{order.total}} {{ currency }}")])]),
      }),
    );
    expect([...used.plain].sort()).toEqual(["currency", "eta", "order", "userName"]);
    expect([...used.contact]).toEqual([]);
  });

  it("leaves out Senlo's own tags and keeps contact attributes apart", () => {
    const used = templateVariables(
      template({
        subject:
          "{{contact.first_name}} {{contact.email}} {{project.name}} {{workspace.name}} {{trigger.name}} {{event.total}} {{steps.n1.body.plan}} {{unsubscribe_url}} {{unsubscribeUrl}}",
      }),
    );
    expect([...used.plain]).toEqual([]);
    expect([...used.contact]).toEqual(["first_name"]);
  });

  it("counts a loop's array and conditions, not the loop's alias", () => {
    const used = templateVariables(
      template({
        designJson: design([
          row([paragraph("{{item.name}} x {{item.qty}}")], { loop: { variable: "lineItems", alias: "item" } }),
          row([paragraph("Hello", { condition: { variable: "isTrial", operator: "eq", value: true } })], {
            condition: { variable: "showTips", operator: "exists" },
          }),
        ]),
      }),
    );
    expect([...used.plain].sort()).toEqual(["isTrial", "lineItems", "showTips"]);
  });
});

describe("templateVariables of an HTML template (no design, IHO-7)", () => {
  const imported = template({
    subject: "Reset for {{FNAME}}",
    html: '<p>Hi {{FNAME}}, {{contact.company}}</p><a href="{{RESET_URL}}">Reset</a> <a href="{{unsubscribe_url}}">Unsubscribe</a>',
  });

  it("reads the tags in the code", () => {
    const used = templateVariables(imported);
    expect([...used.plain].sort()).toEqual(["FNAME", "RESET_URL"]);
    expect([...used.contact]).toEqual(["company"]);
  });

  it("reads a designed template from its design, never from its rendered HTML", () => {
    const used = templateVariables(
      template({ designJson: design([row([paragraph("{{fromDesign}}")])]), html: "<p>{{staleRender}}</p>" }),
    );
    expect([...used.plain]).toEqual(["fromDesign"]);
  });

  it("tells a trigger what its HTML template uses", () => {
    expect(triggerVariableWarnings([imported], { FNAME: "Ada", RESET_URL: "https://x" })).toEqual([]);
    expect(triggerVariableWarnings([imported], { FNAME: "Ada" })).toEqual([
      expect.stringContaining("The template uses {{RESET_URL}}, which variablesSchema does not list."),
    ]);
  });
});

describe("triggerVariableWarnings", () => {
  const welcome = template({ subject: "Hi {{contact.first_name}}", designJson: design([row([paragraph("{{dashboardUrl}}")])]) });

  it("is quiet when the schema matches", () => {
    expect(triggerVariableWarnings([welcome], { first_name: "Ada", dashboardUrl: "https://x" })).toEqual([]);
    expect(triggerVariableWarnings([template({ subject: "Hello" })], null)).toEqual([]);
  });

  it("warns about a used variable the schema does not list", () => {
    expect(triggerVariableWarnings([welcome], null)).toEqual([
      "The template uses {{dashboardUrl}}, which variablesSchema does not list. Add it with a sample value, so the editor's preview and the send code know it.",
    ]);
  });

  it("warns about a listed variable no template uses, and names what it reads instead", () => {
    expect(triggerVariableWarnings([welcome], { name: "Spike", dashboardUrl: "https://x" })).toEqual([
      "variablesSchema lists name, which the template does not use (it reads {{contact.first_name}} instead). Remove it, or use it in the template.",
    ]);
  });

  it("joins the default template and its locale variants", () => {
    const german = template({ subject: "{{plan}}" });
    expect(triggerVariableWarnings([welcome, german], { dashboardUrl: "x", plan: "pro" })).toEqual([]);
    expect(triggerVariableWarnings([welcome, german], { dashboardUrl: "x" })).toEqual([
      expect.stringContaining("uses {{plan}}"),
    ]);
  });
});
