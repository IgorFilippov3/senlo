import type { LucideIcon } from "lucide-react";
import { Clock, FlaskConical, Globe, Hourglass, LogOut, Mail, MessageSquare, MessageSquareText, MessagesSquare, Send, Smartphone, Split, UserCog, Zap } from "lucide-react";
import type { BuilderSegment, BuilderTrigger } from "../BuilderContext";
import { BILLING_EVENT_LABELS, PROVIDER_NAMES, isSegmentEvent, stoppedEventOf, type BillingEventType, type IntegrationProvider } from "@senlo/core";
import { countRules, describeGroup, describeUntil } from "../../conditions/rules";

type Data = Record<string, any>;

export interface StepSummary {
  text: string;
  /** The step still needs setting up: shown muted. */
  incomplete?: boolean;
}

export interface StepMeta {
  /** What the step is, as the card's small top line and in the add menu. */
  kind: string;
  icon: LucideIcon;
  /** Tailwind text color class for the icon. */
  tone: string;
  summary: (data: Data, ctx: { triggers: BuilderTrigger[]; segments?: BuilderSegment[] }) => StepSummary;
}

const EVENT_LABELS: Record<string, string> = {
  contact_added: "Contact added",
  contact_updated: "Contact updated",
  tag_added: "Tag added",
};

/** The card's line of a step that posts to a chat through a webhook (Slack, Discord, Teams). */
function webhookMessageSummary(data: Data): StepSummary {
  if (data.label) return { text: data.label };
  const hasUrl =
    (typeof data.webhookSealed === "string" && data.webhookSealed !== "") ||
    (typeof data.webhookUrl === "string" && data.webhookUrl.trim() !== "");
  if (!hasUrl) return { text: "Set the webhook URL", incomplete: true };
  const text = typeof data.text === "string" ? data.text.trim().replace(/\s+/g, " ") : "";
  if (text === "") return { text: "Write the message", incomplete: true };
  return { text: text.length > 60 ? `${text.slice(0, 59)}…` : text };
}

/** A segment by name; an export or a template carries the name itself. */
const segmentNameOf =
  (segments: BuilderSegment[] = []) =>
  ({ segmentId, segmentRef }: { segmentId?: number; segmentRef?: string }) =>
    segmentRef ?? segments.find((s) => s.id === segmentId)?.name ?? (segmentId ? `segment #${segmentId}` : "a segment");

/** The trigger card's line: the system event's label, the custom event's name, the service with its event, the segment, or what stopped. */
export function triggerSummary(data: Data, segments?: BuilderSegment[]): StepSummary {
  const event = typeof data.event === "string" ? data.event : "";
  if (event === "") return { text: "Choose a trigger", incomplete: true };
  const tag = typeof data.tag === "string" && data.tag.trim() !== "" ? data.tag.trim() : null;
  if (event === "event_stopped" && !stoppedEventOf(data)) return { text: "Choose what stops", incomplete: true };
  if (isSegmentEvent(event) && !data.segmentId && !data.segmentRef) return { text: "Choose a segment", incomplete: true };
  const base = data.provider
    ? `${PROVIDER_NAMES[data.provider as IntegrationProvider] ?? data.provider}: ${BILLING_EVENT_LABELS[event as BillingEventType] ?? event}`
    : isSegmentEvent(event)
    ? `${event === "segment_entered" ? "Entered" : "Left"} ${segmentNameOf(segments)(data)}`
    : event === "event_stopped"
      ? `No ${data.stoppedEvent} for ${data.days} ${data.days === 1 ? "day" : "days"}`
      : event === "tag_added" && tag ? `Tag added: ${tag}` : EVENT_LABELS[event] ?? event;
  const filters = data.filters && Array.isArray(data.filters.rules) ? countRules(data.filters) : 0;
  return { text: filters > 0 ? `${base}, ${filters} ${filters === 1 ? "filter" : "filters"}` : base };
}

/** A Wait for event card line: the event and how long it waits. */
export function waitEventSummary(data: Data): StepSummary {
  if (data.label) return { text: data.label };
  const event = typeof data.event === "string" ? data.event : "";
  if (event === "") return { text: "Choose an event to wait for", incomplete: true };
  const n = Number(data.timeout?.duration) || 0;
  if (!n) return { text: event };
  const unit = (data.timeout?.unit as string) || "days";
  return { text: `${event}, up to ${n} ${n === 1 ? UNIT_SINGULAR[unit] ?? unit : unit}` };
}

/** A Condition's card line: its rules, or the URL it calls. */
export function conditionSummary(data: Data, segments?: BuilderSegment[]): StepSummary {
  if (data.label) return { text: data.label };
  if (data.mode === "rules") {
    const text = describeGroup(data.conditions, () => "email", segmentNameOf(segments));
    return text ? { text } : { text: "Set the rules", incomplete: true };
  }
  return urlSummary(data.url);
}

const UNIT_SINGULAR: Record<string, string> = { minutes: "minute", hours: "hour", days: "day" };

function urlSummary(raw: unknown): StepSummary {
  if (typeof raw !== "string" || raw.trim() === "") return { text: "Set the URL to check", incomplete: true };
  try {
    const url = new URL(raw);
    return { text: `${url.host}${url.pathname === "/" ? "" : url.pathname}` };
  } catch {
    return { text: raw };
  }
}

export const STEP_META: Record<string, StepMeta> = {
  trigger: {
    kind: "Trigger",
    icon: Zap,
    tone: "text-amber-600",
    summary: (data, { segments }) => (data.label ? { text: data.label } : triggerSummary(data, segments)),
  },
  action: {
    kind: "Send email",
    icon: Mail,
    tone: "text-zinc-800",
    summary: (data, { triggers }) => {
      if (data.label) return { text: data.label };
      // An export or a template names the email by its trigger's name.
      if (typeof data.emailRef === "string" && data.emailRef !== "") return { text: data.emailRef };
      const id = data.triggerId;
      if (id === undefined || id === null || id === "") return { text: "Choose an email", incomplete: true };
      const trigger = triggers.find((t) => String(t.id) === String(id));
      return { text: trigger?.name ?? `Email #${id}` };
    },
  },
  ab_test: {
    kind: "A/B test",
    icon: FlaskConical,
    tone: "text-violet-600",
    summary: (data) => {
      if (data.label) return { text: data.label };
      const variants = Array.isArray(data.variants) ? data.variants : [];
      const missing = variants.some((v: Data) => !v?.triggerId && !v?.emailRef);
      if (variants.length < 2 || missing) return { text: "Choose an email for every variant", incomplete: true };
      return { text: `${variants.length} variants` };
    },
  },
  delay: {
    kind: "Wait",
    icon: Clock,
    tone: "text-violet-600",
    summary: (data) => {
      if (data.mode === "until") {
        const text = describeUntil(data.until);
        return text ? { text } : { text: "Choose the date to wait for", incomplete: true };
      }
      const duration = Number(data.duration) || 1;
      const unit = (data.unit as string) || "days";
      return { text: `${duration} ${duration === 1 ? UNIT_SINGULAR[unit] ?? unit : unit}` };
    },
  },
  condition: {
    kind: "Condition",
    icon: Split,
    tone: "text-emerald-600",
    summary: (data, { segments }) => conditionSummary(data, segments),
  },
  wait_event: {
    kind: "Wait for event",
    icon: Hourglass,
    tone: "text-sky-600",
    summary: (data) => waitEventSummary(data),
  },
  update_contact: {
    kind: "Update contact",
    icon: UserCog,
    tone: "text-orange-600",
    summary: (data) => {
      if (data.label) return { text: data.label };
      const count = data.updates ? Object.keys(data.updates).length : 0;
      if (count === 0) return { text: "Choose fields to update", incomplete: true };
      return { text: `${count} ${count === 1 ? "field" : "fields"}` };
    },
  },
  http_request: {
    kind: "HTTP request",
    icon: Globe,
    tone: "text-teal-600",
    summary: (data) => {
      if (data.label) return { text: data.label };
      const url = urlSummary(data.url);
      if (url.incomplete) return { text: "Set the URL to call", incomplete: true };
      return { text: `${(data.method as string) || "POST"} ${url.text}` };
    },
  },
  send_slack: {
    kind: "Slack message",
    icon: MessageSquare,
    tone: "text-fuchsia-700",
    summary: (data) => webhookMessageSummary(data),
  },
  send_discord: {
    kind: "Discord message",
    icon: MessagesSquare,
    tone: "text-indigo-600",
    summary: (data) => webhookMessageSummary(data),
  },
  send_teams: {
    kind: "Teams message",
    icon: MessageSquareText,
    tone: "text-violet-700",
    summary: (data) => webhookMessageSummary(data),
  },
  send_telegram: {
    kind: "Telegram message",
    icon: Send,
    tone: "text-sky-600",
    summary: (data) => {
      if (data.label) return { text: data.label };
      const hasToken =
        (typeof data.botTokenSealed === "string" && data.botTokenSealed !== "") ||
        (typeof data.botToken === "string" && data.botToken.trim() !== "");
      if (!hasToken) return { text: "Set the bot token", incomplete: true };
      if (typeof data.chatId !== "string" || data.chatId.trim() === "") return { text: "Set the chat id", incomplete: true };
      const text = typeof data.text === "string" ? data.text.trim().replace(/\s+/g, " ") : "";
      if (text === "") return { text: "Write the message", incomplete: true };
      return { text: text.length > 60 ? `${text.slice(0, 59)}…` : text };
    },
  },
  send_sms: {
    kind: "Send SMS",
    icon: Smartphone,
    tone: "text-teal-700",
    summary: (data) => {
      if (data.label) return { text: data.label };
      const text = typeof data.text === "string" ? data.text.trim().replace(/\s+/g, " ") : "";
      if (text === "") return { text: "Write the message", incomplete: true };
      return { text: text.length > 60 ? `${text.slice(0, 59)}…` : text };
    },
  },
  exit: {
    kind: "End",
    icon: LogOut,
    tone: "text-gray-600",
    summary: () => ({ text: "End" }),
  },
};

/** The order steps appear in the add menus. */
export const ADDABLE_TYPES = ["action", "ab_test", "delay", "condition", "wait_event", "update_contact", "http_request", "send_slack", "send_discord", "send_teams", "send_telegram", "send_sms", "exit"] as const;
