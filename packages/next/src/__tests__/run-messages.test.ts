// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import type { WorkflowRunMessage } from "@senlo/core";
import { messageNote, messageOfStep } from "@senlo/features";

const message = (over: Partial<WorkflowRunMessage> = {}): WorkflowRunMessage => ({
  id: 1,
  nodeId: "sms1",
  channel: "sms",
  recipient: "+14155552671",
  status: "SENT",
  error: null,
  segments: 1,
  sentAt: new Date("2026-12-08T10:00:00Z"),
  ...over,
});

describe("a run's messages in its timeline", () => {
  it("says where the message went and what became of it", () => {
    expect(messageNote(message())).toBe("SMS to +14155552671: sent");
    expect(messageNote(message({ status: "PENDING" }))).toBe("SMS to +14155552671: sending");
    expect(messageNote(message({ status: "DELIVERED", segments: 3 }))).toBe("SMS to +14155552671: delivered, 3 parts");
    expect(messageNote(message({ status: "DELIVERED", segments: null }))).toBe("SMS to +14155552671: delivered");
  });

  it("gives the provider's reason for a failed one, and only then", () => {
    expect(messageNote(message({ status: "FAILED", error: "30003: unreachable" }))).toBe(
      "SMS to +14155552671: failed (30003: unreachable)",
    );
    expect(messageNote(message({ status: "FAILED" }))).toBe("SMS to +14155552671: failed");
    expect(messageNote(message({ status: "DELIVERED", error: "stale" }))).toBe("SMS to +14155552671: delivered");
  });

  it("a step shows the last message of its node: a restarted run has the earlier passes' too", () => {
    const messages = [
      message({ id: 1, nodeId: "sms1", status: "DELIVERED" }),
      message({ id: 2, nodeId: "sms2" }),
      message({ id: 3, nodeId: "sms1", status: "PENDING" }),
    ];
    expect(messageOfStep(messages, { nodeId: "sms1" })?.id).toBe(3);
    expect(messageOfStep(messages, { nodeId: "sms2" })?.id).toBe(2);
    expect(messageOfStep(messages, { nodeId: "mail" })).toBeUndefined();
    expect(messageOfStep(undefined, { nodeId: "sms1" })).toBeUndefined();
  });
});
