// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import { FormValidationError, NotFoundError, UnauthorizedError, ValidationError } from "@senlo/core";
import { SENLO_ACTION_METHODS, createClientActions } from "@senlo/features";
import { dispatchPublicAction, dispatchSenloAction } from "../actions";
import type { SenloHost } from "../host";
import type { SenloRateLimit } from "../rate-limit";

afterEach(() => vi.restoreAllMocks());

function fakeHost(services: Record<string, unknown> = {}, overrides: Partial<SenloHost> = {}) {
  const onMutated = vi.fn();
  const rateLimit = { limitAction: vi.fn(async () => {}) } as unknown as SenloRateLimit;
  const host: SenloHost = {
    getServices: () => services as never,
    requireUserId: async () => "u1",
    currentUserId: async () => "u1",
    getConfig: () => ({ appUrl: "http://localhost:3000", defaultFromEmail: "hello@senlo.io" }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    rateLimit,
    onMutated,
    ...overrides,
  };
  return { host, onMutated, rateLimit };
}

const signedOut = {
  requireUserId: async () => {
    throw new UnauthorizedError();
  },
  currentUserId: async () => null,
};

const allNames = Object.entries(SENLO_ACTION_METHODS).flatMap(([group, methods]) =>
  methods.map((method) => `${group}.${method}`),
);

describe("dispatchSenloAction", () => {
  it("takes sample values for a template only as an object", async () => {
    const template = { preview: vi.fn(async () => ({})), sendToMe: vi.fn(async () => ({ to: "u@x.io", viaSandbox: false })) };
    const { host, onMutated } = fakeHost({ template });
    const sample = { event: { plan: "Pro" } };
    await dispatchSenloAction(host, "templates.preview", ["7", sample]);
    expect(template.preview).toHaveBeenLastCalledWith("u1", 7, sample);
    for (const other of [undefined, null, "x", ["x"]]) {
      await dispatchSenloAction(host, "templates.preview", [7, other]);
      expect(template.preview).toHaveBeenLastCalledWith("u1", 7, undefined);
    }
    expect(await dispatchSenloAction(host, "templates.sendToMe", ["7", sample])).toMatchObject({ success: true, data: { to: "u@x.io" } });
    expect(template.sendToMe).toHaveBeenCalledWith("u1", 7, sample);
    expect(onMutated).not.toHaveBeenCalled();
  });

  it("adds the lifecycle plan as a form: the fields' errors stay, a success refreshes", async () => {
    const lifecyclePlan = {
      get: vi.fn(async () => ({ items: [], hidden: false, productName: "" })),
      hide: vi.fn(async () => {}),
      install: vi.fn(async (_userId: string, _projectId: number, values: { items: string[] }) => {
        if (values.items.length === 0) throw FormValidationError.field("items", "Choose at least one automation");
        return { added: values.items };
      }),
    };
    const { host, onMutated } = fakeHost({ lifecyclePlan });
    expect(await dispatchSenloAction(host, "lifecyclePlan.get", ["7"])).toMatchObject({ success: true });
    expect(await dispatchSenloAction(host, "lifecyclePlan.install", [7, { items: [] }])).toEqual({
      error: { formErrors: [], fieldErrors: { items: ["Choose at least one automation"] } },
    });
    expect(onMutated).not.toHaveBeenCalled();
    expect(await dispatchSenloAction(host, "lifecyclePlan.install", ["7", { items: ["dunning"] }])).toMatchObject({
      data: { added: ["dunning"] },
    });
    expect(lifecyclePlan.install).toHaveBeenLastCalledWith("u1", 7, { items: ["dunning"] });
    expect(onMutated).toHaveBeenCalledWith("lifecyclePlan.install");
    expect(await dispatchSenloAction(host, "lifecyclePlan.hide", ["7"])).toMatchObject({ success: true });
    expect(lifecyclePlan.hide).toHaveBeenCalledWith("u1", 7);
  });

  it("has a handler for every SenloActions method, and each checks the session", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { host } = fakeHost({}, signedOut);

    for (const name of allNames) {
      const result = (await dispatchSenloAction(host, name, [1, {}, {}])) as Record<string, unknown>;
      // A form action reports under `general`, any other under `error.code`.
      const text = JSON.stringify(result);
      expect(text, name).not.toContain("Unknown action");
      expect(result.success, name).not.toBe(true);
    }
  });

  it("refuses an unknown name, a prototype key and arguments that are not a list", async () => {
    const { host } = fakeHost();
    for (const [name, args] of [
      ["templates.nope", []],
      ["__proto__", []],
      ["constructor", []],
      ["templates.list", "7"],
      [42, []],
    ] as const) {
      expect(await dispatchSenloAction(host, name, args)).toMatchObject({
        success: false,
        error: { code: "VALIDATION_ERROR", message: "Unknown action" },
      });
    }
  });

  it("calls the service as the signed-in user and returns its data", async () => {
    const create = vi.fn(async () => ({ id: 3, name: "Welcome" }));
    const { host } = fakeHost({ template: { create } });

    const result = await dispatchSenloAction(host, "templates.create", ["7", { name: "Welcome" }]);

    expect(result).toEqual({ success: true, data: { id: 3, name: "Welcome" } });
    expect(create).toHaveBeenCalledWith("u1", 7, { name: "Welcome" });
  });

  it("keeps a form error's fields", async () => {
    const create = vi.fn(async () => {
      throw FormValidationError.field("name", "Required");
    });
    const { host } = fakeHost({ project: { create } });

    expect(await dispatchSenloAction(host, "workspaces.create", [{}])).toEqual({
      error: { formErrors: [], fieldErrors: { name: ["Required"] } },
    });
  });

  it("refreshes after a successful change only", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const services = {
      template: { listProjectTemplates: vi.fn(async () => []), delete: vi.fn(async () => {}) },
      workflow: { saveGraph: vi.fn(async () => {}), delete: vi.fn(async () => { throw new NotFoundError("Workflow"); }) },
    };
    const { host, onMutated } = fakeHost(services);

    await dispatchSenloAction(host, "templates.list", [1]);
    expect(onMutated).not.toHaveBeenCalled();

    await dispatchSenloAction(host, "templates.delete", [1, 2]);
    expect(onMutated).toHaveBeenCalledWith("templates.delete");

    onMutated.mockClear();
    await dispatchSenloAction(host, "workflows.delete", [9]);
    await dispatchSenloAction(host, "workflows.saveGraph", [9, { nodes: [], edges: [] }]);
    expect(onMutated).not.toHaveBeenCalled();
  });

  it("changes events by workspace and name, and never refreshes the page: the automation editor may have unsaved steps", async () => {
    const eventRegistry = { create: vi.fn(async () => ({ name: "paid" })), update: vi.fn(async () => ({ name: "paid" })), delete: vi.fn(async () => {}) };
    const { host, onMutated } = fakeHost({ eventRegistry });

    expect(await dispatchSenloAction(host, "events.update", ["7", "paid", { description: "Money" }])).toEqual({
      success: true,
      data: { name: "paid" },
    });
    expect(eventRegistry.update).toHaveBeenCalledWith("u1", 7, "paid", { description: "Money" });
    await dispatchSenloAction(host, "events.delete", [7, "paid"]);
    expect(eventRegistry.delete).toHaveBeenCalledWith("u1", 7, "paid");
    await dispatchSenloAction(host, "events.create", [7, { name: "paid" }]);
    expect(eventRegistry.create).toHaveBeenCalledWith("u1", 7, { name: "paid" });
    expect(onMutated).not.toHaveBeenCalled();
  });

  it("connects a service as a form, with the refused key's message next to its field", async () => {
    const integrations = {
      connect: vi.fn(async () => {
        throw FormValidationError.field("apiKey", "Stripe does not accept this key.");
      }),
      disconnect: vi.fn(async () => ({ webhookRemoved: false })),
      startImport: vi.fn(async () => ({ id: 42 })),
    };
    const { host, onMutated } = fakeHost({ integrations });
    expect(await dispatchSenloAction(host, "integrations.connect", ["7", "stripe", { apiKey: "rk" }])).toEqual({
      error: { formErrors: [], fieldErrors: { apiKey: ["Stripe does not accept this key."] } },
    });
    expect(integrations.connect).toHaveBeenCalledWith("u1", 7, "stripe", { apiKey: "rk" });
    expect(await dispatchSenloAction(host, "integrations.disconnect", [7, "stripe"])).toEqual({
      success: true,
      data: { webhookRemoved: false },
    });
    expect(await dispatchSenloAction(host, "integrations.import", [7, "stripe"])).toEqual({ success: true, data: { id: 42 } });
    expect(integrations.startImport).toHaveBeenCalledWith("u1", 7, "stripe");
    expect(onMutated).not.toHaveBeenCalled();
  });

  it("keeps the editor's result shapes", async () => {
    const saveFromEditor = vi.fn(async () => {
      throw new Error("relation \"templates\" does not exist");
    });
    const { host } = fakeHost({ template: { saveFromEditor } });

    expect(await dispatchSenloAction(host, "editor.save", [1, { rows: [] }, "<p/>"])).toEqual({
      success: false,
      error: "Could not save the template. Please try again.",
    });

    const out = fakeHost({}, signedOut);
    expect(await dispatchSenloAction(out.host, "editor.listSavedRows", [])).toEqual([]);
  });
  it("lists and imports Mandrill templates; only the import refreshes the pages", async () => {
    const listMandrill = vi.fn(async () => [{ slug: "reset" }]);
    const importMandrill = vi.fn(async () => ({ imported: [], skipped: [] }));
    const { host, onMutated } = fakeHost({ templateImport: { listMandrill, importMandrill } });

    expect(await dispatchSenloAction(host, "templates.mandrillList", [4, "md-key"])).toEqual({ success: true, data: [{ slug: "reset" }] });
    expect(listMandrill).toHaveBeenCalledWith("u1", 4, "md-key");
    expect(onMutated).not.toHaveBeenCalled();

    await dispatchSenloAction(host, "templates.mandrillImport", [4, "md-key", ["reset"]]);
    expect(importMandrill).toHaveBeenCalledWith("u1", 4, "md-key", ["reset"], { createTriggers: true, importRejects: false });
    await dispatchSenloAction(host, "templates.mandrillImport", [4, "md-key", ["reset"], { createTriggers: false, importRejects: true }]);
    expect(importMandrill).toHaveBeenLastCalledWith("u1", 4, "md-key", ["reset"], { createTriggers: false, importRejects: true });
    expect(onMutated).toHaveBeenCalledWith("templates.mandrillImport");

    listMandrill.mockRejectedValueOnce(new ValidationError("Mandrill did not accept this API key."));
    const refused = await dispatchSenloAction(host, "templates.mandrillList", [4, "md-key"]);
    expect(refused).toMatchObject({ success: false, error: { message: "Mandrill did not accept this API key." } });
  });

  it("saves an HTML template and refreshes the pages; a typed error reaches the user, anything else does not", async () => {
    const saveHtml = vi.fn(async () => ({}));
    const { host, onMutated } = fakeHost({ template: { saveHtml } });
    const meta = { name: "Reset", subject: "Reset it", preheader: null };
    expect(await dispatchSenloAction(host, "editor.saveHtml", [3, "<p>Hi</p>", meta])).toEqual({ success: true });
    expect(saveHtml).toHaveBeenCalledWith("u1", 3, { html: "<p>Hi</p>", ...meta });
    expect(onMutated).toHaveBeenCalledWith("editor.saveHtml");

    saveHtml.mockRejectedValueOnce(new ValidationError("This template is built in the visual editor."));
    expect(await dispatchSenloAction(host, "editor.saveHtml", [3, "<p>Hi</p>", meta])).toEqual({
      success: false,
      error: "This template is built in the visual editor.",
    });
    saveHtml.mockRejectedValueOnce(new Error("db down"));
    expect(await dispatchSenloAction(host, "editor.saveHtml", [3, "<p>Hi</p>", meta])).toEqual({
      success: false,
      error: "Could not save the template. Please try again.",
    });
  });

  it("sends a test of the HTML editor's code as it is", async () => {
    const sendTest = vi.fn(async () => ({ messageId: "m" }));
    const { host, onMutated } = fakeHost({ template: { sendTest } });
    expect(await dispatchSenloAction(host, "editor.sendTestHtml", [3, "a@b.co", "me@x.co", "<p>Hi</p>", "Subj"])).toEqual({ success: true });
    expect(sendTest).toHaveBeenCalledWith("u1", 3, { to: "a@b.co", from: "me@x.co", html: "<p>Hi</p>", subject: "Subj" });
    expect(onMutated).not.toHaveBeenCalled();
  });

  it("lists and loads template versions for the editor, hiding failures behind a message", async () => {
    const summary = { id: 5, templateId: 1, version: 2, subject: "S", preheader: null, source: "editor", author: null, createdAt: new Date() };
    const listVersions = vi.fn(async () => [summary]);
    const getVersion = vi.fn(async () => ({ ...summary, design: { rows: [] } }));
    const { host, onMutated } = fakeHost({ template: { listVersions, getVersion } });

    expect(await dispatchSenloAction(host, "editor.listVersions", [1])).toEqual({ success: true, data: [summary] });
    expect(listVersions).toHaveBeenCalledWith("u1", 1);
    expect(await dispatchSenloAction(host, "editor.getVersion", [1, 5])).toEqual({
      success: true,
      data: { ...summary, design: { rows: [] } },
    });
    expect(getVersion).toHaveBeenCalledWith("u1", 1, 5);
    // Reading history changes nothing.
    expect(onMutated).not.toHaveBeenCalled();

    expect(await dispatchSenloAction(host, "editor.getVersion", [1, "x"])).toEqual({
      success: false,
      error: "Could not load this version.",
    });
    getVersion.mockRejectedValueOnce(new NotFoundError("Template version", 9));
    expect(await dispatchSenloAction(host, "editor.getVersion", [1, 9])).toEqual({
      success: false,
      error: "Could not load this version.",
    });
    const out = fakeHost({ template: { listVersions } }, signedOut);
    expect(await dispatchSenloAction(out.host, "editor.listVersions", [1])).toEqual({
      success: false,
      error: "Could not load the history.",
    });
  });
});

describe("dispatchPublicAction", () => {
  const unsubscribe = (result: unknown) =>
    fakeHost({ unsubscribe: { process: vi.fn(async () => result) } }, signedOut);

  it("needs no session and is limited per link", async () => {
    const { host, rateLimit } = unsubscribe({ ok: true });
    expect(await dispatchPublicAction(host, "unsubscribe.process", ["tok"])).toEqual({ success: true, data: {} });
    expect(rateLimit.limitAction).toHaveBeenCalledWith("unsubscribe", "token:tok");
  });

  it("maps the outcomes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await dispatchPublicAction(unsubscribe({ ok: false, reason: "confirm_email" }).host, "unsubscribe.process", ["t"]))
      .toEqual({ success: true, data: { needsEmail: true } });
    expect(await dispatchPublicAction(unsubscribe({ ok: false, reason: "invalid" }).host, "unsubscribe.process", ["t"]))
      .toMatchObject({ success: false, error: { code: "VALIDATION_ERROR" } });
    expect(
      await dispatchPublicAction(unsubscribe({ ok: false, reason: "not_found" }).host, "unsubscribe.process", ["t", "a@b.c"]),
    ).toMatchObject({ success: false, error: { code: "NOT_FOUND", message: "That address does not match this link." } });
  });

  it("does not reach the signed-in actions", async () => {
    const { host } = fakeHost();
    expect(await dispatchPublicAction(host, "templates.list", [1])).toMatchObject({
      error: { message: "Unknown action" },
    });
  });
});

describe("createClientActions", () => {
  it("sends every method as group.method with its arguments", async () => {
    const call = vi.fn(async () => ({ success: true, data: null }));
    const actions = createClientActions(call);

    await actions.templates.delete(1, 2);
    await actions.dashboard.get(7, { days: 7, eventLimit: 10 });

    expect(call).toHaveBeenCalledWith("templates.delete", [1, 2]);
    expect(call).toHaveBeenCalledWith("dashboard.get", [7, { days: 7, eventLimit: 10 }]);
    for (const name of allNames) {
      const [group, method] = name.split(".");
      expect(typeof (actions as unknown as Record<string, Record<string, unknown>>)[group][method], name).toBe("function");
    }
  });
});
