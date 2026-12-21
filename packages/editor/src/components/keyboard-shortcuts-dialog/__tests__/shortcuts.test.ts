import { describe, expect, it } from "vitest";
import {
  formatKeyParts,
  groupShortcuts,
  isMacPlatform,
  isShortcutsHelpKey,
  isTypingTarget,
  SHORTCUTS,
} from "../shortcuts";

const noMods = { metaKey: false, ctrlKey: false, altKey: false };

describe("shortcut list", () => {
  it("lists every editing, selection and history binding", () => {
    const descriptions = SHORTCUTS.map((s) => s.description);
    expect(descriptions).toEqual(
      expect.arrayContaining([
        "Undo",
        "Redo",
        "Duplicate the selected row or block",
        "Delete the selected row or block",
        "Select the next row or block",
        "Select the previous row or block",
        "Clear the selection",
      ]),
    );
  });

  it("groups entries under Editing, Selection and History in order", () => {
    expect(groupShortcuts().map((g) => g.group)).toEqual([
      "Editing",
      "Selection",
      "History",
    ]);
    expect(groupShortcuts().every((g) => g.entries.length > 0)).toBe(true);
  });
});

describe("platform modifier", () => {
  it("detects macOS from navigator.platform", () => {
    expect(isMacPlatform({ platform: "MacIntel" })).toBe(true);
    expect(isMacPlatform({ userAgent: "Mozilla/5.0 (iPad; CPU OS)" })).toBe(
      true,
    );
  });

  it("treats other platforms as non-mac", () => {
    expect(isMacPlatform({ platform: "Win32", userAgent: "Windows" })).toBe(
      false,
    );
    expect(isMacPlatform(undefined)).toBe(false);
  });

  it("renders Mod as the Cmd symbol on mac and Ctrl elsewhere", () => {
    expect(formatKeyParts(["Mod", "Shift", "Z"], true)).toBe("⌘ + Shift + Z");
    expect(formatKeyParts(["Mod", "Z"], true)).toBe("⌘ + Z");
    expect(formatKeyParts(["Mod", "Z"], false)).toBe("Ctrl + Z");
    expect(formatKeyParts(["Escape"], false)).toBe("Escape");
  });
});

describe("question mark trigger", () => {
  it("opens the dialog when not typing", () => {
    const body = { tagName: "DIV", isContentEditable: false } as unknown as HTMLElement;
    expect(isShortcutsHelpKey({ key: "?", ...noMods }, body)).toBe(true);
    expect(isShortcutsHelpKey({ key: "?", ...noMods }, null)).toBe(true);
  });

  it("does not open while typing in a field", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      const el = { tagName, isContentEditable: false } as unknown as HTMLElement;
      expect(isShortcutsHelpKey({ key: "?", ...noMods }, el)).toBe(false);
      expect(isTypingTarget(el)).toBe(true);
    }
    const editable = { tagName: "DIV", isContentEditable: true } as unknown as HTMLElement;
    expect(isShortcutsHelpKey({ key: "?", ...noMods }, editable)).toBe(false);
  });

  it("ignores other keys and modified presses", () => {
    expect(isShortcutsHelpKey({ key: "/", ...noMods }, null)).toBe(false);
    expect(
      isShortcutsHelpKey({ key: "?", metaKey: true, ctrlKey: false, altKey: false }, null),
    ).toBe(false);
  });
});
