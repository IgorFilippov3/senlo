// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The lifecycle plan (IHO-80): the automations a SaaS needs first, with
 * their emails written, for a workspace that connected Stripe or Paddle.
 * Unlike a gallery template, whose email steps start empty, an item can go
 * live as it is. Data, isomorphic: the page that offers the plan and the
 * server that adds it read the same list.
 *
 * Every item starts, stops and branches only on events that both services
 * send (`BILLING_EVENT_TYPES`, without `trial_ending`, which Paddle lacks),
 * so nothing here waits for the user's developer. Except "Inactive
 * customers": no billing service knows who stopped coming, so it needs one
 * event from the product, which the user names.
 *
 * The emails: a merge tag without a value is left in the text as it is, and
 * the services may send any field as null. So a field of the event stands
 * only in a part shown when it is set, never in a subject. The contacts come
 * without a first name, so nobody is greeted by it.
 */

import { letterDesign, plainProductName, type LetterContent, type LifecyclePlanBrand } from "./lifecycle-plan-email";
import type { EmailDesignDocument } from "./emailDesign";
import { billingProvidersOf } from "./billing-events";
import type { IntegrationProvider, Workflow, WorkflowSettings } from "./domain";
import {
  WORKFLOW_EXPORT_FORMAT,
  WORKFLOW_EXPORT_VERSION,
  type WorkflowExport,
  type WorkflowExportEdge,
  type WorkflowExportNode,
} from "./workflow-export";
import { chain, edge, email, end, rules, trigger, wait, waitUntil } from "./workflow-template-steps";
import { findWorkflowTemplate } from "./workflow-templates";

export type { LifecyclePlanBrand } from "./lifecycle-plan-email";

export const LIFECYCLE_PLAN_ITEM_IDS = ["trial-onboarding", "trial-ending", "new-customer", "inactive", "dunning", "win-back"] as const;
export type LifecyclePlanItemId = (typeof LIFECYCLE_PLAN_ITEM_IDS)[number];

/** A published number about this kind of email, with where it is from and what it does not say. */
export interface LifecyclePlanProof {
  text: string;
  source: string;
  url: string;
}

export interface LifecyclePlanItem {
  id: LifecyclePlanItemId;
  name: string;
  /** One line: what it does. */
  summary: string;
  /** Why to have it, for someone new to lifecycle email. */
  why: string;
  /** Left out where no number with a source was found. */
  proof?: LifecyclePlanProof;
  /** When its emails go out, in a word: "over 7 days". Empty for a single email that goes at once. */
  timing: string;
  /** Its emails by `emailRef`, one after another, not a choice, and when each is sent. */
  emails: ReadonlyArray<{ ref: string; when: string }>;
  /** An email of it links to the page where customers change their card. */
  usesBillingPage: boolean;
  /** It watches for an event of the user's own app, named when it is added (`activityEvent`). */
  usesActivityEvent?: boolean;
  /** Its email steps name their emails by `emailRef`, the keys of `lifecyclePlanEmails`. */
  workflow: WorkflowExport;
}

/** An email of an item, ready to be stored as a template. */
export interface LifecyclePlanEmail {
  /** The `emailRef` of the step that sends it. */
  ref: string;
  subject: string;
  preheader: string;
  design: EmailDesignDocument;
}

/** Where customers pay when it is neither Stripe nor Paddle: the user's own app sends the events. */
export const OWN_PAYMENTS = "own";

/** What the user fills in to add items of the plan. */
export interface LifecyclePlanValues {
  items: LifecyclePlanItemId[];
  productName: string;
  /** With or without `https://`. */
  appUrl: string;
  /** Where customers change their card; empty: the app. */
  billingUrl?: string;
  /** What the app sends whenever someone uses the product; asked for by items with `usesActivityEvent`. */
  activityEvent?: string;
  /** Where the customers pay; asked for by items that start on a payment event (`startsOnBilling`). */
  provider?: IntegrationProvider | typeof OWN_PAYMENTS;
}

/** An item as the project has it, or does not yet. What it is for is in `LIFECYCLE_PLAN`. */
export interface LifecyclePlanItemState {
  id: LifecyclePlanItemId;
  /** The automation it was added as; null when it is not added, or was deleted since. */
  workflow: Pick<Workflow, "id" | "name" | "status"> | null;
  /** Automations of the user's own that start on the same event: with this one on, a customer hears from both. */
  similar: Array<Pick<Workflow, "id" | "name" | "status">>;
}

export interface LifecyclePlanState {
  items: LifecyclePlanItemState[];
  /** The workspace added something of it, or said no: it is not offered by itself any more. */
  hidden: boolean;
  /** The product's name to start the form with; empty when there is nothing sure to suggest. */
  productName: string;
}

const workflow = (
  name: string,
  description: string,
  settings: WorkflowSettings,
  nodes: WorkflowExportNode[],
  edges: WorkflowExportEdge[],
): WorkflowExport => ({ format: WORKFLOW_EXPORT_FORMAT, version: WORKFLOW_EXPORT_VERSION, name, description, settings, nodes, edges });

/** Someone who cancelled in the middle of the trial gets no more emails about it. An unknown status passes. */
const notCanceled = (id: string) =>
  rules(id, { op: "and", rules: [{ source: "contact", path: "billing_status", operator: "neq", value: "canceled" }] }, "Still a customer?");

const dunning = findWorkflowTemplate("dunning")!;

const TRIAL_ONBOARDING = "Welcomes a new trial, then offers help three days later. Stops when they subscribe.";
const TRIAL_ENDING = "Reminds a customer three days and one day before the trial ends. Stops when they subscribe.";
const NEW_CUSTOMER = "Thanks a customer when their subscription starts, once.";
const INACTIVE = "Writes to a customer who has not used your product for 14 days, at most once in 60 days.";
const FAILED_PAYMENT = "Reminds a customer three times in a week that the card needs an update. Stops when they pay.";
const WIN_BACK = "Asks why, a week after a subscription ends. Skips those who left because a payment failed.";

/** In the order a customer meets them. */
export const LIFECYCLE_PLAN: readonly LifecyclePlanItem[] = [
  {
    id: "trial-onboarding",
    name: "Trial onboarding",
    summary: TRIAL_ONBOARDING,
    why: "Most people who start a trial look around once. A short welcome and an offer of help from a person bring some of them back while they still remember why they signed up.",
    proof: {
      text: "PostHog's onboarding emails from a team member's own address were opened by 68% and clicked by 16%.",
      source: "PostHog",
      url: "https://posthog.com/blog/how-we-built-email-onboarding",
    },
    timing: "over 3 days",
    emails: [
      { ref: "Trial welcome", when: "Right away" },
      { ref: "Trial check-in", when: "Day 3" },
    ],
    usesBillingPage: false,
    workflow: workflow(
      "Trial onboarding",
      TRIAL_ONBOARDING,
      { kind: "lifecycle", goal: { event: "subscription_started" }, entry: { mode: "once" } },
      [trigger("trial_started"), email("m1", "Trial welcome"), wait("d1", 3, "days"), notCanceled("c1"), email("m2", "Trial check-in"), end("done")],
      [...chain("t", "m1", "d1", "c1"), edge("c1", "m2", "yes"), edge("c1", "done", "no")],
    ),
  },
  {
    id: "trial-ending",
    name: "Trial ending",
    summary: TRIAL_ENDING,
    why: "A trial that ends without a word is a lost customer or a surprise charge. Two reminders give people time to decide.",
    proof: {
      text: "Wistia got about 3.5 times the paid conversions after its trial emails were rewritten.",
      source: "Copyhackers, 2017",
      url: "https://copyhackers.com/2017/08/saas-onboarding-email",
    },
    timing: "before the trial ends",
    emails: [
      { ref: "Trial ends soon", when: "3 days before the end" },
      { ref: "Trial is about to end", when: "1 day before the end" },
    ],
    usesBillingPage: true,
    workflow: workflow(
      "Trial ending",
      TRIAL_ENDING,
      { kind: "lifecycle", goal: { event: "subscription_started" }, entry: { mode: "once" } },
      [
        trigger("trial_started"),
        waitUntil("d1", "trial_ends_at", 3),
        notCanceled("c1"),
        email("m1", "Trial ends soon"),
        waitUntil("d2", "trial_ends_at", 1),
        notCanceled("c2"),
        email("m2", "Trial is about to end"),
        end("done1"),
        end("done2"),
      ],
      [
        ...chain("t", "d1", "c1"),
        edge("c1", "m1", "yes"),
        edge("c1", "done1", "no"),
        ...chain("m1", "d2", "c2"),
        edge("c2", "m2", "yes"),
        edge("c2", "done2", "no"),
      ],
    ),
  },
  {
    id: "new-customer",
    name: "New customer",
    summary: NEW_CUSTOMER,
    why: "The receipt comes from Stripe or Paddle. This one comes from you: it says thanks and tells the customer where to write when something is wrong.",
    timing: "",
    emails: [
      { ref: "Thanks for subscribing", when: "Right away" },
    ],
    usesBillingPage: false,
    workflow: workflow(
      "New customer",
      NEW_CUSTOMER,
      { kind: "lifecycle", entry: { mode: "once" } },
      [trigger("subscription_started"), email("m1", "Thanks for subscribing")],
      chain("t", "m1"),
    ),
  },
  {
    id: "inactive",
    name: "Inactive customers",
    summary: INACTIVE,
    why: "Many customers stop coming before they cancel. A short question at that moment tells you what is in the way while you can still do something about it.",
    timing: "",
    emails: [
      { ref: "Is something in the way?", when: "After 14 quiet days" },
    ],
    usesBillingPage: false,
    usesActivityEvent: true,
    workflow: workflow(
      "Inactive customers",
      INACTIVE,
      { kind: "lifecycle", entry: { mode: "after_exit", cooldown: { duration: 60, unit: "days" } } },
      [
        trigger("event_stopped", {
          stoppedEvent: "logged_in",
          days: 14,
          // Who left is asked by Win-back. A status nobody told passes.
          filters: { op: "and", rules: [{ source: "contact", path: "billing_status", operator: "neq", value: "canceled" }] },
        }),
        email("m1", "Is something in the way?"),
      ],
      chain("t", "m1"),
    ),
  },
  {
    id: "dunning",
    name: "Failed payment",
    summary: FAILED_PAYMENT,
    why: "Cards expire and get replaced, and customers don't notice. Three reminders in the first week bring many of those payments back.",
    proof: {
      text: "The median company recovered 29.4% of the failed payments it emailed about. 89% of the recoveries that followed an email came from the ones on days 0, 3 and 7.",
      source: "Baremetrics, Q3 2026",
      url: "https://baremetrics.com/blog/subscription-payment-recovery-benchmarks",
    },
    timing: "over 7 days",
    emails: [
      { ref: "Your payment failed", when: "Right away" },
      { ref: "Reminder: update your card", when: "Day 3" },
      { ref: "Final notice before your plan is paused", when: "Day 7" },
    ],
    usesBillingPage: true,
    workflow: { ...dunning.workflow, name: "Failed payment", description: FAILED_PAYMENT },
  },
  {
    id: "win-back",
    name: "Win-back",
    summary: WIN_BACK,
    why: "A customer who left knows what is missing. One question gets you the reason, and sometimes the customer.",
    proof: {
      text: "With no win-back effort at all, 6% of an app's cancelled subscribers were back by the second month. Count your own against that.",
      source: "RevenueCat, 2017",
      url: "https://www.revenuecat.com/blog/growth/win-back-customers-how-to-guide",
    },
    timing: "a week later",
    emails: [
      { ref: "Why did you leave?", when: "Day 7" },
    ],
    usesBillingPage: false,
    workflow: workflow(
      "Win-back",
      WIN_BACK,
      {
        kind: "lifecycle",
        goal: { event: "subscription_started" },
        entry: { mode: "after_exit", cooldown: { duration: 90, unit: "days" } },
      },
      [
        trigger("subscription_canceled"),
        // Before the wait: the event log may be kept for a week only. Stripe names the reason, Paddle never does.
        rules(
          "c1",
          {
            op: "and",
            rules: [
              { source: "event", path: "reason", operator: "neq", value: "payment_failed" },
              { source: "event", path: "reason", operator: "neq", value: "payment_disputed" },
              { source: "history", event: "payment_failed", did: false, withinDays: 30 },
            ],
          },
          "Left on their own?",
        ),
        wait("d1", 7, "days"),
        email("m1", "Why did you leave?"),
        end("done"),
      ],
      [edge("t", "c1"), edge("c1", "d1", "yes"), edge("c1", "done", "no"), edge("d1", "m1")],
    ),
  },
];

/** Whether the item starts on an event of Stripe or Paddle, so it has to know which of them. */
export function startsOnBilling(item: LifecyclePlanItem): boolean {
  return billingProvidersOf(lifecyclePlanEvent(item)).length > 0;
}

/** The item's automation for this user: started by the service they use (by a custom event with `OWN_PAYMENTS`), or watching the event of their app. */
export function lifecyclePlanWorkflow(
  item: LifecyclePlanItem,
  { activityEvent, provider }: Pick<LifecyclePlanValues, "activityEvent" | "provider"> = {},
): WorkflowExport {
  const own = {
    ...(item.usesActivityEvent && activityEvent ? { stoppedEvent: activityEvent } : {}),
    ...(startsOnBilling(item) && provider && provider !== OWN_PAYMENTS ? { provider } : {}),
  };
  if (Object.keys(own).length === 0) return item.workflow;
  return {
    ...item.workflow,
    nodes: item.workflow.nodes.map((n) => (n.type === "trigger" ? { ...n, data: { ...n.data, ...own } } : n)),
  };
}

/** The event that starts the item. */
export function lifecyclePlanEvent(item: LifecyclePlanItem): string {
  return String(item.workflow.nodes.find((n) => n.type === "trigger")!.data.event);
}

export function findLifecyclePlanItem(id: string): LifecyclePlanItem | undefined {
  return LIFECYCLE_PLAN.find((item) => item.id === id);
}

type Letters = Record<string, Omit<LetterContent, "reason" | "unsubscribe">>;

/** By `emailRef`, item by item. `product` is plain text. */
const LETTERS: Record<LifecyclePlanItemId, (product: string, links: { app: string; billing: string }) => Letters> = {
  "trial-onboarding": (product, { app }) => ({
    "Trial welcome": {
      subject: `Welcome to ${product}`,
      preheader: "Your trial has started. Here is where to begin.",
      parts: [
        { text: "Hi," },
        { text: `Thanks for trying ${product}. Your trial has started, and everything is ready for you.` },
        { text: "The best way to see if it fits is to use it for one real task today." },
        { button: `Open ${product}`, href: app },
        { text: "Stuck or missing something? Just reply to this email, a person reads it." },
      ],
    },
    "Trial check-in": {
      subject: `How is ${product} going?`,
      preheader: "Anything in the way? Reply and we will help.",
      parts: [
        { text: "Hi," },
        { text: `You have been trying ${product} for a few days. Did you get done what you came for?` },
        { text: "If something did not work or was not clear, reply and tell us where you stopped. We will help you get past it." },
        { button: `Back to ${product}`, href: app },
      ],
    },
  }),
  "trial-ending": (product, { billing }) => ({
    "Trial ends soon": {
      subject: `Your ${product} trial ends soon`,
      preheader: "A few days left to decide.",
      parts: [
        { text: "Hi," },
        { text: `Your ${product} trial ends in the next few days.` },
        { text: "If you want to stay, check that your plan and payment details are right. If it is not for you, cancel before the trial is over." },
        { button: "Check my plan", href: billing },
        { text: "Not sure yet? Reply with your question and we will answer before the trial is over." },
      ],
    },
    "Trial is about to end": {
      subject: `Last reminder: your ${product} trial is about to end`,
      preheader: "The last chance to decide before it is over.",
      parts: [
        { text: "Hi," },
        { text: `Your ${product} trial is almost over. This is the last reminder.` },
        { button: "Check my plan", href: billing },
        { text: "If you need more time or something is holding you back, reply to this email." },
      ],
    },
  }),
  "new-customer": (product, { app }) => ({
    "Thanks for subscribing": {
      subject: `Thanks for choosing ${product}`,
      preheader: "Your subscription is active.",
      parts: [
        { text: "Hi," },
        { text: `Thank you for subscribing to ${product}. Your subscription is active.` },
        { text: "Your plan: {{event.plan}}.", when: { variable: "event.plan", operator: "is_set" } },
        { text: "If anything breaks, or you wish something worked differently, reply to this email. A person reads it." },
        { button: `Open ${product}`, href: app },
      ],
    },
  }),
  inactive: (product, { app }) => ({
    "Is something in the way?": {
      subject: `Is something in the way with ${product}?`,
      preheader: "We have not seen you for a while.",
      parts: [
        { text: "Hi," },
        { text: `You haven't used ${product} for a while. Did something get in the way, or have you just not needed it?` },
        { text: "If something was missing or hard to do, reply and tell us. A person reads it." },
        { text: "If you were just busy, everything is where you left it:" },
        { button: `Open ${product}`, href: app },
      ],
    },
  }),
  dunning: (product, { billing }) => {
    const pay = (label: string): LetterContent["parts"] => [
      { button: label, href: "{{event.update_url}}", when: { variable: "event.update_url", operator: "is_set" } },
      { button: label, href: billing, when: { variable: "event.update_url", operator: "is_not_set" } },
    ];
    const amount = (known: string, unknown: string): LetterContent["parts"] => [
      { text: known, when: { variable: "event.amount_formatted", operator: "is_set" } },
      { text: unknown, when: { variable: "event.amount_formatted", operator: "is_not_set" } },
    ];
    return {
      "Your payment failed": {
        subject: `Your ${product} payment didn't go through`,
        preheader: "Usually it is an expired card. It takes a minute to fix.",
        parts: [
          { text: "Hi," },
          ...amount(
            `We couldn't charge {{event.amount_formatted}} for your ${product} subscription.`,
            `We couldn't charge your card for your ${product} subscription.`,
          ),
          { text: "Usually this means the card has expired, was replaced, or the bank wanted a confirmation." },
          ...pay("Update payment details"),
          { text: "If something is wrong with the charge itself, just reply." },
        ],
      },
      "Reminder: update your card": {
        subject: `Reminder: update your card for ${product}`,
        preheader: "The payment is still open.",
        parts: [
          { text: "Hi," },
          ...amount(
            `The payment of {{event.amount_formatted}} for ${product} is still open.`,
            `The payment for your ${product} subscription is still open.`,
          ),
          { text: "If you have a new card, add it here and nothing else changes." },
          ...pay("Update my card"),
        ],
      },
      "Final notice before your plan is paused": {
        subject: `You may lose access to ${product}`,
        preheader: "We still could not collect the payment.",
        parts: [
          { text: "Hi," },
          ...amount(
            `We still couldn't collect {{event.amount_formatted}} for ${product}.`,
            `We still couldn't collect the payment for ${product}.`,
          ),
          { text: "If it does not go through, your subscription may end and you may lose access. This is our last reminder." },
          ...pay("Keep my subscription"),
          { text: "If you meant to leave, you don't have to do anything. If it is about the price or the plan, reply and we will look at it together." },
        ],
      },
    };
  },
  "win-back": (product, { app }) => ({
    "Why did you leave?": {
      subject: "What made you leave?",
      preheader: "One line is enough.",
      parts: [
        { text: "Hi," },
        { text: `Your ${product} subscription ended a week ago. Was it the price, a missing feature, or something else?` },
        { text: "Reply with one line. We read every answer." },
        { text: "If you would like to come back, your way in is here:" },
        { button: `Open ${product}`, href: app },
      ],
    },
  }),
};

const REASONS: Record<LifecyclePlanItemId, (product: string) => string> = {
  "trial-onboarding": (product) => `You get this email because you started a trial of ${product}.`,
  "trial-ending": (product) => `You get this email because you started a trial of ${product}.`,
  "new-customer": (product) => `You get this email because you subscribed to ${product}.`,
  inactive: (product) => `You get this email because you have a ${product} account.`,
  dunning: (product) => `You get this email because of your ${product} subscription.`,
  "win-back": (product) => `You get this email because you had a ${product} subscription.`,
};

/** The item's emails for the user's product, in the order they are sent. */
export function lifecyclePlanEmails(id: LifecyclePlanItemId, brand: LifecyclePlanBrand): LifecyclePlanEmail[] {
  const product = plainProductName(brand.productName);
  const letters = LETTERS[id](product, { app: brand.appUrl, billing: brand.billingUrl?.trim() || brand.appUrl });
  const unsubscribe = findLifecyclePlanItem(id)!.workflow.settings.kind === "lifecycle";
  return Object.entries(letters).map(([ref, letter]) => ({
    ref,
    subject: letter.subject,
    preheader: letter.preheader,
    design: letterDesign(product, { ...letter, reason: REASONS[id](product), unsubscribe }),
  }));
}
