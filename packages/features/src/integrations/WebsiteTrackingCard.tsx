// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

"use client";

import React, { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import type { SiteTrackingView } from "@senlo/core";
import { trackerSnippet } from "@senlo/tracker";
import { Badge, Button, Card, Textarea } from "@senlo/ui";
import { useRotateIdentitySecret, useRotateSiteKey, useSetSiteDomains, useSiteTracking } from "../data/siteTracking";
import { CodeTabs } from "../shared/CodeTabs";
import { ConfirmDialog } from "../shared/ConfirmDialog";
import { FormErrorBanner } from "../shared/FormErrorBanner";
import { LoadingState } from "../shared/Loading";
import { timeAgo } from "../shared/timeAgo";

/** Where the install stands, from the two statuses the collect endpoint keeps. */
export function trackingStatus(view: Pick<SiteTrackingView, "domains" | "scriptSeenAt" | "firstViewAt">): {
  label: string;
  variant: "success" | "warning" | "outline";
} {
  if (view.firstViewAt) return { label: "Receiving page views", variant: "success" };
  if (view.scriptSeenAt) return { label: "Script found", variant: "warning" };
  return { label: view.domains.length ? "Waiting for the script" : "Not set up", variant: "outline" };
}

/** What the user's server runs to sign an address for `identify()`. */
export function identifyExamples(): Array<{ id: string; label: string; code: string }> {
  return [
    {
      id: "node",
      label: "Node.js",
      code: `import { createHmac } from "node:crypto";

// On your server, once the user has signed in:
const senloToken = createHmac("sha256", process.env.SENLO_IDENTITY_SECRET)
  .update(user.email.trim().toLowerCase())
  .digest("hex");

// In the page:
// senlo.push(["identify", user.email, senloToken]);`,
    },
    {
      id: "python",
      label: "Python",
      code: `import hashlib, hmac, os

senlo_token = hmac.new(
    os.environ["SENLO_IDENTITY_SECRET"].encode(),
    user.email.strip().lower().encode(),
    hashlib.sha256,
).hexdigest()`,
    },
    {
      id: "php",
      label: "PHP",
      code: `$senloToken = hash_hmac('sha256', strtolower(trim($user->email)), getenv('SENLO_IDENTITY_SECRET'));`,
    },
  ];
}

/**
 * The website tracking script on the user's site: domains, the tag, signing
 * addresses for `identify()`, and whether it works. On the Integrations
 * page because, like Stripe and Paddle, it feeds the workspace without code
 * in the user's backend for the common case (visitors from Senlo's emails).
 */
export function WebsiteTrackingCard({ projectId }: { projectId: number }) {
  const { data, isLoading, error } = useSiteTracking(projectId);
  return (
    <Card className="space-y-6 border-zinc-200 p-6 shadow-sm">
      <div className="max-w-2xl space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Globe size={24} className="mr-1 text-zinc-700" aria-hidden="true" />
          <h2 className="text-lg font-semibold text-zinc-900">Website</h2>
          {data && <Badge variant={trackingStatus(data).variant}>{trackingStatus(data).label}</Badge>}
        </div>
        <p className="text-sm text-zinc-600">
          Which pages your contacts view on your site, and when they last visited. Segments can ask about it: viewed the pricing page twice
          and has not paid, has not visited in 30 days. Only people who came from your emails, or whom your app identifies, are counted.
        </p>
      </div>
      {error ? (
        <p className="text-sm text-red-600">{error.message}</p>
      ) : isLoading || !data ? (
        <LoadingState label="Loading..." />
      ) : (
        <Setup projectId={projectId} view={data} />
      )}
    </Card>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold text-zinc-900">
        {n}. {title}
      </h3>
      {children}
    </section>
  );
}

function Setup({ projectId, view }: { projectId: number; view: SiteTrackingView }) {
  const [consent, setConsent] = useState(false);
  const snippet = trackerSnippet({ baseUrl: view.scriptUrl.replace(/\/s\.js$/, ""), siteKey: view.key, consentRequired: consent });
  return (
    <div className="space-y-8">
      <Step n={1} title="Your site's domains">
        <Domains projectId={projectId} view={view} />
      </Step>

      <Step n={2} title="Add the script to every page">
        <p className="text-sm text-zinc-600">
          Paste it into the <code className="font-mono">&lt;head&gt;</code> of your site, or into your tag manager.
        </p>
        <label className="flex items-center gap-2 text-sm text-zinc-700">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          My site asks for cookie consent
        </label>
        {consent && (
          <p className="text-sm text-zinc-600">
            The script sends and keeps nothing until your consent banner calls <code className="font-mono">senlo.push([&quot;consent&quot;])</code>.
          </p>
        )}
        <CodeTabs views={[{ id: "html", label: "HTML", code: snippet }]} />
        <Statuses view={view} />
      </Step>

      <Step n={3} title="Recognise signed-in users (optional)">
        <p className="text-sm text-zinc-600">
          Visitors who click a link in your Senlo emails are recognised by themselves. To count users who come another way, have your server
          sign their address with this secret and pass it to <code className="font-mono">identify</code>. Keep the secret on the server.
        </p>
        <IdentitySecret projectId={projectId} view={view} />
        <CodeTabs views={identifyExamples()} />
      </Step>

      <SiteKey projectId={projectId} view={view} />
    </div>
  );
}

function Domains({ projectId, view }: { projectId: number; view: SiteTrackingView }) {
  const save = useSetSiteDomains(projectId);
  const [text, setText] = useState(view.domains.join("\n"));
  const stored = view.domains.join("\n");
  useEffect(() => setText(stored), [stored]);
  const typed = text.split(/[\n,]/).map((d) => d.trim()).filter(Boolean);
  return (
    <div className="space-y-3">
      <p className="text-sm text-zinc-600">
        One per line. The script only reports from these, and nothing is accepted until one is listed. <code className="font-mono">*.example.com</code>{" "}
        covers every subdomain; add <code className="font-mono">localhost</code> to try it on your machine.
      </p>
      <Textarea
        aria-label="Domains"
        rows={Math.min(8, Math.max(3, typed.length + 1))}
        placeholder={"example.com\napp.example.com"}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="max-w-md font-mono text-sm"
      />
      <FormErrorBanner error={save.error?.message ?? null} />
      <Button size="sm" disabled={save.isPending || text.trim() === stored} onClick={() => save.mutate(typed)}>
        {save.isPending ? "Saving..." : "Save domains"}
      </Button>
    </div>
  );
}

function Statuses({ view }: { view: SiteTrackingView }) {
  if (!view.domains.length) return <p className="text-sm text-zinc-500">Save a domain first: until then the script is refused.</p>;
  return (
    <ul className="space-y-1 text-sm">
      <li className={view.scriptSeenAt ? "text-zinc-900" : "text-zinc-500"}>
        {view.scriptSeenAt ? `✓ Script found ${timeAgo(view.scriptSeenAt)}` : "Waiting for the script to load on one of your domains..."}
      </li>
      <li className={view.firstViewAt ? "text-zinc-900" : "text-zinc-500"}>
        {view.firstViewAt
          ? `✓ First page view of a contact ${timeAgo(view.firstViewAt)}`
          : "Waiting for a recognised visitor: open your site from a link in a Senlo email, or identify a signed-in user."}
      </li>
    </ul>
  );
}

function IdentitySecret({ projectId, view }: { projectId: number; view: SiteTrackingView }) {
  const rotate = useRotateIdentitySecret(projectId);
  const [shown, setShown] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(view.identitySecret);
      setCopied(true);
    } catch {
      setShown(true);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-xs text-zinc-900">
        {shown ? view.identitySecret : `${view.identitySecret.slice(0, 8)}${"•".repeat(24)}`}
      </code>
      <Button size="sm" variant="outline" onClick={() => setShown(!shown)}>
        {shown ? "Hide" : "Show"}
      </Button>
      <Button size="sm" variant="outline" onClick={() => void copy()}>
        {copied ? "Copied" : "Copy"}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
        Replace secret
      </Button>
      <ConfirmDialog
        isOpen={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => rotate.mutate(undefined, { onSuccess: () => setConfirm(false) })}
        title="Replace the identity secret?"
        description="Tokens your server makes with the old secret stop recognising anyone at once. Put the new one on your server right after."
        confirmLabel="Replace secret"
        isPending={rotate.isPending}
        error={rotate.error?.message}
      />
    </div>
  );
}

function SiteKey({ projectId, view }: { projectId: number; view: SiteTrackingView }) {
  const rotate = useRotateSiteKey(projectId);
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-4 text-sm text-zinc-500">
      <span>
        Site key <code className="font-mono text-zinc-700">{view.key}</code>. It is public: it only lets the script send page views.
      </span>
      <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
        Replace key
      </Button>
      <ConfirmDialog
        isOpen={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => rotate.mutate(undefined, { onSuccess: () => setConfirm(false) })}
        title="Replace the site key?"
        description="The script on your site stops working until you paste the new snippet."
        confirmLabel="Replace key"
        isPending={rotate.isPending}
        error={rotate.error?.message}
      />
    </div>
  );
}
