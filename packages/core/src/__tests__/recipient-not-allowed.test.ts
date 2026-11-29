import { describe, expect, it } from "vitest";
import { RecipientNotAllowedError } from "../errors";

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
    expect(e.message).toBe("Test emails through the API go only to the project owner's address.");
    expect(e.hint).toContain("Send the test to alice@x.io.");
    expect(e.hint).toContain("send through a trigger from code");
    expect(`${e.message} ${e.hint}`).not.toContain("organization");
  });

  it("says when there is no address at all", () => {
    expect(new RecipientNotAllowedError([], "owner").hint).toContain("no email address");
    expect(new RecipientNotAllowedError([], "organization").hint).toContain("No member");
  });
});
