// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { INTEGRATION_PROVIDERS } from "@senlo/core";
import { EMAIL_PROVIDER_OPTIONS } from "@senlo/features";
import { ProviderIcon, hasProviderLogo, providerMonogram } from "@senlo/ui";

const render = (props: Parameters<typeof ProviderIcon>[0]) => renderToStaticMarkup(createElement(ProviderIcon, props));

describe("ProviderIcon", () => {
  it("every provider offered in the form has its own letters, SMTP aside", () => {
    const branded = EMAIL_PROVIDER_OPTIONS.filter((option) => option.type !== "SMTP");
    const letters = branded.map((option) => providerMonogram(option.type));
    expect(letters.every((value) => value.length >= 1 && value.length <= 3)).toBe(true);
    expect(new Set(letters).size).toBe(letters.length);
  });

  it("an unknown type still gets letters: the first two of its name", () => {
    expect(providerMonogram("sparkpost")).toBe("SP");
    expect(providerMonogram("x-mailer")).toBe("XM");
  });

  it("renders the monogram of a provider without a mark, whatever the case of the type", () => {
    const html = render({ type: "sendgrid" });
    expect(html).toContain('data-provider="SENDGRID"');
    expect(html).toContain(">SG<");
  });

  it("draws a provider's own mark instead of its letters", () => {
    const html = render({ type: "ses" });
    expect(html).toContain("<svg");
    expect(html).not.toContain(">SES<");
  });

  it("the mono mark is drawn in currentColor, with no brand colour in it", () => {
    for (const type of ["RESEND", "MAILGUN", "POSTMARK", "CLOUDFLARE", "MAILTRAP", "SES", "TWILIO", "STRIPE", "PADDLE"]) {
      expect(hasProviderLogo(type, "mono")).toBe(true);
      const html = render({ type, variant: "mono" });
      expect(html).toContain('data-variant="mono"');
      expect(html).toContain("currentColor");
      expect(html).not.toMatch(/fill="#/);
    }
  });

  it("every service that can be connected has its own mark", () => {
    for (const provider of INTEGRATION_PROVIDERS) {
      expect(hasProviderLogo(provider), provider).toBe(true);
      expect(render({ type: provider })).toContain("<rect");
    }
  });

  it("mono falls back to letters for a provider with only a colour mark", () => {
    expect(hasProviderLogo("TENEO")).toBe(true);
    expect(hasProviderLogo("TENEO", "mono")).toBe(false);
    expect(render({ type: "TENEO", variant: "mono" })).toContain(">TN<");
    expect(render({ type: "TENEO" })).not.toContain(">TN<");
  });

  it("SMTP is a glyph, not letters: it is a protocol, not a brand", () => {
    const html = render({ type: "SMTP" });
    expect(html).toContain("<svg");
    expect(html).not.toContain(">SM<");
  });

  it("is decorative and takes the size it is given", () => {
    const html = render({ type: "RESEND", size: 32 });
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("width:32px");
    expect(html).toContain("height:32px");
  });
});
