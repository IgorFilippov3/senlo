// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { CreateSegmentSchema, type ConditionGroup } from "@senlo/core";
import { SEGMENT_STARTERS, segmentRulesText } from "@senlo/features";

describe("segmentRulesText", () => {
  it("says the rules in one sentence", () => {
    const rules: ConditionGroup = {
      op: "and",
      rules: [
        { source: "contact", path: "billing_status", operator: "eq", value: "active" },
        { source: "history", event: "logged_in", did: false, withinDays: 14 },
        {
          op: "or",
          rules: [
            { source: "history", event: "project_created", did: true, times: 3 },
            { source: "contact", path: "company", operator: "exists" },
          ],
        },
      ],
    };
    expect(segmentRulesText(rules)).toBe(
      "billing_status is active and did not do logged_in in the last 14 days and (did project_created at least 3 times or company is set)",
    );
  });

  it("counts one as one, and needs no brackets around a single rule", () => {
    const rules: ConditionGroup = { op: "or", rules: [{ op: "and", rules: [{ source: "history", event: "x", did: true, withinDays: 1 }] }] };
    expect(segmentRulesText(rules)).toBe("did x in the last 1 day");
  });
});

it("every ready-made segment can be saved as it is", () => {
  for (const starter of SEGMENT_STARTERS) expect(CreateSegmentSchema.safeParse(starter).success, starter.name).toBe(true);
});
