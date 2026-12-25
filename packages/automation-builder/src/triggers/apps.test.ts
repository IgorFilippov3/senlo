// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { INTEGRATION_PROVIDERS } from "@senlo/core";
import { appsBySection, appsToOffer, firstExternalStep } from "./apps";

describe("choosing an external app", () => {
  it("offers every app while none is connected", () => {
    expect(firstExternalStep([])).toEqual({ at: "apps", all: false });
    expect(appsToOffer([], false)).toEqual(["stripe", "paddle"]);
  });

  it("goes to the events of the only connected app, the others are there when asked for", () => {
    expect(firstExternalStep(["paddle"])).toEqual({ at: "events", app: "paddle", chosen: false });
    expect(appsToOffer(["paddle"], false)).toEqual(["paddle"]);
    expect(appsToOffer(["paddle"], true)).toEqual(["stripe", "paddle"]);
  });

  it("asks which one when both are connected", () => {
    expect(firstExternalStep(["paddle", "stripe"])).toEqual({ at: "apps", all: false });
    expect(appsToOffer(["paddle", "stripe"], false)).toEqual(["stripe", "paddle"]);
  });
});

describe("the sections of the list", () => {
  it("have every app once, in its order", () => {
    expect(appsBySection(INTEGRATION_PROVIDERS)).toEqual([{ section: "Payments", apps: ["stripe", "paddle"] }]);
    expect(appsBySection(INTEGRATION_PROVIDERS).flatMap((s) => s.apps).sort()).toEqual([...INTEGRATION_PROVIDERS].sort());
  });

  it("leave out one without apps", () => {
    expect(appsBySection([])).toEqual([]);
  });
});
