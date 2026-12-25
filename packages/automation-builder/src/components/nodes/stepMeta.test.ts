import { describe, it, expect } from "vitest";
import { ADDABLE_TYPES, STEP_META, stepMenu } from "./stepMeta";
import { INSERTABLE_TYPES } from "../../store/graphOps";

describe("HTTP request step card", () => {
  const summary = (data: Record<string, unknown>) => STEP_META.http_request.summary(data, { triggers: [] });

  it("shows the method and where it calls", () => {
    expect(summary({ method: "PUT", url: "https://api.example.com/hooks/senlo" })).toEqual({
      text: "PUT api.example.com/hooks/senlo",
    });
    expect(summary({ url: "https://api.example.com/" })).toEqual({ text: "POST api.example.com" });
    expect(summary({ url: "" })).toEqual({ text: "Set the URL to call", incomplete: true });
    expect(summary({ url: "https://x.io", label: "Notify CRM" })).toEqual({ text: "Notify CRM" });
  });

  it("can be added and inserted", () => {
    expect(ADDABLE_TYPES).toContain("http_request");
    expect(INSERTABLE_TYPES).toContain("http_request");
  });
});

describe("Slack message step card", () => {
  const summary = (data: Record<string, unknown>) => STEP_META.send_slack.summary(data, { triggers: [] });

  it("asks for what is missing, then shows the message", () => {
    expect(summary({ text: "hi" })).toEqual({ text: "Set the webhook URL", incomplete: true });
    expect(summary({ webhookSealed: "tok", text: " " })).toEqual({ text: "Write the message", incomplete: true });
    expect(summary({ webhookSealed: "tok", text: "*{{contact.email}}*\nupgraded" })).toEqual({
      text: "*{{contact.email}}* upgraded",
    });
    expect(summary({ webhookUrl: "https://hooks.slack.com/services/T/B/x", text: "x".repeat(80) }).text).toHaveLength(60);
    expect(summary({ label: "Tell #sales" })).toEqual({ text: "Tell #sales" });
  });

  it("never shows the webhook URL on the card", () => {
    const url = "https://hooks.slack.com/services/T/B/secret";
    expect(JSON.stringify(summary({ webhookUrl: url, text: "hi" }))).not.toContain("secret");
  });

  it("can be added and inserted", () => {
    expect(ADDABLE_TYPES).toContain("send_slack");
    expect(INSERTABLE_TYPES).toContain("send_slack");
  });
});

describe("Discord message step card", () => {
  const summary = (data: Record<string, unknown>) => STEP_META.send_discord.summary(data, { triggers: [] });

  it("asks for what is missing, then shows the message; never the URL", () => {
    expect(summary({ text: "hi" })).toEqual({ text: "Set the webhook URL", incomplete: true });
    expect(summary({ webhookSealed: "tok", text: " " })).toEqual({ text: "Write the message", incomplete: true });
    expect(summary({ webhookSealed: "tok", text: "**{{contact.email}}**\nupgraded" })).toEqual({
      text: "**{{contact.email}}** upgraded",
    });
    const url = ["https:", "", "discord.com", "api", "webhooks", "1", "secret"].join("/");
    expect(JSON.stringify(summary({ webhookUrl: url, text: "hi" }))).not.toContain("secret");
    expect(STEP_META.send_discord.kind).toBe("Discord message");
  });

  it("can be added and inserted", () => {
    expect(ADDABLE_TYPES).toContain("send_discord");
    expect(INSERTABLE_TYPES).toContain("send_discord");
  });
});

describe("Teams message step card", () => {
  const summary = (data: Record<string, unknown>) => STEP_META.send_teams.summary(data, { triggers: [] });

  it("asks for what is missing, then shows the message", () => {
    expect(summary({ text: "hi" })).toEqual({ text: "Set the webhook URL", incomplete: true });
    expect(summary({ webhookSealed: "tok", text: "**{{contact.email}}** upgraded" })).toEqual({
      text: "**{{contact.email}}** upgraded",
    });
    expect(STEP_META.send_teams.kind).toBe("Teams message");
  });

  it("can be added and inserted", () => {
    expect(ADDABLE_TYPES).toContain("send_teams");
    expect(INSERTABLE_TYPES).toContain("send_teams");
  });
});

describe("Telegram message step card", () => {
  const summary = (data: Record<string, unknown>) => STEP_META.send_telegram.summary(data, { triggers: [] });

  it("asks for the token, the chat id and the text in turn; never shows the token", () => {
    expect(summary({ chatId: "-1", text: "hi" })).toEqual({ text: "Set the bot token", incomplete: true });
    expect(summary({ botTokenSealed: "tok", chatId: " ", text: "hi" })).toEqual({ text: "Set the chat id", incomplete: true });
    expect(summary({ botTokenSealed: "tok", chatId: "-1", text: "" })).toEqual({ text: "Write the message", incomplete: true });
    expect(summary({ botTokenSealed: "tok", chatId: "-1", text: "<b>{{contact.email}}</b>\nupgraded" })).toEqual({
      text: "<b>{{contact.email}}</b> upgraded",
    });
    const token = ["1000001", "secretsecret"].join(":");
    expect(JSON.stringify(summary({ botToken: token, chatId: "-1", text: "hi" }))).not.toContain("secretsecret");
  });

  it("can be added and inserted", () => {
    expect(ADDABLE_TYPES).toContain("send_telegram");
    expect(INSERTABLE_TYPES).toContain("send_telegram");
  });
});

describe("Send SMS step card", () => {
  const summary = (data: Record<string, unknown>) => STEP_META.send_sms.summary(data, { triggers: [] });

  it("asks for the text, then shows it on one line", () => {
    expect(summary({})).toEqual({ text: "Write the message", incomplete: true });
    expect(summary({ text: "  " })).toEqual({ text: "Write the message", incomplete: true });
    expect(summary({ text: "Hi {{contact.first_name}},\nyour order is here" })).toEqual({
      text: "Hi {{contact.first_name}}, your order is here",
    });
    expect(summary({ text: "x".repeat(80) }).text).toHaveLength(60);
    expect(summary({ label: "Delivery text", text: "hi" })).toEqual({ text: "Delivery text" });
  });

  it("can be added and inserted", () => {
    expect(ADDABLE_TYPES).toContain("send_sms");
    expect(INSERTABLE_TYPES).toContain("send_sms");
  });
});

describe("the add menu", () => {
  const typesIn = (types: readonly string[]) => stepMenu(types).flat().flatMap((section) => section.types);

  it("has every step once, each with what it does", () => {
    expect(typesIn(ADDABLE_TYPES).sort()).toEqual([...ADDABLE_TYPES].sort());
    for (const type of ADDABLE_TYPES) expect(STEP_META[type].description, type).toBeTruthy();
  });

  it("offers only what fits the place, without empty sections", () => {
    expect(typesIn(INSERTABLE_TYPES)).not.toContain("exit");
    expect(stepMenu(["action", "delay"])).toEqual([
      [
        { label: "Messages", types: ["action"] },
        { label: "Timing", types: ["delay"] },
      ],
    ]);
  });
});
