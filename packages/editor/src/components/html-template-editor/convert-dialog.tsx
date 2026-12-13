// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button, Dialog } from "@senlo/ui";
import styles from "./html-template-editor.module.css";
import { convertToDesignPrompt } from "./convert-prompt";

interface ConvertDialogProps {
  isOpen: boolean;
  onClose: () => void;
  templateId: number;
  templateName: string;
}

/** "Convert to visual editor": the prompt that has an agent rebuild the template as a design. */
export const ConvertToDesignDialog = ({ isOpen, onClose, templateId, templateName }: ConvertDialogProps) => {
  const prompt = useMemo(() => convertToDesignPrompt(templateId, templateName), [templateId, templateName]);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setCopied(false);
      setCopyFailed(false);
    }
  }, [isOpen]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setCopyFailed(false);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard (an insecure origin, a denied permission): the text is selectable below.
      setCopyFailed(true);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      disableAnimation={true}
      size="lg"
      title="Convert to the visual editor"
      description="Senlo does not turn HTML into blocks by itself: email code rarely maps cleanly. Your AI agent connected to Senlo (MCP) can rebuild it. Paste this into the agent."
    >
      <div className="space-y-4">
        <textarea className={styles.prompt} readOnly value={prompt} rows={11} onFocus={(e) => e.currentTarget.select()} aria-label="Prompt for your AI agent" />
        {copyFailed && (
          <p className={styles.copyError} role="alert">
            Could not copy. Select the text above and copy it.
          </p>
        )}
        <p className={styles.dialogNote}>
          The template keeps its id, so its triggers keep sending. The HTML you have now stays in History. Until the agent saves, nothing
          changes.
        </p>
        <div className="flex justify-end gap-3">
          <Button variant="secondary" type="button" onClick={onClose}>
            Close
          </Button>
          <Button type="button" onClick={() => void copy()}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            <span>{copied ? "Copied" : "Copy prompt"}</span>
          </Button>
        </div>
      </div>
    </Dialog>
  );
};
