// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import { ForbiddenError, NotFoundError, UnauthorizedError } from "@senlo/core";
import type { SenloHost } from "../host";
import { loadContactPage, loadEditorPage, loadEventsPage, loadSegmentPage, loadTriggerPage, loadWorkflowPage } from "../loaders";

const { NotFoundSignal } = vi.hoisted(() => ({ NotFoundSignal: class NotFoundSignal extends Error {} }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFoundSignal("NEXT_NOT_FOUND");
  },
}));

function fakeHost(services: Record<string, unknown>, overrides: Partial<SenloHost> = {}): SenloHost {
  return {
    getServices: () => services as never,
    requireUserId: async () => "u1",
    currentUserId: async () => "u1",
    getConfig: () => ({ appUrl: "https://app.example", defaultFromEmail: "hi@example.com" }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    rateLimit: {} as never,
    ...overrides,
  };
}

const editorData = {
  template: { projectId: 7, name: "Welcome", subject: "Hi", locale: "en", preheader: "p" },
  project: { id: 7, name: "Shop", providerId: 2 },
  campaign: null,
  design: { rows: [] },
  html: null,
  mergeTags: [{ value: "{{name}}" }],
  baseUrl: "https://mail.example",
};
const editorPage = (id: string, campaignId?: string) => ({
  params: Promise.resolve({ id }),
  searchParams: Promise.resolve(campaignId === undefined ? {} : { campaignId }),
});

describe("loadEditorPage", () => {
  it("loads the editor data as the user and maps it to the screen's props", async () => {
    const loadEditorData = vi.fn(async () => editorData);
    const props = await loadEditorPage(fakeHost({ template: { loadEditorData } }), editorPage("12", "5"));
    expect(loadEditorData).toHaveBeenCalledWith("u1", 12, 5);
    expect(props).toEqual({
      initialDesign: editorData.design,
      html: null,
      templateId: 12,
      projectId: 7,
      campaignId: 5,
      baseUrl: "https://mail.example",
      sendingSetup: "ready",
      previewData: { workspaceName: "Shop" },
      templateName: "Welcome",
      templateSubject: "Hi",
      templateLocale: "en",
      templatePreheader: "p",
      mergeTags: editorData.mergeTags,
    });
  });

  it("passes an HTML template's code, so the page opens the HTML editor", async () => {
    const loadEditorData = vi.fn(async () => ({ ...editorData, html: "<p>Hi {{name}}</p>" }));
    const props = await loadEditorPage(fakeHost({ template: { loadEditorData } }), editorPage("12"));
    expect(props.html).toBe("<p>Hi {{name}}</p>");
  });

  it("tells the test send dialog what to fix when the workspace has no email provider", async () => {
    const noProvider = { ...editorData, project: { ...editorData.project, providerId: null } };
    const loadEditorData = vi.fn(async () => noProvider);

    const none = vi.fn(async () => []);
    const withNone = await loadEditorPage(
      fakeHost({ template: { loadEditorData }, emailProvider: { listForUser: none } }),
      editorPage("12"),
    );
    expect(none).toHaveBeenCalledWith("u1");
    expect(withNone.sendingSetup).toBe("no-providers");

    const some = vi.fn(async () => [{ id: 4 }]);
    const withSome = await loadEditorPage(
      fakeHost({ template: { loadEditorData }, emailProvider: { listForUser: some } }),
      editorPage("12"),
    );
    expect(withSome.sendingSetup).toBe("not-selected");
  });

  it("tells the test send dialog that the host's sandbox sends the test", async () => {
    const sandboxed = { ...editorData, project: { ...editorData.project, providerId: null }, testSandbox: true };
    const loadEditorData = vi.fn(async () => sandboxed);
    const props = await loadEditorPage(
      fakeHost({ template: { loadEditorData }, emailProvider: { listForUser: vi.fn(async () => []) } }),
      editorPage("12"),
    );
    expect(props.sendingSetup).toBe("sandbox");
  });

  it("does not list providers when the workspace has one", async () => {
    const listForUser = vi.fn();
    const loadEditorData = vi.fn(async () => editorData);
    await loadEditorPage(fakeHost({ template: { loadEditorData }, emailProvider: { listForUser } }), editorPage("12"));
    expect(listForUser).not.toHaveBeenCalled();
  });

  it("passes no campaign when the query has none", async () => {
    const loadEditorData = vi.fn(async () => editorData);
    await loadEditorPage(fakeHost({ template: { loadEditorData } }), editorPage("12"));
    expect(loadEditorData).toHaveBeenCalledWith("u1", 12, null);
  });

  it.each(["abc", "0", "-1", "1.5", ""])("is a 404 for the id %j without reading", async (id) => {
    const loadEditorData = vi.fn();
    await expect(
      loadEditorPage(fakeHost({ template: { loadEditorData } }), editorPage(id)),
    ).rejects.toBeInstanceOf(NotFoundSignal);
    expect(loadEditorData).not.toHaveBeenCalled();
  });

  it("is a 404 for a bad campaign id", async () => {
    await expect(
      loadEditorPage(fakeHost({ template: { loadEditorData: vi.fn() } }), editorPage("12", "x")),
    ).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it.each([
    ["not found", new NotFoundError("Template")],
    ["forbidden", new ForbiddenError("Template")],
  ])("is a 404 when the service says %s", async (_, error) => {
    const loadEditorData = vi.fn(async () => {
      throw error;
    });
    await expect(
      loadEditorPage(fakeHost({ template: { loadEditorData } }), editorPage("12")),
    ).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("is a 404 without a session", async () => {
    const host = fakeHost(
      { template: { loadEditorData: vi.fn() } },
      {
        requireUserId: async () => {
          throw new UnauthorizedError();
        },
      },
    );
    await expect(loadEditorPage(host, editorPage("12"))).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("rethrows a fault instead of hiding it behind a 404", async () => {
    const fault = new Error("connection refused");
    const loadEditorData = vi.fn(async () => {
      throw fault;
    });
    await expect(
      loadEditorPage(fakeHost({ template: { loadEditorData } }), editorPage("12")),
    ).rejects.toBe(fault);
  });
});

describe("loadTriggerPage", () => {
  const page = (triggerId: string) => ({ params: Promise.resolve({ id: "7", triggerId }) });

  it("loads the details and the endpoint from the host's config", async () => {
    const details = { campaign: { id: 4 } };
    const getDetails = vi.fn(async () => details);
    const props = await loadTriggerPage(fakeHost({ campaign: { getDetails } }), page("4"));
    expect(getDetails).toHaveBeenCalledWith("u1", 4);
    expect(props).toEqual({
      details,
      apiEndpointUrl: "https://app.example/api/triggered",
      defaultFromEmail: "hi@example.com",
    });
  });

  it("prefers the workspace's own default sender, none included, to the server's", async () => {
    for (const defaultFromEmail of ["hello@acme.com", null]) {
      const getDetails = vi.fn(async () => ({ campaign: { id: 4 }, defaultFromEmail }));
      const props = await loadTriggerPage(fakeHost({ campaign: { getDetails } }), page("4"));
      expect(props.defaultFromEmail).toBe(defaultFromEmail);
    }
  });

  it("is a 404 when the template is gone (null details)", async () => {
    const getDetails = vi.fn(async () => null);
    await expect(
      loadTriggerPage(fakeHost({ campaign: { getDetails } }), page("4")),
    ).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("is a 404 for a bad id", async () => {
    await expect(
      loadTriggerPage(fakeHost({ campaign: { getDetails: vi.fn() } }), page("x")),
    ).rejects.toBeInstanceOf(NotFoundSignal);
  });
});

describe("loadEventsPage", () => {
  it("gives the address events are sent to, and is a 404 for a bad workspace id", async () => {
    const page = (id: string) => ({ params: Promise.resolve({ id }) });
    expect(await loadEventsPage(fakeHost({}), page("7"))).toEqual({ eventsEndpoint: "https://app.example/api/events" });
    await expect(loadEventsPage(fakeHost({}), page("x"))).rejects.toBeInstanceOf(NotFoundSignal);
  });
});

describe("loadWorkflowPage", () => {
  const page = (workflowId: string) => ({ params: Promise.resolve({ id: "7", workflowId }) });

  const automationRuns = { testRunDefaults: vi.fn(async () => ({ email: "u1@example.com" })) };

  it("returns the graph and the address the test run dialog starts with", async () => {
    const graph = { workflow: { id: 9 }, nodes: [], edges: [] };
    const getGraph = vi.fn(async () => graph);
    expect(await loadWorkflowPage(fakeHost({ workflow: { getGraph }, automationRuns }), page("9"))).toEqual({
      ...graph,
      testEmail: "u1@example.com",
      eventsEndpoint: "https://app.example/api/events",
    });
    expect(getGraph).toHaveBeenCalledWith("u1", 9);
    expect(automationRuns.testRunDefaults).toHaveBeenCalledWith("u1", 9);
  });

  it("passes the tab the address names, and is a 404 for an unknown tab", async () => {
    const graph = { workflow: { id: 9 }, nodes: [], edges: [] };
    const getGraph = vi.fn(async () => graph);
    const host = fakeHost({ workflow: { getGraph }, automationRuns });
    const withTab = (tab: string) => ({ params: Promise.resolve({ id: "7", workflowId: "9", tab }) });
    expect(await loadWorkflowPage(host, withTab("runs"))).toMatchObject({ initialTab: "runs" });
    expect(await loadWorkflowPage(host, withTab("connect"))).toMatchObject({ initialTab: "connect" });
    expect(await loadWorkflowPage(host, page("9"))).not.toHaveProperty("initialTab");
    await expect(loadWorkflowPage(host, withTab("billing"))).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("is a 404 for a foreign workflow and rethrows a fault", async () => {
    const foreign = vi.fn(async () => {
      throw new NotFoundError("Workflow");
    });
    await expect(
      loadWorkflowPage(fakeHost({ workflow: { getGraph: foreign }, automationRuns }), page("9")),
    ).rejects.toBeInstanceOf(NotFoundSignal);

    const fault = new Error("db down");
    const broken = vi.fn(async () => {
      throw fault;
    });
    await expect(
      loadWorkflowPage(fakeHost({ workflow: { getGraph: broken }, automationRuns }), page("9")),
    ).rejects.toBe(fault);
  });
});

describe("loadContactPage", () => {
  const page = (id: string, contactId: string) => ({ params: Promise.resolve({ id, contactId }) });
  const get = vi.fn(async () => ({ contact: { id: 5, projectId: 7 }, block: null }));

  it("reads the contact as the user", async () => {
    expect(await loadContactPage(fakeHost({ contact: { get } }), page("7", "5"))).toEqual({
      details: { contact: { id: 5, projectId: 7 }, block: null },
    });
    expect(get).toHaveBeenCalledWith("u1", 5);
  });

  it("is a 404 for a bad id, a missing contact and one of another workspace", async () => {
    await expect(loadContactPage(fakeHost({ contact: { get } }), page("7", "x"))).rejects.toBeInstanceOf(NotFoundSignal);
    await expect(loadContactPage(fakeHost({ contact: { get } }), page("8", "5"))).rejects.toBeInstanceOf(NotFoundSignal);
    const missing = vi.fn(async () => {
      throw new NotFoundError("Contact");
    });
    await expect(loadContactPage(fakeHost({ contact: { get: missing } }), page("7", "6"))).rejects.toBeInstanceOf(NotFoundSignal);
  });
});

describe("loadSegmentPage", () => {
  const page = (id: string, segmentId: string) => ({ params: Promise.resolve({ id, segmentId }) });
  const get = vi.fn(async () => ({ id: 5, projectId: 7 }));

  it("reads the segment as the user, and is a 404 in another workspace", async () => {
    expect(await loadSegmentPage(fakeHost({ segment: { get } }), page("7", "5"))).toEqual({ segment: { id: 5, projectId: 7 } });
    expect(get).toHaveBeenCalledWith("u1", 5);
    await expect(loadSegmentPage(fakeHost({ segment: { get } }), page("8", "5"))).rejects.toBeInstanceOf(NotFoundSignal);
  });
});
