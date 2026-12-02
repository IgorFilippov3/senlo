import { describe, expect, it } from "vitest";
import { templateDesignWarnings } from "../template-warnings";
import { offerByReasonDesign, whatWentWrongDesign } from "./fixtures/win-back";

const row = (id: string, condition?: Record<string, unknown>, blocks: unknown[] = []) => ({
  id,
  type: "row",
  settings: {},
  ...(condition ? { condition } : {}),
  columns: [{ id: `${id}-c`, width: 100, blocks }],
});
const doc = (...rows: unknown[]) => ({ version: 4, settings: {}, rows });

describe("templateDesignWarnings", () => {
  it("finds the variants without a fallback and the button to the home page of the win-back email", () => {
    const warnings = templateDesignWarnings(offerByReasonDesign);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('row "r-price", row "r-feature" or row "r-notusing" show only when {{event.reason}} equals');
    expect(warnings[0]).toContain('"too_expensive"');
    expect(warnings[0]).toContain("For any other value, or none, the email has none of them.");
    expect(warnings[1]).toContain('Button "b-btn" ("Reactivate my subscription") links to https://senlo.io, the site\'s home page.');
  });

  it("is quiet for a clean email", () => {
    expect(templateDesignWarnings(whatWentWrongDesign)).toEqual([]);
  });

  it("takes a not_equals or is_not_set on the same variable as the fallback", () => {
    const a = row("a", { variable: "plan", operator: "equals", value: "pro" });
    const b = row("b", { variable: "plan", operator: "equals", value: "team" });
    expect(templateDesignWarnings(doc(a, b))).toHaveLength(1);
    expect(templateDesignWarnings(doc(a, b, row("c", { variable: "plan", operator: "is_not_set" })))).toEqual([]);
    expect(templateDesignWarnings(doc(a, b, row("c", { variable: "plan", operator: "not_equals", value: "pro" })))).toEqual([]);
  });

  it("counts block conditions too, and needs two different values to call it variants", () => {
    const block = (id: string, value: string) => ({
      id,
      type: "paragraph",
      data: { text: value },
      condition: { variable: "status", operator: "equals", value },
    });
    expect(templateDesignWarnings(doc(row("r", undefined, [block("x", "a"), block("y", "b")])))[0]).toContain(
      'block "x" or block "y" show only when {{status}}',
    );
    // One optional extra row, or the same value twice, is not a set of variants.
    expect(templateDesignWarnings(doc(row("a", { variable: "vip", operator: "equals", value: true })))).toEqual([]);
    expect(
      templateDesignWarnings(
        doc(row("a", { variable: "s", operator: "equals", value: "x" }), row("b", { variable: "s", operator: "equals", value: "x" })),
      ),
    ).toEqual([]);
  });

  it("flags only buttons to a bare host; paths, queries and merge tags are fine", () => {
    const button = (href: string) => ({ id: "b", type: "button", data: { text: "Go", href } });
    for (const href of ["https://senlo.io", "https://senlo.io/", "http://app.example.com"]) {
      expect(templateDesignWarnings(doc(row("r", undefined, [button(href)]))), href).toHaveLength(1);
    }
    for (const href of ["https://senlo.io/billing", "https://senlo.io/?ref=email", "{{resetLink}}", "https://{{host}}", "mailto:a@b.io"]) {
      expect(templateDesignWarnings(doc(row("r", undefined, [button(href)]))), href).toEqual([]);
    }
    // A logo or a heading may well link home.
    const heading = { id: "h", type: "heading", data: { text: "Senlo", href: "https://senlo.io" } };
    expect(templateDesignWarnings(doc(row("r", undefined, [heading])))).toEqual([]);
  });

  it("answers nothing for what is not a design", () => {
    expect(templateDesignWarnings(null)).toEqual([]);
    expect(templateDesignWarnings("html")).toEqual([]);
    expect(templateDesignWarnings({ rows: [null, { columns: "x" }] })).toEqual([]);
  });
});
