import { describe, expect, it, vi } from "vitest";
import { MailerFactory } from "../services/mail";
import type { EmailProvider } from "../domain";
import type { HostedSending, IMailer } from "../ports";

const senlo: EmailProvider = {
  id: 7,
  organizationId: "org-1",
  name: "Senlo sending",
  channel: "email",
  type: "SENLO",
  config: { domain: "acme.com" },
  isActive: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("MailerFactory with a SENLO provider", () => {
  it("asks the host for the mailer", () => {
    const mailer: IMailer = { send: vi.fn() };
    const hosted: HostedSending = { mailer: vi.fn(() => mailer) };
    expect(MailerFactory.create(senlo, undefined, hosted)).toBe(mailer);
    expect(hosted.mailer).toHaveBeenCalledWith(senlo);
  });

  it("is refused without a host that sends (self-hosted)", () => {
    expect(() => MailerFactory.create(senlo)).toThrow(/only available on Senlo Cloud/);
  });
});
