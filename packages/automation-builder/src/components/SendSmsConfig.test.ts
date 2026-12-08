// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { smsSize } from "@senlo/core";
import { smsCounter, smsEncodingNote } from "./SendSmsConfig";

describe("the SMS step's counter", () => {
  it("shows what the text takes of what its parts hold", () => {
    expect(smsCounter(smsSize(""))).toBe("0 / 160 · 1 SMS");
    expect(smsCounter(smsSize("Hello"))).toBe("5 / 160 · 1 SMS");
    expect(smsCounter(smsSize("a".repeat(161)))).toBe("161 / 306 · 2 SMS");
    expect(smsCounter(smsSize("Привет"))).toBe("6 / 70 · 1 SMS");
    expect(smsCounter(smsSize("ы".repeat(71)))).toBe("71 / 134 · 2 SMS");
  });

  it("says nothing about the encoding while the text is in the GSM alphabet", () => {
    expect(smsEncodingNote(smsSize("Grüße, señor! [ok] €5"))).toBeNull();
  });

  it("names the characters that turned the message into Unicode, and what it costs", () => {
    expect(smsEncodingNote(smsSize("It’s here"))).toBe(
      "Sent as Unicode because of ’: a part holds 70 characters instead of 160.",
    );
    expect(smsEncodingNote(smsSize("ы".repeat(71)))).toBe(
      "Sent as Unicode because of ы: a part holds 67 characters instead of 153.",
    );
    expect(smsEncodingNote(smsSize("a\u00a0b"))).toContain("special space");
  });
});
