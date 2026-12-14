<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/senlo-logo-light.svg" />
    <img src="./assets/senlo-logo.svg" alt="Senlo" width="220" />
  </picture>
</p>

<h1 align="center">Open-source customer engagement</h1>

<p align="center">
  Lifecycle and transactional messages through your own providers.<br />
  Start with a prompt, self-host it or use the hosted version.
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-b08d57" alt="License: AGPL-3.0" /></a>
  <a href="https://github.com/IgorFilippov3/senlo/actions/workflows/image.yml"><img src="https://img.shields.io/github/actions/workflow/status/IgorFilippov3/senlo/image.yml?label=image&logo=github" alt="Image build status" /></a>
  <img src="https://img.shields.io/badge/providers-10-a9441f" alt="10 delivery providers: eight email APIs, SMTP and Twilio for SMS" />
</p>

<p align="center">
  <a href="https://senlo.io"><b>senlo.io</b></a> · <a href="https://senlo.io/docs">Docs</a> · <a href="https://senlo.io/register">Get a free account</a>
</p>

<p align="center">
  <img src="./assets/screenshots/editor.png" alt="Senlo's visual editor: a welcome email with its first row selected, row layouts on the left and the row's background and gradient settings on the right" width="900" />
</p>

Senlo sends the messages your product triggers: a welcome email, a trial-ending SMS, a receipt, a win-back sequence. You build them in a visual editor or with your coding agent, automations decide who gets what and when, and delivery goes through providers you connect with your own credentials, so you are not locked into any of them.

- **Email** through Resend, Postmark, SendGrid, Mailjet, Amazon SES, Cloudflare Email, Groundmail, Mailtrap or any SMTP server.
- **SMS** through Twilio, as a step of an automation.
- **Team alerts** to your own team's Slack, Discord or Telegram, as a step of an automation.

## Quick Start

Run a full Senlo instance locally. Docker is the only requirement.

```bash
git clone https://github.com/IgorFilippov3/senlo.git
cd senlo/deploy/vps
cp env.example .env
sed -i.bak "s|YOUR_AUTH_SECRET_HERE|$(openssl rand -base64 32)|" .env && rm .env.bak
docker compose up -d
```

Docker pulls the published image (about a minute). When it is up, open **http://localhost:3000** and create an account — you land in an example project with four ready-made templates you can open in the visual editor right away.

To start sending, add your email provider credentials (Resend, Postmark, SendGrid, Mailjet, Amazon SES, Cloudflare Email, Groundmail, Mailtrap, Teneo, or any SMTP server) on the **Providers** page; for SMS, add your Twilio account there too. The interactive API reference lives at **`/api-docs`** on your own instance.

For a production setup on a server, see the [VPS Deployment Guide](./deploy/vps/README.md).

## Why Senlo?

Most engagement platforms are closed, priced by contacts and built for marketing teams. Senlo is built for **developers and product teams** who need:

- **Full Control**: Self-host it and keep your data on your own servers.
- **Provider Agnostic**: Send through Resend, Postmark, SendGrid, Mailjet, Amazon SES, Cloudflare Email, Groundmail, Mailtrap, Teneo, or any SMTP server — including Mailgun or a mail server you run yourself — without changing your code.
- **Visual & Code**: A powerful drag-and-drop builder for designers, with a clean API for developers.
- **Lifecycle Management**: Manage everything from password resets to automated onboarding, billing and win-back sequences, by email and SMS.

## Key Capabilities

- **Visual Drag-and-Drop Editor**: Build beautiful, responsive templates without writing HTML/MJML.
- **API-First Approach**: Trigger emails, manage contacts, and track events via a robust REST API.
- **Dynamic Personalization**: Use merge tags and conditional logic to tailor content for every recipient.
- **SMS and Team Alerts**: Text a contact from an automation through your own Twilio account, and post to your team's Slack, Discord or Telegram when a human should know.
- **Template Versioning**: Track changes and roll back to previous versions of your email designs.
- **Multi-Project Isolation**: Manage multiple products or environments (Staging/Production) from a single instance.

## Automations that branch on your own data

Drag out a journey on the canvas: send an email or an SMS, wait, then ask **your** API whether the user did the thing, and take a different path depending on the answer. Every node shows how many people are sitting in it right now and how many have moved on.

<p align="center">
  <img src="./assets/screenshots/automations.png" alt="A win-back automation on the canvas: a subscription_canceled trigger, a seven-day wait, a condition asking whether the customer left because of the price, then a discount email on one branch and a what's-new email on the other" width="900" />
</p>

You do not have to start from an empty canvas: there are 16 ready-made automations for onboarding, billing, e-commerce and engagement, each with its trigger, messages and goal already wired.

<p align="center">
  <img src="./assets/screenshots/automations-templates.png" alt="The automation template gallery: ready-made automations such as Welcome email, Trial ending, Failed payment (dunning), Abandoned checkout and Win-back after cancel, each showing its trigger event and number of emails" width="900" />
</p>

## Delivery you can actually see

Sends, deliveries, bounces and engagement for every project, plus a live feed of what went wrong and who was suppressed before a bad address could damage your sending reputation.

## An API, not a black box

Two endpoints do the work: `POST /api/triggered` sends one transactional email from a template, and `POST /api/events` feeds contact events into your automations. Every instance serves its own interactive reference at `/api-docs`.

## Your coding agent builds the emails

Connect Claude, ChatGPT, Cursor or Claude Code to Senlo's [MCP server](https://github.com/IgorFilippov3/senlo-mcp) and ask for the feature: *"Add password reset. The email goes through Senlo."* The agent creates the template and the trigger, writes the send call into your code and sends a test to your inbox. The template opens in the visual editor like any other, every change it makes is kept as a version, and it can neither delete anything nor email your customers.

On senlo.io the server is at `https://mcp.senlo.io/mcp` with OAuth sign-in; a self-hosted instance runs its own next to the app. See [Connect your coding agent](https://senlo.io/docs/agents/mcp).

## Use Cases

- **Transactional Emails**: Reliable delivery for password resets, receipts, and verification codes.
- **Product Lifecycle**: Automated onboarding, trial, failed-payment and win-back sequences, by email and SMS.
- **Team Alerts**: A message in your team's chat when a customer upgrades, a payment fails or a trial is about to end.
- **Embedded Editor**: Integrate the visual builder directly into your own SaaS product.

## Status

Senlo is currently in active development (MVP stage). We are stabilizing the API and adding core features. Contributions and feedback are welcome!

Check out our [Roadmap](ROADMAP.md) for planned features and upcoming improvements.

## Author

**Igor Filippov**

- GitHub: [@IgorFilippov3](https://github.com/IgorFilippov3)
