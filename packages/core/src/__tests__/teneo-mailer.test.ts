// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailProvider } from "../domain";
import type { SendMailOptions } from "../ports";

// nodemailer is mocked, no connection is made. smtpMailer keeps pooled
// transporters in a module-level Map keyed by the login, so every test
// uses a username of its own.
const mocks = vi.hoisted(() => ({
  sendMail: vi.fn(),
  verify: vi.fn(),
  close: vi.fn(),
  createTransport: vi.fn(),
}));
vi.mock("nodemailer", () => ({ default: { createTransport: mocks.createTransport } }));

import { MailerFactory, TeneoMailer, TENEO_SMTP_HOST, TENEO_SMTP_PORT } from "../services/mail";

beforeEach(() => {
  mocks.sendMail.mockReset();
  mocks.verify.mockReset();
  mocks.close.mockReset();
  mocks.createTransport.mockReset();
  mocks.createTransport.mockReturnValue({
    sendMail: mocks.sendMail,
    verify: mocks.verify,
    close: mocks.close,
  });
});

const options: SendMailOptions = {
  from: '"Senlo Team" <hi@senlo.io>',
  to: "bob@example.com",
  subject: "Hello",
  html: "<p>Hi</p>",
  text: "Hi",
  replyTo: "Help <help@senlo.io>",
  tags: { project_id: "1", campaign_id: "100", contact_id: "7" },
  headers: {
    "List-Unsubscribe": "<https://senlo.io/api/unsubscribe/t>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  },
};

const teneo = (config: Record<string, string>): EmailProvider => ({
  id: 1, userId: "alice", name: "Teneo", type: "TENEO", channel: "email", isActive: true,
  config, createdAt: new Date(), updatedAt: new Date(),
});

describe("MailerFactory", () => {
  it("builds a Teneo mailer from the login", () => {
    const mailer = MailerFactory.create(teneo({ username: "factory@tlsrelay.teneo.be", password: "p" }));
    expect(mailer).toBeInstanceOf(TeneoMailer);
  });

  it("refuses a config without a username or a password", () => {
    const message = "Teneo username and password are required in provider config";
    expect(() => MailerFactory.create(teneo({ password: "p" }))).toThrow(message);
    expect(() => MailerFactory.create(teneo({ username: "u@tlsrelay.teneo.be" }))).toThrow(message);
    expect(() => MailerFactory.create(teneo({}))).toThrow(message);
  });
});

describe("TeneoMailer connection", () => {
  it("connects to the Teneo relay on port 587 with STARTTLS required", async () => {
    mocks.sendMail.mockResolvedValueOnce({ messageId: "<1@teneo>" });

    await new TeneoMailer({ username: "conn@tlsrelay.teneo.be", password: "secret" }).send(options);

    expect(TENEO_SMTP_HOST).toBe("tlsrelay.teneo.be");
    expect(TENEO_SMTP_PORT).toBe(587);
    expect(mocks.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        pool: true,
        host: "tlsrelay.teneo.be",
        port: 587,
        secure: false,
        requireTLS: true,
        auth: { user: "conn@tlsrelay.teneo.be", pass: "secret" },
      }),
    );
  });
});

describe("TeneoMailer.send", () => {
  it("passes the message, the X-Senlo tags, the same tags as X-Metadata and the unsubscribe headers", async () => {
    mocks.sendMail.mockResolvedValueOnce({ messageId: "<abc@teneo>" });

    const result = await new TeneoMailer({ username: "send@tlsrelay.teneo.be", password: "p" }).send(options);

    expect(result).toEqual({ success: true, messageId: "<abc@teneo>" });
    expect(mocks.sendMail).toHaveBeenCalledWith({
      from: '"Senlo Team" <hi@senlo.io>',
      to: "bob@example.com",
      subject: "Hello",
      html: "<p>Hi</p>",
      text: "Hi",
      replyTo: "Help <help@senlo.io>",
      headers: {
        "X-Senlo-project_id": "1",
        "X-Senlo-campaign_id": "100",
        "X-Senlo-contact_id": "7",
        "X-Metadata": '{"project_id":"1","campaign_id":"100","contact_id":"7"}',
        "List-Unsubscribe": "<https://senlo.io/api/unsubscribe/t>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });
  });

  it("never throws: a refused recipient is permanent, a lost connection is not", async () => {
    const mailer = new TeneoMailer({ username: "fail@tlsrelay.teneo.be", password: "p" });

    mocks.sendMail.mockRejectedValueOnce(Object.assign(new Error("550 5.1.1 No such user"), { responseCode: 550 }));
    expect(await mailer.send(options)).toEqual({
      success: false,
      error: "550 5.1.1 No such user",
      permanent: true,
    });

    mocks.sendMail.mockRejectedValueOnce(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNECTION" }));
    expect(await mailer.send(options)).toEqual({
      success: false,
      error: "connect ECONNREFUSED",
      permanent: false,
    });

    mocks.sendMail.mockRejectedValueOnce(Object.assign(new Error("Invalid login"), { code: "EAUTH" }));
    expect(await mailer.send(options)).toMatchObject({ success: false, permanent: true });
  });
});

describe("TeneoMailer.verify", () => {
  it("is valid when the login is accepted, and closes its one-off connection", async () => {
    mocks.verify.mockResolvedValueOnce(true);

    expect(await new TeneoMailer({ username: "ok@tlsrelay.teneo.be", password: "p" }).verify()).toEqual({
      status: "valid",
    });
    expect(mocks.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: "tlsrelay.teneo.be", port: 587, requireTLS: true }),
    );
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });

  it("is invalid when the login is refused", async () => {
    mocks.verify.mockRejectedValueOnce(Object.assign(new Error("Invalid login"), { code: "EAUTH" }));

    const check = await new TeneoMailer({ username: "bad@tlsrelay.teneo.be", password: "p" }).verify();

    expect(check.status).toBe("invalid");
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });

  it("is unknown when the relay cannot be reached", async () => {
    mocks.verify.mockRejectedValueOnce(Object.assign(new Error("Connection timeout"), { code: "ETIMEDOUT" }));

    const check = await new TeneoMailer({ username: "slow@tlsrelay.teneo.be", password: "p" }).verify();

    expect(check.status).toBe("unknown");
    expect(mocks.close).toHaveBeenCalledTimes(1);
  });
});
