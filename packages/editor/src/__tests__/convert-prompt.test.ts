import { describe, expect, it } from "vitest";
import { convertToDesignPrompt } from "../components/html-template-editor/convert-prompt";

describe("convertToDesignPrompt", () => {
  const prompt = convertToDesignPrompt(150, "Welcome");

  it("names the template by id and name", () => {
    expect(prompt).toContain('Senlo template 150 ("Welcome")');
    expect(prompt).toContain("get_template (id 150)");
    expect(prompt).toContain("update_template (id 150) sending design");
  });

  it("asks to keep the variables, follow the guide and check against the original", () => {
    expect(prompt).toContain("Keep every {{variable}} exactly as it is written");
    expect(prompt).toContain('"Turning an existing email into a template"');
    expect(prompt).toContain("preview_template");
  });

  it("stands in for an empty name", () => {
    expect(convertToDesignPrompt(7, "  ")).toContain('template 7 ("Untitled")');
  });
});
