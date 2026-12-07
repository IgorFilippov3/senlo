// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  EMAIL_PROVIDER_OPTIONS,
  ProviderPicker,
  ProvidersView,
  emailProviderOption,
  filterProviderOptions,
} from "@senlo/features";

const names = (query: string) => filterProviderOptions(query).map((option) => option.name);

describe("the provider catalog", () => {
  it("every provider has a one-line description and a type of its own", () => {
    for (const option of EMAIL_PROVIDER_OPTIONS) {
      expect(option.description.length).toBeGreaterThan(10);
      expect(option.description.length).toBeLessThanOrEqual(60);
    }
    const types = EMAIL_PROVIDER_OPTIONS.map((option) => option.type);
    expect(new Set(types).size).toBe(types.length);
  });

  it("says which providers report delivery events: the ones Senlo has a webhook route for", () => {
    const withEvents = EMAIL_PROVIDER_OPTIONS.filter((option) => option.events).map((option) => option.type);
    expect(withEvents.sort()).toEqual(["GROUNDMAIL", "MAILJET", "POSTMARK", "RESEND", "SENDGRID", "SES"]);
  });

  it("finds an option by type, and nothing for a type that is not offered", () => {
    expect(emailProviderOption("SES")?.name).toBe("Amazon SES");
    expect(emailProviderOption("MAILGUN")).toBeUndefined();
  });
});

describe("filterProviderOptions", () => {
  it("an empty or blank query matches everything, in catalog order", () => {
    expect(filterProviderOptions("")).toEqual(EMAIL_PROVIDER_OPTIONS);
    expect(filterProviderOptions("   ")).toEqual(EMAIL_PROVIDER_OPTIONS);
  });

  it("matches the name, whatever the case", () => {
    expect(names("post")).toEqual(["Postmark"]);
    expect(names("SENDGRID")).toEqual(["SendGrid"]);
  });

  it("matches the words people know a provider by", () => {
    expect(names("aws")).toEqual(["Amazon SES"]);
    expect(names("twilio")).toEqual(["SendGrid"]);
    expect(names("relay")).toEqual(["SMTP server"]);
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
    for (const option of EMAIL_PROVIDER_OPTIONS) {
      expect(html).toContain(`data-provider="${option.type}"`);
      expect(html).toContain(option.name);
    }
    expect(html.match(/<button/g)).toHaveLength(EMAIL_PROVIDER_OPTIONS.length);
  });

  it("has a search field only when asked for one", () => {
    expect(render()).not.toContain('type="search"');
    expect(render({ search: true })).toContain('type="search"');
  });

  it("scrolls the grid itself only when asked: in a dialog the search stays put above a long catalog", () => {
    expect(render()).not.toContain("overflow-y-auto");
    expect(render({ scroll: true })).toMatch(/<ul class="[^"]*max-h-[^"]*overflow-y-auto/);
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
    expect(html).toContain("Connect your email provider");
    for (const option of EMAIL_PROVIDER_OPTIONS) expect(html).toContain(option.name);
  });
});
