// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  EMAIL_PROVIDER_OPTIONS,
  PROVIDER_OPTIONS,
  ProviderPicker,
  ProvidersView,
  SMS_PROVIDER_OPTIONS,
  emailProviderOption,
  filterProviderOptions,
  groupProviderOptions,
} from "@senlo/features";
import type { PublicEmailProvider } from "@senlo/core";

const names = (query: string) => filterProviderOptions(query).map((option) => option.name);

describe("the provider catalog", () => {
  it("every provider has a one-line description and a type of its own", () => {
    for (const option of PROVIDER_OPTIONS) {
      expect(option.description.length).toBeGreaterThan(10);
      expect(option.description.length).toBeLessThanOrEqual(60);
    }
    const types = PROVIDER_OPTIONS.map((option) => option.type);
    expect(new Set(types).size).toBe(types.length);
  });

  it("lists the providers of every channel, email first", () => {
    expect(PROVIDER_OPTIONS).toEqual([...EMAIL_PROVIDER_OPTIONS, ...SMS_PROVIDER_OPTIONS]);
    expect(SMS_PROVIDER_OPTIONS.map((option) => [option.type, option.channel])).toEqual([["TWILIO", "sms"]]);
    expect(groupProviderOptions(PROVIDER_OPTIONS).map((g) => [g.channel, g.options.length])).toEqual([
      ["email", EMAIL_PROVIDER_OPTIONS.length],
      ["sms", SMS_PROVIDER_OPTIONS.length],
    ]);
    // A channel with nothing in it is not a group.
    expect(groupProviderOptions(EMAIL_PROVIDER_OPTIONS).map((g) => g.channel)).toEqual(["email"]);
  });

  it("says which providers report delivery events: the ones Senlo has a webhook route for", () => {
    const withEvents = EMAIL_PROVIDER_OPTIONS.filter((option) => option.events).map((option) => option.type);
    expect(withEvents.sort()).toEqual(["GROUNDMAIL", "MAILJET", "POSTMARK", "RESEND", "SENDGRID", "SES", "TENEO"]);
    // Twilio reports what became of an SMS through its status callbacks.
    expect(SMS_PROVIDER_OPTIONS.every((option) => option.events)).toBe(true);
  });

  it("finds an option by type, and nothing for a type that is not offered", () => {
    expect(emailProviderOption("SES")?.name).toBe("Amazon SES");
    expect(emailProviderOption("TWILIO")?.name).toBe("Twilio");
    expect(emailProviderOption("MAILGUN")).toBeUndefined();
  });
});

describe("filterProviderOptions", () => {
  it("an empty or blank query matches everything, in catalog order", () => {
    expect(filterProviderOptions("")).toEqual(PROVIDER_OPTIONS);
    expect(filterProviderOptions("   ")).toEqual(PROVIDER_OPTIONS);
    expect(filterProviderOptions("", EMAIL_PROVIDER_OPTIONS)).toEqual(EMAIL_PROVIDER_OPTIONS);
  });

  it("matches the name, whatever the case", () => {
    expect(names("post")).toEqual(["Postmark"]);
    expect(names("SENDGRID")).toEqual(["SendGrid"]);
  });

  it("matches the words people know a provider by", () => {
    expect(names("aws")).toEqual(["Amazon SES"]);
    expect(names("twilio")).toEqual(["SendGrid", "Twilio"]);
    expect(names("sms")).toEqual(["Twilio"]);
    expect(names("relay")).toEqual(["Teneo", "SMTP server"]);
  });

  it("every word of the query has to match", () => {
    expect(names("amazon ses")).toEqual(["Amazon SES"]);
    expect(names("amazon postmark")).toEqual([]);
  });
});

describe("ProviderPicker", () => {
  const render = (props: Partial<Parameters<typeof ProviderPicker>[0]> = {}) =>
    renderToStaticMarkup(createElement(ProviderPicker, { onPick: () => {}, ...props }));

  it("shows a card for every provider, with its description", () => {
    const html = render();
    for (const option of PROVIDER_OPTIONS) {
      expect(html).toContain(`data-provider="${option.type}"`);
      expect(html).toContain(option.name);
    }
    expect(html.match(/<button/g)).toHaveLength(PROVIDER_OPTIONS.length);
  });

  it("puts a heading over each channel, and none when there is only one", () => {
    const html = render();
    expect(html.match(/<h4/g)).toHaveLength(2);
    expect(html.indexOf(">Email</h4>")).toBeGreaterThan(-1);
    expect(html.indexOf(">SMS</h4>")).toBeGreaterThan(html.indexOf(">Email</h4>"));
    // Twilio's card is under SMS.
    expect(html.indexOf('data-provider="TWILIO"')).toBeGreaterThan(html.indexOf(">SMS</h4>"));
    expect(render({ options: EMAIL_PROVIDER_OPTIONS })).not.toContain("<h4");
  });

  it("has a search field only when asked for one", () => {
    expect(render()).not.toContain('type="search"');
    expect(render({ search: true })).toContain('type="search"');
  });

  it("scrolls the grid itself only when asked: in a dialog the search stays put above a long catalog", () => {
    expect(render()).not.toContain("overflow-y-auto");
    expect(render({ scroll: true })).toMatch(/<div class="[^"]*max-h-[^"]*overflow-y-auto/);
  });

  it("a long catalog still renders every card", () => {
    const many = Array.from({ length: 50 }, (_, i) => ({
      ...EMAIL_PROVIDER_OPTIONS[0],
      type: `P${i}` as (typeof EMAIL_PROVIDER_OPTIONS)[number]["type"],
      name: `Provider ${i}`,
    }));
    expect(render({ options: many, scroll: true }).match(/<button/g)).toHaveLength(50);
  });

  it("marks the current choice", () => {
    const html = render({ selected: "POSTMARK" });
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  });
});

describe("the providers page with no providers", () => {
  const html = renderToStaticMarkup(
    createElement(ProvidersView, {
      emailProviders: [],
      onAddEmailProvider: () => {},
      onEditEmailProvider: () => {},
      onDeleteEmailProvider: () => {},
    }),
  );

  it("offers the providers themselves instead of an empty card", () => {
    expect(html).toContain("Connect your first provider");
    for (const option of PROVIDER_OPTIONS) expect(html).toContain(option.name);
  });
});

describe("the providers page by channel", () => {
  const provider = (id: number, type: string, channel: "email" | "sms") =>
    ({ id, name: `P${id}`, type, channel, config: {}, secretsSet: [], isActive: true, createdAt: new Date(), updatedAt: new Date() }) as PublicEmailProvider;
  const render = (emailProviders: PublicEmailProvider[]) =>
    renderToStaticMarkup(
      createElement(ProvidersView, {
        emailProviders,
        onAddEmailProvider: () => {},
        onEditEmailProvider: () => {},
        onDeleteEmailProvider: () => {},
      }),
    );

  it("groups the cards under Email and SMS once both exist", () => {
    const html = render([provider(1, "TWILIO", "sms"), provider(2, "RESEND", "email")]);
    expect(html.match(/<h2/g)).toHaveLength(2);
    const email = html.indexOf(">Email</h2>");
    const sms = html.indexOf(">SMS</h2>");
    expect(email).toBeGreaterThan(-1);
    expect(sms).toBeGreaterThan(email);
    expect(html.indexOf("P2")).toBeLessThan(sms);
    expect(html.indexOf("P1")).toBeGreaterThan(sms);
    // The type is shown by the provider's name, not its code.
    expect(html).toContain("Twilio");
  });

  it("an account with one channel sees no headings", () => {
    expect(render([provider(2, "RESEND", "email")])).not.toContain("<h2");
  });
});
