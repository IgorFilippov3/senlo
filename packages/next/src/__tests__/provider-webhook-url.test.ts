// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { WEBHOOK_PROVIDER_TYPES, providerWebhookUrl } from "@senlo/features";

const ORIGIN = "https://senlo.example";

describe("the provider webhook URL", () => {
  it("covers the four providers with a webhook route", () => {
    expect([...WEBHOOK_PROVIDER_TYPES].sort()).toEqual(["MAILJET", "POSTMARK", "RESEND", "SENDGRID"]);
  });

  it("is the instance origin plus the lowercase provider route", () => {
    expect(providerWebhookUrl("RESEND", ORIGIN)).toBe("https://senlo.example/api/webhooks/resend");
    expect(providerWebhookUrl("POSTMARK", ORIGIN)).toBe("https://senlo.example/api/webhooks/postmark");
    expect(providerWebhookUrl("SENDGRID", ORIGIN)).toBe("https://senlo.example/api/webhooks/sendgrid");
  });

  it("puts the typed Mailjet secret into the basic auth part", () => {
    expect(providerWebhookUrl("MAILJET", ORIGIN, "abc-123_X")).toBe(
      "https://senlo:abc-123_X@senlo.example/api/webhooks/mailjet",
    );
  });

  it("uses a placeholder for Mailjet when no secret was typed", () => {
    expect(providerWebhookUrl("MAILJET", ORIGIN)).toBe(
      "https://senlo:<your secret>@senlo.example/api/webhooks/mailjet",
    );
  });
});
