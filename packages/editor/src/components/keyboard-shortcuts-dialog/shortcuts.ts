// Keep in sync with ../../hooks/use-keyboard-shortcuts.ts. Each entry names
// one binding that hook handles.

export type ShortcutGroup = "Editing" | "Selection" | "History";

export interface ShortcutEntry {
  group: ShortcutGroup;
  description: string;
  /** Key parts, where "Mod" is Cmd on macOS and Ctrl elsewhere. */
  keys: string[][];
}

export const SHORTCUT_GROUP_ORDER: ShortcutGroup[] = [
  "Editing",
  "Selection",
  "History",
];

export const SHORTCUTS: ShortcutEntry[] = [
  {
    group: "Editing",
    description: "Duplicate the selected row or block",
    keys: [["Mod", "D"]],
  },
  {
    group: "Editing",
    description: "Delete the selected row or block",
    keys: [["Delete"], ["Backspace"]],
  },
  {
    group: "Selection",
    description: "Select the next row or block",
    keys: [["ArrowDown"]],
  },
  {
    group: "Selection",
    description: "Select the previous row or block",
    keys: [["ArrowUp"]],
  },
  {
    group: "Selection",
    description: "Clear the selection",
    keys: [["Escape"]],
  },
  {
    group: "History",
    description: "Undo",
    keys: [["Mod", "Z"]],
  },
  {
    group: "History",
    description: "Redo",
    keys: [["Mod", "Shift", "Z"], ["Mod", "Y"]],
  },
];

export const SHORTCUTS_HELP_KEY = "?";

export interface PlatformNavigator {
  platform?: string;
  userAgent?: string;
}

export const isMacPlatform = (nav: PlatformNavigator | undefined): boolean => {
  if (!nav) return false;
  const text = `${nav.platform ?? ""} ${nav.userAgent ?? ""}`;
  return /Mac|iPhone|iPad|iPod/i.test(text);
};

export const formatKeyParts = (parts: string[], isMac: boolean): string =>
  parts
    .map((part) => {
      if (part === "Mod") return isMac ? "⌘" : "Ctrl";
      return part;
    })
    .join(" + ");

export const groupShortcuts = () =>
  SHORTCUT_GROUP_ORDER.map((group) => ({
    group,
    entries: SHORTCUTS.filter((entry) => entry.group === group),
  }));

/** True when the event target is a field the user types into. */
export const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!target || typeof (target as HTMLElement).tagName !== "string") {
    return false;
  }
  const el = target as HTMLElement;
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable === true
  );
};

export interface HelpKeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

/**
 * `?` opens the dialog. Shift is not required: on layouts where `?` is not
 * Shift + /, the browser still reports `key === "?"`.
 */
export const isShortcutsHelpKey = (
  event: HelpKeyEvent,
  target: EventTarget | null,
): boolean =>
  event.key === SHORTCUTS_HELP_KEY &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.altKey &&
  !isTypingTarget(target);
