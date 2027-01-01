// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { OpenApiGeneratorV31, OpenAPIRegistry, extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { PROJECT_CAPS } from "../project-caps";
import { z } from "zod";
import { BLOCK_REGISTRY, CONTENT_BLOCK_TYPES } from "../blocks/registry";
import { emailDesignDocumentSchema, emailDesignVersion, type EmailDesignDocument } from "../emailDesign";
import { DESIGN_DOCUMENT_FORMAT } from "./design-format";
import { WorkflowExportSchema } from "../workflow-export";
import { WORKFLOW_TEMPLATES } from "../workflow-templates";

extendZodWithOpenApi(z);

/**
 * `GET /api/v1/guide`: everything a coding agent needs to write Senlo
 * content without guessing: the rules in prose, JSON Schemas generated
 * from the schemas that check its requests, every block type with a
 * starting value, every automation step type, and examples that pass the
 * same checks (a test makes sure of that).
 */

/** Bumped when the guide changes in a way a client may want to notice. */
export const API_GUIDE_VERSION = 24;

export const AUTOMATION_STEP_TYPES: Array<{ type: string; summary: string; data: string }> = [
  {
    type: "trigger",
    summary:
      "Starts a run when the contact does an event, enters or leaves a segment, or stops doing something. Exactly one per automation, with no incoming edge.",
    data: '{ event: "signed_up", filters?: ConditionGroup } — event is lowercase letters, digits and _ . : - ; contact_added fires when a contact is created. Or { event: "segment_entered" | "segment_exited", segmentRef: "<segment name>" }, or { event: "event_stopped", stoppedEvent: "logged_in", days: 14 }: 14 days since the contact last did logged_in. Your code never sends these three events; Senlo sees them itself. Or { event: "payment_failed", provider: "stripe" | "paddle" }: an event of the billing service the workspace connected, from that service only. Leave provider out when the user\'s own code sends the event.',
  },
  {
    type: "action",
    summary: "Sends an email: the template of a trigger.",
    data: '{ triggerId: "17", label?: "Welcome" } — in an export, { emailRef: "<trigger name>" } instead of triggerId.',
  },
  {
    type: "ab_test",
    summary:
      "An A/B test of an email: 2 to 4 variants (ids A, B, C, D in order), each its own trigger's email and optional subject, with weights that add up to 100. A contact always gets the same variant (picked from the contact and the step by weight). The user picks the winner in the app (A/B tests tab); from then on every contact gets it. Read each variant's results with GET /api/v1/automations/{id}/ab-tests (the MCP tool get_automation_ab_tests): compare by conversion when the automation has a goal, by clicks otherwise, and say when there are too few deliveries (under 100 per variant) to tell; test runs are not counted. Use it instead of a Send email step when the user wants to compare emails or subjects.",
    data: '{ variants: [{ id: "A", weight: 50, triggerId: "17", subject?: "Welcome!", label?: "Control" }, { id: "B", weight: 50, triggerId: "18", subject?: "Your first project" }] } — in an export, emailRef: "<trigger name>" instead of triggerId in each variant.',
  },
  {
    type: "delay",
    summary: "Waits for a time, or until a date.",
    data: '{ duration: 3, unit: "minutes" | "hours" | "days" }, or { mode: "until", until: { source: "event" | "contact", path: "trial_ends_at", offset?: { duration, unit, direction: "before" | "after" } } }',
  },
  {
    type: "condition",
    summary: "Branches on rules (or on your API's answer). Two outgoing edges: sourceHandle \"yes\" and \"no\".",
    data: '{ mode: "rules", conditions: ConditionGroup } or { mode: "api", url: "https://..." }',
  },
  {
    type: "wait_event",
    summary: "Waits for the contact to do an event, at most the timeout. Edge \"yes\": it happened; \"no\": timed out.",
    data: '{ event: "project_created", timeout: { duration: 3, unit: "days" }, filters?: ConditionGroup }',
  },
  {
    type: "update_contact",
    summary: "Writes attributes on the contact; tags are added to the existing ones. `phone` sets the contact's number (E.164, null clears it).",
    data: '{ updates: { plan: "pro", tags: ["trial"], phone?: "+14155552671" } }',
  },
  {
    type: "http_request",
    summary: "Calls a URL; its JSON answer is available to later steps as {{steps.<nodeId>.body.<field>}}.",
    data: '{ method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: "https://...", headers?: [{ name, value }], body?: "JSON with {{merge tags}}", timeoutSeconds?: 1-30 }',
  },
  {
    type: "send_slack",
    summary:
      "Posts a message to a Slack channel of the user's own team through an incoming webhook (a team alert, not a message to the contact). The user creates the webhook in Slack and gives you its URL; never invent one. A read never returns the URL; a PUT that keeps the step's id keeps its URL, so leave webhookUrl out to keep it. Values filled from merge tags are escaped.",
    data: '{ webhookUrl: "https://hooks.slack.com/services/...", text: "Slack mrkdwn with {{merge tags}}, up to 4000 characters" }',
  },
  {
    type: "send_discord",
    summary:
      "Posts a message to a channel of the user's own Discord server through an incoming webhook (a team alert, not a message to the contact). The user creates the webhook in the channel's settings (Integrations, Webhooks) and gives you its URL; never invent one. A read never returns the URL; a PUT that keeps the step's id keeps its URL, so leave webhookUrl out to keep it. Only mentions written in the text itself notify (@everyone, @here, <@user id>, <@&role id>); a mention that comes from a merge tag does not. A text that fills past 2000 characters is cut.",
    data: '{ webhookUrl: "https://discord.com/api/webhooks/...", text: "Discord markdown with {{merge tags}}, up to 2000 characters" }',
  },
  {
    type: "send_teams",
    summary:
      "Posts a message to a Microsoft Teams channel of the user's own team through a webhook made in Teams' Workflows app (a team alert, not a message to the contact). The user makes it from the channel's menu: Workflows, the template \"Post to a channel when a webhook request is received\" (not the \"from specific users\" or \"from users in my tenant\" variants, which refuse a plain request), then copies the webhook link; never invent one. A read never returns the URL; a PUT that keeps the step's id keeps its URL, so leave webhookUrl out to keep it. The text is shown in an Adaptive Card: **bold**, _italic_, lists and [links](https://...) work, HTML does not, mentions do not notify. Values filled from merge tags cannot make links.",
    data: '{ webhookUrl: "https://<env>.environment.api.powerplatform.com/powerautomate/automations/direct/...", text: "Markdown with {{merge tags}}, up to 4000 characters" }',
  },
  {
    type: "send_telegram",
    summary:
      "Sends a message through the user's own Telegram bot to a group, supergroup or channel of their team (a team alert, not a message to the contact). The user makes the bot with @BotFather, adds it to the chat (as an admin in a channel) and gives you its token and the chat's id (a number like -1001234567890, or @username of a public chat); never invent either. A read never returns the token; a PUT that keeps the step's id keeps it, so leave botToken out to keep it. The text is Telegram HTML: <b>, <i>, <u>, <s>, <a href=\"...\">, <code>, <pre>, <blockquote>; any other < > & must be written &lt; &gt; &amp; or Telegram refuses the message. Values filled from merge tags are escaped. Up to 4096 characters as shown.",
    data: '{ botToken: "123456789:AA...", chatId: "-1001234567890", text: "Telegram HTML with {{merge tags}}" }',
  },
  {
    type: "send_sms",
    summary:
      "Sends an SMS to the contact's phone through the workspace's SMS provider (Twilio), which the user adds in the app; you cannot add one through the API, and going live is refused without it. A contact with no phone skips the step: the phone comes from the `phone` field of the events the user's code sends. A contact who opted out of SMS (`smsOptedOut: true` in an event, or a STOP reply the provider reported) skips it too; an email unsubscribe does not stop SMS, and an SMS opt-out does not stop email. Plain text, no formatting. Keep it short: 160 characters is one message, and one character outside the GSM alphabet (Cyrillic, an emoji, a curly quote) makes that 70. A test run sends a real SMS, and the run's `messages` then say what became of it (SENT, DELIVERED, FAILED with the provider's reason); a step skipped with `no_phone` means the test contact has no phone.",
    data: '{ text: "Plain text with {{merge tags}}, up to 1600 characters" }',
  },
  {
    type: "exit",
    summary: "Ends the run. Optional: a branch without a next step ends too. Must have no outgoing edge.",
    data: "{}",
  },
];

/**
 * A complete transactional email: what a "password reset" request should
 * produce. Every field is real; the test checks it against the schema.
 */
export const EXAMPLE_PASSWORD_RESET_DESIGN: EmailDesignDocument = {
  version: emailDesignVersion,
  settings: { backgroundColor: "#f4f4f5", contentWidth: 600, fontFamily: "Arial, Helvetica, sans-serif", textColor: "#111827" },
  rows: [
    {
      id: "row-header",
      type: "row",
      settings: { backgroundColor: "#ffffff", padding: { top: 24, right: 24, bottom: 8, left: 24 } },
      columns: [
        {
          id: "col-header",
          width: 100,
          blocks: [{ id: "b-brand", type: "heading", data: { text: "{{project.name}}", level: 3, align: "left", color: "#4f46e5" } }],
        },
      ],
    },
    {
      id: "row-body",
      type: "row",
      settings: { backgroundColor: "#ffffff", padding: { top: 8, right: 24, bottom: 24, left: 24 } },
      columns: [
        {
          id: "col-body",
          width: 100,
          blocks: [
            { id: "b-title", type: "heading", data: { text: "Reset your password", level: 1 } },
            {
              id: "b-intro",
              type: "paragraph",
              data: { text: "Hi {{userName}}, we got a request to reset the password for your account.", fontSize: 16, lineHeight: 1.5 },
            },
            {
              id: "b-cta",
              type: "button",
              data: { text: "Choose a new password", href: "{{resetLink}}", backgroundColor: "#4f46e5", color: "#ffffff", borderRadius: 6 },
            },
            { id: "b-gap", type: "spacer", data: { height: 16 } },
            {
              id: "b-note",
              type: "paragraph",
              data: { text: "The link works for 60 minutes. If you did not ask for this, ignore this email: your password stays the same.", fontSize: 14, color: "#6b7280" },
            },
          ],
        },
      ],
    },
    {
      id: "row-footer",
      type: "row",
      settings: { padding: { top: 16, right: 24, bottom: 24, left: 24 } },
      columns: [
        {
          id: "col-footer",
          width: 100,
          blocks: [
            {
              id: "b-footer",
              type: "paragraph",
              data: { text: "You get this email because a password reset was requested for your {{project.name}} account.", fontSize: 12, color: "#9ca3af", align: "center" },
            },
          ],
        },
      ],
    },
  ],
} as unknown as EmailDesignDocument;

const GUIDE_TEXT = `# Senlo for coding agents

Senlo sends transactional email: on Senlo Cloud through Senlo sending, from the user's own verified domain; self-hosted through the user's own provider. You create the content through API v1 (or the Senlo MCP server, which wraps it); the user's code sends it with one call. Everything you make opens in Senlo's visual editor, where anyone on the team can change it later, so build it the way the editor builds it.

## The usual order

1. **Template**: \`POST /api/v1/templates\` with a design document (below). Check it first with \`?dryRun=true\`, and look at it with \`POST /api/v1/templates/preview\` and sample \`data\`.
2. **Trigger**: \`POST /api/v1/triggers\` with the template's id and \`variablesSchema\`: one sample value per variable the template uses. The trigger's \`id\` is what the user's code sends.
3. **Send from code**: \`POST /api/triggered\` with \`{ "id": <trigger id>, "to": "<recipient>", "data": { <variables> } }\` and a key with the \`send\` permission (not yours).
4. **Test**: \`POST /api/v1/templates/{id}/test-send\` to an allowed address (see Test sends below).
5. **Automation** (optional): \`POST /api/v1/automations\` with an export, test it with \`POST /api/v1/automations/{id}/test-runs\`, read \`GET /api/v1/automation-runs/{runId}\` until it ends, then \`POST /api/v1/automations/{id}/publish\`, but only when the user asked for it or agrees: a live automation emails real contacts.

Use an \`Idempotency-Key\` on every create, so a retry never makes a second copy. Never delete: there is no delete in the API; the user removes what is not needed in the UI. A workspace holds at most ${PROJECT_CAPS.templates} templates, ${PROJECT_CAPS.triggers} triggers and ${PROJECT_CAPS.automations} automations for the API to create more (\`LIMIT_REACHED\`): list what exists and update it rather than creating near-copies.

Templates and triggers are never published: a trigger sends as soon as it exists, and a template or trigger \`status\` such as \`DRAFT\` does not stop it. Do not tell the user to publish them. Only automations go live.

## Ask before you guess

When the request leaves open what the build depends on (event names, payload fields and their values, links, who gets the email, timings), ask those questions and wait for the answers before you create anything. Never take a missing answer as a yes. If the user tells you to go ahead without answering, build it, and end your answer with every assumption you made (each event name, field, value, link and timing you chose), so the user can check them one by one. Do the checks you said you would do, or say plainly that you did not.

## Warnings

Reading, creating or changing one template or automation (and a \`?dryRun=true\`) answers \`warnings\`: things that save but are probably wrong, such as an event the workspace never got, a field its events never carried, variants of an email with no fallback, or a button to a site's home page. Read every warning; when the user asks you to review an automation or template, start from them. Fix what you can; tell the user about the rest in your answer, in plain words. Do not hide them.

## Test sends

Test emails and automation test runs go only to allowed addresses, and they are real emails through the workspace's sending (Senlo sending on Senlo Cloud, the user's provider self-hosted):

- **Senlo Cloud:** the members of the workspace's organization. Another address must be invited to the organization first.
- **Self-hosted:** the project owner's address only. There are no organizations to add anyone to.

A refused address answers \`RECIPIENT_NOT_ALLOWED\` with the allowed addresses in \`details.allowed\`. To reach any other address, the user's code sends through the trigger (\`POST /api/triggered\`): a real send, not a test.

**Sending is not on yet (Senlo Cloud).** A workspace cannot send until its domain is verified and Senlo has reviewed the organization (usually within a day). It still gets test emails: they go through Senlo's sandbox, from Senlo's own address (\`from\` is ignored), to members of the organization with a confirmed address, at most 30 per organization. Do not ask the user to set up a domain before the first test; send it. The answer then has \`sandbox\`: \`remaining\` (tests left) and \`next\`, the next step to tell the user: production email to customers needs a verified and reviewed sending domain (the Domains page shows where it stands). When the allowance is used up the answer is \`SANDBOX_LIMIT_REACHED\`; retrying does not help. Automation test runs (\`test-runs\`) work the same way: their emails go through the sandbox, to the same members, and count against the same 30. Triggers from code and live automations still need it. Self-hosted has no sandbox.

**Sender address (Senlo Cloud).** Email goes out only from a verified domain of the workspace's organization. A trigger's \`fromEmail\` must be an address on one of them; a trigger without one would send from Senlo's default address and be refused. A trigger's dry run (\`?dryRun=true\`) warns about such a sender: fix \`fromEmail\`, or tell the user which domain to verify.

Test sends and test runs are limited per workspace, by the minute and by the hour. Send one, let the user check it, fix and send again; never send tests in a loop. Over the limit the answer is \`RATE_LIMITED\`, and its hint says how many seconds to wait.

## Errors

Every error has \`code\`, \`message\`, \`hint\` and, for invalid input, \`issues\` with the full path of each field (\`design.rows[1].columns[0].blocks[2].data.href\`). Fix exactly those fields and send again. \`UNKNOWN_FIELD\` is a typo at the top of the body. \`NOT_PUBLISHABLE\` lists in \`details.reasons\` what keeps an automation from running.

## The design document

A template is not HTML. It is a design document of rows, columns and blocks; Senlo renders the HTML. Version: ${emailDesignVersion}.

{
  "version": ${emailDesignVersion},
  "settings": { "backgroundColor": "#f4f4f5", "contentWidth": 600, "fontFamily": "Arial, Helvetica, sans-serif", "textColor": "#111827" },
  "rows": [ Row, ... ]
}

${DESIGN_DOCUMENT_FORMAT}

\`schemas.emailDesignDocument\` is the exact JSON Schema; \`blocks\` gives every block type with a valid starting \`data\`; \`examples.template\` is a complete email.

## Variables and merge tags

- \`{{userName}}\`: a variable of the template's trigger. Use plain names (letters, digits, underscores) and list each one in the trigger's \`variablesSchema\` with a sample value. The user's code passes the real values in \`data\`. The same name in an automation email reads the contact's attribute.
- \`{{contact.email}}\`, \`{{contact.name}}\`, \`{{contact.phone}}\`, \`{{contact.<attribute>}}\` such as \`{{contact.first_name}}\`: the recipient. In an automation email they come from the contact by themselves. In a send from code they come from \`to\` and \`data\`: \`{{contact.first_name}}\` reads \`data.first_name\`.
- \`{{project.name}}\`: the workspace's name.
- \`{{unsubscribeUrl}}\`: the unsubscribe link, for marketing (lifecycle) mail.
- In automation emails also \`{{event.<field>}}\` (the payload of the event that started the run) and \`{{steps.<nodeId>.<path>}}\` (the output of an earlier step, such as an HTTP request's body).
- A row with \`loop\` repeats per array element; inside it, \`{{item.<field>}}\` with the loop's alias.

A tag with no value renders as written, so check the preview with realistic \`data\`.

**Reusing what exists.** Before you create a trigger, list the triggers (\`GET /api/v1/triggers\`): a template usually has one already, and its \`id\` is what the code sends. Before you build on a template or trigger that is already there, read the template (\`GET /api/v1/templates/{id}\`) and take its variables from the tags it actually uses. A trigger's \`variablesSchema\` can be out of date. A dry run of a trigger (\`?dryRun=true\`) returns \`warnings\` where the two disagree: a tag the schema does not list, or a listed name no template uses.

## Design rules

- Real content for the request: concrete headings, copy and button labels, no lorem ipsum. What the recipient must do goes first.
- One column of 600px for most transactional email; columns only for side-by-side content.
- Rows with their own background and padding separate header, body and footer. Spacers for vertical rhythm, not empty paragraphs.
- One accent color for buttons and headings. Body text dark on light, fontSize 14-16, lineHeight 1.4-1.6.
- Images need an absolute https \`src\`. Do not invent image URLs; leave the image out instead.
- End with a short footer: who sends it and why the recipient gets it.
- Paragraph text is plain text: no HTML tags. A link is a \`button\`, or \`href\` on a heading or paragraph.

## HTML templates

A template has a \`format\`. Most are \`"design"\`: a design document, as below. Some are \`"html"\`: code imported from another service (Mandrill, for example), with \`design: null\` and the code in \`html\`. Senlo sends that code as it is, with its \`{{variables}}\` filled in, links tracked and the unsubscribe link working; the user edits it in an HTML editor, not the visual one.

- To read one, use its \`html\`. Its variables are the \`{{tags}}\` in the code, listed on its trigger like any other.
- To change its code, \`PATCH /api/v1/templates/{id}\` with \`html\` (the whole code). Every change is kept as a version.
- To make it editable in the visual editor, rebuild it as a design document (see the next section) and \`PATCH\` it with \`design\`: it becomes a designed template, and its old code stays in its history. Do this only when the user asks: it replaces the code they had.
- An HTML template cannot hold conditions or loops: those are rows of a design. Imported code may still carry another service's syntax (\`*|IF:...|*\`, \`{{#if}}\`, \`{{#each}}\`), which Senlo does not run; rebuild the template as a design to keep that logic.
- You cannot create an HTML template through the API: \`POST /api/v1/templates\` takes a design.

## Turning an existing email into a template

When the user pastes an HTML email to bring into Senlo, do not send the HTML: rebuild it as a design document.

1. Read its structure top to bottom: header, sections, footer. Each band of the email is a row; side-by-side parts are columns.
2. Map each piece to a block: titles to \`heading\`, text to \`paragraph\`, buttons and call-to-action links to \`button\`, pictures to \`image\` (keep their https URLs as they are), rules to \`divider\`, gaps to \`spacer\`, bullet lists to \`list\`, label-value lines (an order summary) to \`product-line\`, data grids to \`table\`.
3. Carry over colors, font sizes, alignment and padding as block and row settings.
4. Replace personal values (a name, an order number, a link) with \`{{variables}}\`, and list them on the trigger.
5. Validate with \`?dryRun=true\`, then compare \`POST /api/v1/templates/preview\` with the original and adjust.

## Triggers

\`{ name, templateId, fromName?, fromEmail?, variablesSchema?, localeTemplates? }\`. \`variablesSchema\` is a JSON object of sample values (\`{ "userName": "Ada", "resetLink": "https://..." }\`), not a type schema: the names become the editor's merge tags and the values fill its preview. \`localeTemplates\` maps a contact locale to another template of the project.

## Events

An automation starts on an event the user's code sends (\`POST /api/events\`). Three names are Senlo's own and change the contact too: \`contact_added\` (Senlo also fires it whenever a contact is created), \`contact_updated\` and \`tag_added\`. Any event may carry the contact's \`name\`, \`locale\`, \`metadata\` (attributes) \`smsOptedOut\` (true when the contact does not want SMS, false when they want it again) and \`phone\` (E.164 such as \`+14155552671\`; a number in another form is not saved and the answer lists it under \`warnings\`, the event still goes through). \`GET /api/v1/events\` lists the events of this workspace, each with its \`kind\`: \`described\` (somebody wrote down what it means), \`discovered\` (it came, nobody described it), \`expected\` (an automation names it, but nobody described it and none has come: maybe a typo) or \`system\`; its \`description\`, its payload \`fields\` with their types, when the last one came (\`lastSeenAt\`, null when none has) and the automations that use it. Take event names and fields from there, or from the user's code. A name not on the list is unknown to this workspace: do not invent one. Ask the user what their code sends, or agree on a new name, describe it with \`POST /api/v1/events\` (\`name\`, \`description\`, \`fields\`: what it means and what its payload will carry) and give them the code that sends it. Describing an event does not send it. The same goes for fields (\`{{event.reason}}\`) and their values (\`"too_expensive"\`). An event nobody described is listed only while the workspace's log retention has it.

Payments: when Stripe or Paddle is connected, it sends \`payment_succeeded\` by itself; do not send it from code too. An app with payments of its own sends \`payment_succeeded\` with \`payload: { "amount": 29.5, "currency": "USD", "payment_kind": "first" }\`: \`amount\` is a number in the currency's main unit (29.5, not 2950), \`currency\` an ISO code, and \`payment_kind\` one of \`first\` (of a subscription, after a trial too), \`one_time\`, \`change\` (what a new plan costs on top), \`recovered\` (a renewal that was declined before) or \`renewal\`. Send \`"renewal"\` for ordinary renewals, so that they are not counted as revenue. A refund is \`refund_issued\` with \`amount\` and \`currency\`. Pass an \`Idempotency-Key\` that names the payment. A payment counts as revenue of the automation email the contact clicked last, up to 7 days before; read it with \`GET /api/v1/automations/{id}/stats\`.

## Segments

A segment is a group of contacts that keeps itself up to date: \`{ "name", "rules": ConditionGroup }\` with three kinds of rules: \`contact\` (a field or attribute, such as \`billing_status\`), \`history\` (did or did not do an event, ever, in the last \`withinDays\` days, or at least \`times\` times) and \`page\` (viewed or did not view a page of the user's site, read the same way: \`{ "source": "page", "path": "/pricing", "did": true, "times": 2 }\`, with \`"path": "*"\` for any page). Page rules need the website tracking script on the user's site; only visitors it recognised count. \`GET /api/v1/segments\` lists them with how many contacts each has; look there before you make one. \`POST /api/v1/segments?dryRun=true\` says how many contacts match: tell the user that number before you create it. Event and attribute names come from the user or from the workspace, as everywhere. \`did: false\` also matches people who never did it.

Which one to use: a moment (a payment failed) is an event trigger; a state that several conditions make up (on Pro, and used feature X three times) is a segment with \`segment_entered\`; "has not logged in for 14 days" is \`event_stopped\`, which needs no segment and starts once each time someone goes quiet. None of the three starts for people who were in that state before the automation went live. The API shows counts, never who is in a segment: the user sees that in the app.

## Automations

An automation is exchanged as an export: \`{ "format": "senlo.workflow", "version": 1, "name", "description"?, "settings", "nodes": [{ "id", "type", "data" }], "edges": [{ "id", "source", "target", "sourceHandle" }] }\`.

- Node ids are yours: short strings unique in the export. On create Senlo gives them new ids; on PUT it keeps the ones the automation already has. Errors name your ids.
- Email steps (\`action\`) name a trigger with \`data.emailRef\` (its name), or pass \`emails: { "<emailRef>": <trigger id> }\` next to \`workflow\`. Every email must resolve to a trigger of the project.
- A trigger or a rule names a segment with \`segmentRef\` (its name), which must exist in the project: create it first.
- \`condition\` and \`wait_event\` have two outgoing edges, with \`sourceHandle\` \`"yes"\` and \`"no"\`. Every other step has at most one, with \`sourceHandle\` null.
- \`settings\`: \`kind\` (\`"transactional"\`, default, or \`"lifecycle"\` for marketing mail, which respects unsubscribes), \`goal: { event, filters? }\` (see Goals), \`entry: { mode: "once" | "after_exit" | "restart" }\`.
- A ConditionGroup is \`{ "op": "and" | "or", "rules": [Rule or ConditionGroup, ...] }\`. A Rule is one of: \`{ "source": "contact" | "event", "path", "operator", "value"? }\`, \`{ "source": "step", "nodeId", "path", "operator", "value"? }\`, \`{ "source": "history", "event", "did": true | false, "withinDays"? }\`, \`{ "source": "segment", "segmentRef": "<segment name>", "in": true | false }\` (conditions only, not trigger filters), \`{ "source": "email", "nodeId", "state": "opened" | "not_opened" | "clicked" | "not_clicked" }\`. Operators: eq, neq, contains, not_contains, gt, gte, lt, lte, exists, not_exists, in.

**Goals.** When the contact does the goal's event (and its \`filters\` hold), every run of theirs in this automation ends at once, wherever it is: during a delay, a wait or before the next email. So the goal already stops the sequence. Do not also wait for the goal's event with \`wait_event\`, or check it with a \`history\` rule: those steps never change the outcome. Use \`wait_event\` for an event that leads somewhere else in the graph, and a \`history\` rule for what happened before the run started.

**Branches by a value.** When emails or steps differ by a value (\`{{event.reason}}\`), cover the case where it is something else or missing: a row with \`is_not_set\`, text without a condition, or a \`no\` branch that still sends something sensible.

\`stepTypes\` lists every step with its data; \`examples.automations\` are the gallery's automations, each a valid export.

A draft does nothing until published. Test it first: a test run follows the saved draft for one allowed address (see Test sends), skips delays, and sends real email. Publish only when the user asked for it or agrees.
`;

let cached: ReturnType<typeof build> | undefined;

function jsonSchemas() {
  const registry = new OpenAPIRegistry();
  registry.register("EmailDesignDocument", emailDesignDocumentSchema);
  registry.register("AutomationExport", WorkflowExportSchema);
  const components = new OpenApiGeneratorV31(registry.definitions).generateComponents().components?.schemas ?? {};
  return { emailDesignDocument: components.EmailDesignDocument, automationExport: components.AutomationExport };
}

function build() {
  return {
    version: API_GUIDE_VERSION,
    designVersion: emailDesignVersion,
    guide: GUIDE_TEXT,
    schemas: jsonSchemas(),
    blocks: CONTENT_BLOCK_TYPES.map((type) => ({
      type,
      label: BLOCK_REGISTRY[type].label,
      example: { id: `${type}-1`, type, data: BLOCK_REGISTRY[type].createDefaults() },
    })),
    stepTypes: AUTOMATION_STEP_TYPES,
    examples: {
      template: {
        name: "Password reset",
        subject: "Reset your password",
        preheader: "The link works for 60 minutes.",
        design: EXAMPLE_PASSWORD_RESET_DESIGN,
      },
      trigger: {
        name: "Password reset",
        templateId: "<the template's id>",
        variablesSchema: { userName: "Ada", resetLink: "https://example.com/reset/abc123" },
      },
      automations: WORKFLOW_TEMPLATES.map((t) => ({
        id: t.id,
        name: t.name,
        summary: t.summary,
        events: t.events,
        workflow: t.workflow,
      })),
    },
  };
}

/** The guide, built once. */
export function apiV1Guide() {
  cached ??= build();
  return cached;
}

export type ApiGuide = ReturnType<typeof apiV1Guide>;
