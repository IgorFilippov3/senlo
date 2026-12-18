"use client";

import { Dialog } from "@senlo/ui";
import styles from "./keyboard-shortcuts-dialog.module.css";
import {
  formatKeyParts,
  groupShortcuts,
  isMacPlatform,
} from "./shortcuts";

interface KeyboardShortcutsDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export const KeyboardShortcutsDialog = ({
  isOpen,
  onClose,
}: KeyboardShortcutsDialogProps) => {
  const isMac =
    typeof navigator !== "undefined" && isMacPlatform(navigator);
  const groups = groupShortcuts();

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Keyboard shortcuts"
      description="Shortcuts available in the email editor."
      disableAnimation={true}
    >
      {groups.map(({ group, entries }) => (
        <section key={group} className={styles.group}>
          <h3 className={styles.groupTitle}>{group}</h3>
          {entries.map((entry) => (
            <div key={entry.description} className={styles.row}>
              <span>{entry.description}</span>
              <span className={styles.keys}>
                {entry.keys.map((parts, i) => (
                  <span key={i} className={styles.keys}>
                    {i > 0 && <span>or</span>}
                    <kbd className={styles.kbd}>
                      {formatKeyParts(parts, isMac)}
                    </kbd>
                  </span>
                ))}
              </span>
            </div>
          ))}
        </section>
      ))}
    </Dialog>
  );
};
