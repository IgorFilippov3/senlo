import { describe, expect, it } from "vitest";
import { RecipientNotAllowedError, SandboxLimitError } from "../errors";

describe("RecipientNotAllowedError", () => {
  it("in the cloud names the organization and how to add an address", () => {
    const e = new RecipientNotAllowedError(["olga@acme.io", "ed@acme.io"], "organization");
    expect(e.code).toBe("RECIPIENT_NOT_ALLOWED");
    expect(e.message).toContain("members of the workspace's organization");
    expect(e.hint).toBe("Send the test to one of: olga@acme.io, ed@acme.io. To test on another address, invite it to the organization first.");
    expect(e.details).toEqual({ allowed: ["olga@acme.io", "ed@acme.io"], scope: "organization" });
  });

  it("self-hosted names the owner, and never suggests an organization", () => {
    const e = new RecipientNotAllowedError(["alice@x.io"], "owner");
    expect(e.message).toBe("Tests go only to the project owner's address.");
    expect(e.hint).toContain("Send the test to alice@x.io.");
    expect(e.hint).toContain("send through a trigger from code");
    expect(`${e.message} ${e.hint}`).not.toContain("organization");
  });

  it("in the sandbox names the members and the Domains page, never a provider", () => {
    const e = new RecipientNotAllowedError(["olga@acme.io"], "sandbox");
    expect(e.message).toContain("cannot send from its own domain yet");
    expect(e.hint).toContain("Send the test to one of: olga@acme.io.");
    expect(e.hint).toContain("verify your sending domain on the Domains page");

    const nobody = new RecipientNotAllowedError([], "sandbox");
    expect(nobody.hint).toContain("Confirm your email address");

    const used = new SandboxLimitError(30);
    expect(used.hint).toContain("verify your sending domain on the Domains page");
    for (const error of [e, nobody, used]) expect(`${error.message} ${error.hint}`).not.toMatch(/provider/i);
  });

  it("says when there is no address at all", () => {
    expect(new RecipientNotAllowedError([], "owner").hint).toContain("no email address");
    expect(new RecipientNotAllowedError([], "organization").hint).toContain("No member");
  });
});
