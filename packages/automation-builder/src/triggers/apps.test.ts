// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { appsToOffer, firstExternalStep } from "./apps";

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
