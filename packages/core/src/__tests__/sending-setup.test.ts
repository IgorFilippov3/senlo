import { describe, expect, it } from "vitest";
import { SMS_PROVIDER_MISSING, channelSetupReasons, sendingSetupOf } from "../sending-setup";

describe("sendingSetupOf", () => {
  it("is ready when the workspace has a provider", () => {
    expect(sendingSetupOf({ providerId: 3 }, 1)).toBe("ready");
  });

  it("asks to add a provider when the account has none", () => {
    expect(sendingSetupOf({ providerId: null }, 0)).toBe("no-providers");
    expect(sendingSetupOf({}, 0)).toBe("no-providers");
  });

  it("asks to select one when providers exist but none is selected", () => {
    expect(sendingSetupOf({ providerId: null }, 2)).toBe("not-selected");
  });

  it("tests through the host's sandbox when there is one and no provider is selected", () => {
    expect(sendingSetupOf({ providerId: null }, 0, true)).toBe("sandbox");
    expect(sendingSetupOf({ providerId: null }, 2, true)).toBe("sandbox");
    expect(sendingSetupOf({ providerId: 3 }, 1, true)).toBe("ready");
  });
});

describe("channelSetupReasons", () => {
  const sms = [{ type: "trigger" }, { type: "send_sms" }];
  it("asks for an SMS provider only when the graph has an SMS step", () => {
    expect(channelSetupReasons({ smsProviderId: null }, sms)).toEqual([SMS_PROVIDER_MISSING]);
    expect(channelSetupReasons(null, sms)).toEqual([SMS_PROVIDER_MISSING]);
    expect(channelSetupReasons({ smsProviderId: 4 }, sms)).toEqual([]);
    expect(channelSetupReasons({ smsProviderId: null }, [{ type: "trigger" }, { type: "send_slack" }])).toEqual([]);
  });
});
