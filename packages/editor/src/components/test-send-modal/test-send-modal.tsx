"use client";

import React, { useState, useEffect } from "react";
import { Dialog, Button, Input, FormField } from "@senlo/ui";
import { Send, Loader2, CheckCircle2, AlertCircle, MailX } from "lucide-react";
import styles from "./test-send-modal.module.css";
import { useEditorStore } from "../../state/editor.store";
import { useEditorHost } from "../../host";
import { useLeaveEditor } from "../../hooks/use-leave-editor";
import type { TestSendResult } from "../../types/test-send";

interface TestSendModalProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * Sends the test. Unset: the visual editor's send, with the design from
   * the store. The HTML editor passes its own, with the code it holds.
   */
  send?: (targetEmail: string, fromEmail: string) => Promise<TestSendResult>;
}

const STORAGE_KEY = "senlo_last_test_email";
const FROM_STORAGE_KEY = "senlo_last_test_from_email";
/** Self-hosted's first suggestion. Where the host sends all email it is the host's address, which it refuses. */
const SUGGESTED_FROM = "hello@senlo.io";

export const TestSendModal = ({ isOpen, onClose, send }: TestSendModalProps) => {
  const { sendingSetup, hostedSending = false } = useEditorHost();
  const [email, setEmail] = useState("");
  const [fromEmail, setFromEmail] = useState(hostedSending ? "" : SUGGESTED_FROM);
  const [status, setStatus] = useState<
    "idle" | "sending" | "success" | "error"
  >("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  /** Sandbox tests left after a sandbox send; null for a send through the provider. */
  const [sandboxRemaining, setSandboxRemaining] = useState<number | null>(null);

  const design = useEditorStore((s) => s.design);
  const templateId = useEditorStore((s) => s.templateId);
  const subject = useEditorStore((s) => s.templateSubject);
  const onSendTest = useEditorStore((s) => s.onSendTest);
  const leave = useLeaveEditor();
  // No provider yet, and the host tests through its sandbox: Senlo's sender, members only.
  const sandbox = sendingSetup === "sandbox";

  useEffect(() => {
    if (isOpen) {
      const lastEmail = localStorage.getItem(STORAGE_KEY);
      if (lastEmail) {
        setEmail(lastEmail);
      }
      const lastFromEmail = localStorage.getItem(FROM_STORAGE_KEY);
      if (lastFromEmail && !(hostedSending && lastFromEmail === SUGGESTED_FROM)) {
        setFromEmail(lastFromEmail);
      }
      setStatus("idle");
      setErrorMessage(null);
      setSandboxRemaining(null);
    }
  }, [isOpen, hostedSending]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || (!sandbox && !hostedSending && !fromEmail)) return;
    if (!send && (!onSendTest || !templateId)) return;

    setStatus("sending");
    setErrorMessage(null);

    try {
      localStorage.setItem(STORAGE_KEY, email);
      if (!sandbox) localStorage.setItem(FROM_STORAGE_KEY, fromEmail);

      const result = send
        ? await send(email, fromEmail)
        : await onSendTest!(templateId!, email, fromEmail, design, subject);

      if (result.success) {
        setStatus("success");
        if (result.sandbox) {
          // Stays open: the next step (connect a provider) is the point.
          setSandboxRemaining(result.sandbox.remaining);
        } else {
          setTimeout(() => {
            onClose();
          }, 2000);
        }
      } else {
        setStatus("error");
        setErrorMessage(result.error || "Failed to send test email");
      }
    } catch (err: any) {
      setStatus("error");
      setErrorMessage(err.message || "An unexpected error occurred");
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      disableAnimation={true}
      title="Send a test email"
      description="See how your email looks in a real inbox."
    >
      <div className={styles.container}>
        {sendingSetup === "no-providers" || sendingSetup === "not-selected" ? (
          <SendingSetupNotice
            setup={sendingSetup}
            onClose={onClose}
            onFix={
              leave &&
              (() => leave(sendingSetup === "no-providers" ? "providers" : "email-settings"))
            }
          />
        ) : status === "success" && sandboxRemaining !== null ? (
          <SandboxSent
            email={email}
            remaining={sandboxRemaining}
            onClose={onClose}
            onConnect={leave && (() => leave(hostedSending ? "domains" : "providers"))}
            hostedSending={hostedSending}
          />
        ) : status === "success" ? (
          <div className={styles.successState}>
            <CheckCircle2 size={48} className={styles.successIcon} />
            <h3>Email Sent!</h3>
            <p>
              Check your inbox at <strong>{email}</strong>
            </p>
          </div>
        ) : (
          <form onSubmit={handleSend} className={styles.form}>
            <div className="space-y-4 mb-6">
              {sandbox ? (
                <div className={styles.sandboxNotice} role="note">
                  {hostedSending ? (
                    <>
                      <strong>Sending is not on yet.</strong> This test goes through Senlo&apos;s sandbox, from
                      Senlo&apos;s address, and only to members of your organization. To email anyone else, verify
                      your domain; we review it, usually within a day.
                    </>
                  ) : (
                    <>
                      <strong>No email provider yet.</strong> This test goes through Senlo&apos;s sandbox, from
                      Senlo&apos;s address, and only to members of your organization. To email anyone else, connect
                      your own provider.
                    </>
                  )}
                </div>
              ) : (
                <FormField
                  label="From Email"
                  description={
                    hostedSending
                      ? "An address on your verified domain. Empty: hello@ that domain."
                      : "The email address that will appear as the sender."
                  }
                >
                  <Input
                    type="email"
                    placeholder="sender@example.com"
                    value={fromEmail}
                    onChange={(e) => setFromEmail(e.target.value)}
                    required={!hostedSending}
                    disabled={status === "sending"}
                  />
                </FormField>
              )}

              <FormField
                label="Recipient Email"
                description={
                  sandbox
                    ? "Your address, or another member's of this organization."
                    : "Enter the email address where you want to receive the test."
                }
              >
                <Input
                  type="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  disabled={status === "sending"}
                  autoFocus
                />
              </FormField>
            </div>

            {status === "error" && (
              <div className={styles.errorState}>
                <AlertCircle size={20} />
                <span>{errorMessage}</span>
              </div>
            )}

            <div className={styles.actions}>
              <Button
                type="button"
                variant="secondary"
                onClick={onClose}
                disabled={status === "sending"}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={status === "sending" || !email}>
                {status === "sending" ? (
                  <>
                    <Loader2 size={18} className={styles.spinner} />
                    Sending...
                  </>
                ) : (
                  <>
                    <Send size={18} />
                    Send Test
                  </>
                )}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Dialog>
  );
};

/** Instead of the form while the workspace cannot send: what to fix, and a way there. */
function SendingSetupNotice({
  setup,
  onClose,
  onFix,
}: {
  setup: "no-providers" | "not-selected";
  onClose: () => void;
  onFix: (() => void) | null;
}) {
  const noProviders = setup === "no-providers";
  return (
    <div className={styles.setupState} role="status">
      <MailX size={40} className={styles.setupIcon} />
      <h3>{noProviders ? "Add an email provider first" : "Choose an email provider"}</h3>
      <p>
        {noProviders
          ? "This workspace can't send email yet: your account has no email provider. Add one (Resend, Postmark, SES, SMTP and others), then select it in the workspace settings."
          : "This workspace can't send email yet: no email provider is selected for it. Choose one in the workspace settings."}
      </p>
      <div className={styles.actions}>
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        {onFix && (
          <Button type="button" onClick={onFix}>
            {noProviders ? "Add a provider" : "Open workspace settings"}
          </Button>
        )}
      </div>
    </div>
  );
}

/** After a sandbox test: where it went, what is left, and the next step. */
function SandboxSent({
  email,
  remaining,
  onClose,
  onConnect,
  hostedSending,
}: {
  email: string;
  remaining: number;
  onClose: () => void;
  onConnect: (() => void) | null;
  hostedSending: boolean;
}) {
  return (
    <div className={styles.successState} role="status">
      <CheckCircle2 size={48} className={styles.successIcon} />
      <h3>Email Sent!</h3>
      <p>
        Check your inbox at <strong>{email}</strong>
      </p>
      <p>
        It went through Senlo&apos;s sandbox ({remaining} {remaining === 1 ? "test" : "tests"} left). To email your
        customers, {hostedSending ? "add and verify your domain." : "connect your own email provider."}
      </p>
      <div className={styles.actions}>
        <Button type="button" variant="secondary" onClick={onClose}>
          Done
        </Button>
        {onConnect && (
          <Button type="button" onClick={onConnect}>
            {hostedSending ? "Open Domains" : "Add a provider"}
          </Button>
        )}
      </div>
    </div>
  );
}
