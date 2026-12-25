// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AutomationEventInfo, PublicIntegration, WorkflowStatus } from "@senlo/core";
import { ConnectTab, connectedProviders, eventServices, serviceNames, type ServiceOfEvent } from "@senlo/features";

const integration = (provider: "stripe" | "paddle", over: Partial<PublicIntegration> = {}) =>
  ({ id: 1, provider, status: "active", lastEventAt: null, lastError: null, customerImport: null, createdAt: new Date(), ...over }) as PublicIntegration;

describe("eventServices", () => {
  it("finds the connected service that sends the event", () => {
    expect(eventServices("payment_failed", [integration("paddle")])?.connected?.name).toBe("Paddle");
    expect(eventServices("payment_failed", [])).toMatchObject({ connected: null });
    expect(serviceNames(eventServices("payment_failed", [])!.available)).toBe("Stripe or Paddle");
  });

  it("does not take a service for one that sends an event it does not have", () => {
    const services = eventServices("trial_ending", [integration("paddle")])!;
    expect(services.connected).toBeNull();
    expect(serviceNames(services.available)).toBe("Stripe");
  });

  it("counts a failing service as connected, one without a usable key not", () => {
    expect(eventServices("payment_failed", [integration("stripe", { status: "error" })])?.connected).not.toBeNull();
    expect(eventServices("payment_failed", [integration("stripe", { status: "pending" })])?.connected).toBeNull();
    expect(eventServices("payment_failed", [integration("stripe", { configUnreadable: true })])?.connected).toBeNull();
  });

  it("counts only the trigger's own service", () => {
    expect(eventServices("payment_failed", [integration("stripe"), integration("paddle")], "paddle")?.connected?.name).toBe("Paddle");
    const services = eventServices("payment_failed", [integration("stripe")], "paddle")!;
    expect(services.connected).toBeNull();
    expect(serviceNames(services.available)).toBe("Paddle");
  });

  it("lists the connected services for the trigger panel, without one that has no usable key", () => {
    expect(connectedProviders([integration("stripe", { status: "error" }), integration("paddle", { status: "pending" })])).toEqual(["stripe"]);
    expect(connectedProviders(undefined)).toBeUndefined();
  });

  it("says nothing of other events, nor before the list is loaded", () => {
    expect(eventServices("signed_up", [integration("stripe")])).toBeNull();
    expect(eventServices("payment_failed", undefined)).toBeNull();
  });
});

describe("ConnectTab", () => {
  const event = { name: "payment_failed", roles: ["trigger"], system: false, fields: ["amount"], lastSeenAt: null } as unknown as AutomationEventInfo;
  const render = (integrations: PublicIntegration[], name = "payment_failed", status: WorkflowStatus = "ACTIVE", provider?: "stripe" | "paddle") => {
    const serviceOf: ServiceOfEvent = (e) => {
      const services = eventServices(e.name, integrations, e.provider);
      return services && { ...services, connect: "CONNECT-BUTTONS" };
    };
    return renderToStaticMarkup(
      createElement(ConnectTab, {
        automationName: "Dunning",
        status,
        events: [{ ...event, name, provider }],
        isLoading: false,
        endpoint: "https://senlo.test/api/events",
        runsStarted: 0,
        hasUnsavedEvents: false,
        apiKeyLink: "API-KEY",
        onOpenRuns: () => {},
        serviceOf,
      }),
    );
  };

  it("shows no code for an event a connected service sends", () => {
    const html = render([integration("stripe")]);
    expect(html).toContain("Stripe sends this event by itself");
    expect(html).toContain("nothing left to do");
    expect(html).not.toContain("curl");
    expect(html).not.toContain("API-KEY");
  });

  it("offers to connect a service before the code", () => {
    const html = render([]);
    expect(html.indexOf("CONNECT-BUTTONS")).toBeGreaterThan(0);
    expect(html.indexOf("CONNECT-BUTTONS")).toBeLessThan(html.indexOf("Or send it from your own app"));
    expect(html).toContain("curl");
  });

  it("shows no code for a trigger of a service, connected or not: the app cannot start it", () => {
    const paddle = (integrations: PublicIntegration[]) => render(integrations, "payment_failed", "ACTIVE", "paddle");
    expect(paddle([integration("paddle")])).toContain("Paddle sends this event by itself");
    const html = paddle([integration("stripe")]);
    expect(html).toContain("CONNECT-BUTTONS");
    expect(html).toContain("Connect Paddle, and");
    expect(html).not.toContain("curl");
    expect(html).not.toContain("API-KEY");
    expect(html).not.toContain("Stripe");
  });

  it("stays as it was for an event only the app sends", () => {
    const html = render([integration("stripe")], "signed_up");
    expect(html).toContain("starts when your app sends this event");
    expect(html).toContain("curl");
    expect(html).not.toContain("CONNECT-BUTTONS");
  });
});
