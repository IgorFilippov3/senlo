// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { MailSettings } from "../config";
import type { ContactChangeListener, ContactRepository, ICampaignRepository, IPageViewRepository, ISiteTrackingRepository } from "../ports";
import {
  isSiteKey,
  LAST_SEEN_INTERVAL_MS,
  normalizePagePath,
  siteOriginAllowed,
  type SiteTracking,
} from "../site-tracking";
import {
  openSiteLinkToken,
  openVisitorToken,
  sealSiteLinkToken,
  sealVisitorToken,
  siteIdentitySecret,
  verifySiteIdentity,
  withSiteLinkToken,
} from "../site-tokens";

/** Page views one request may carry; the script sends a few at a time. */
export const MAX_COLLECT_VIEWS = 20;
/** A view's own time is trusted this far back (a batch sent late) and this far ahead (a fast clock); otherwise it is "now". */
const PAST_MS = 24 * 60 * 60 * 1000;
const FUTURE_MS = 5 * 60 * 1000;

export type CollectResult =
  /** Not a collect request at all: 400. */
  | { status: "invalid" }
  /** An unknown key, or a site not on the key's list: 403, without CORS headers. */
  | { status: "forbidden" }
  /**
   * Accepted. `visitor` is the token for the script to keep (null: forget
   * any it has, nobody is recognised); `stored` how many views were written.
   */
  | { status: "ok"; allowOrigin: string; visitor: string | null; stored: number };

export interface SiteCollectRepositories {
  siteTracking: ISiteTrackingRepository;
  pageViews: IPageViewRepository;
  contacts: Pick<ContactRepository, "findById" | "findByEmailAnyCase">;
  campaigns: Pick<ICampaignRepository, "findById">;
}

interface Recognised {
  contactId: number;
  /** A new visitor token to hand out, or null to keep the one the script sent. */
  reissue: boolean;
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/**
 * What the website tracking script sends (`POST /api/collect`) and the link
 * token in Senlo's own emails. The site key and the Origin only say which
 * workspace and keep the key from being used elsewhere by accident; who the
 * visitor is comes only from something sealed or signed: an `identify()`
 * token from the user's server, a visitor token handed out here, or a link
 * token from an email. An address on its own is never taken, and no contact
 * is ever created: a visitor nobody recognises leaves nothing behind.
 */
export class SiteCollectService {
  constructor(
    private readonly repos: SiteCollectRepositories,
    private readonly settings: Pick<MailSettings, "linkSigningSecret">,
    /** Segments read the page counters: told after views were stored. */
    private readonly contactChanged?: ContactChangeListener,
  ) {}

  async collect(body: unknown, origin: string | null, now: Date = new Date()): Promise<CollectResult> {
    const input = record(body);
    if (!input || !isSiteKey(input.key)) return { status: "invalid" };

    const tracking = await this.repos.siteTracking.findByKey(input.key);
    if (!tracking || !origin || !siteOriginAllowed(origin, tracking.domains)) return { status: "forbidden" };
    if (!tracking.scriptSeenAt) await this.repos.siteTracking.markScriptSeen(tracking.projectId, now);

    const who = await this.recognise(tracking, input, now);
    if (!who) return { status: "ok", allowOrigin: origin, visitor: null, stored: 0 };

    const stored = await this.storeViews(tracking, who.contactId, input.views, now);
    const visitor = who.reissue
      ? await sealVisitorToken({ projectId: tracking.projectId, contactId: who.contactId }, this.settings.linkSigningSecret, now)
      : (input.visitor as string);
    return { status: "ok", allowOrigin: origin, visitor, stored };
  }

  /**
   * `identify()` first: the user's server vouches for the address. Then the
   * visitor token the browser already has. A link token only when neither
   * names anyone, so a forwarded email cannot take over a browser that is
   * already someone's.
   */
  private async recognise(tracking: SiteTracking, input: Record<string, unknown>, now: Date): Promise<Recognised | null> {
    const { projectId } = tracking;
    const secret = this.settings.linkSigningSecret;

    const identify = record(input.identify);
    if (identify) {
      const identitySecret = await siteIdentitySecret(tracking.identitySalt, secret);
      if (await verifySiteIdentity(identify.email, identify.token, identitySecret)) {
        const contact = await this.repos.contacts.findByEmailAnyCase(projectId, String(identify.email).trim());
        if (contact) return { contactId: contact.id, reissue: true };
      }
    }

    const visitor = await openVisitorToken(input.visitor, secret, now);
    if (visitor && visitor.projectId === projectId && (await this.contactOf(projectId, visitor.contactId))) {
      return { contactId: visitor.contactId, reissue: false };
    }

    const link = await openSiteLinkToken(input.link, secret, now);
    if (link && link.projectId === projectId && (await this.contactOf(projectId, link.contactId))) {
      return { contactId: link.contactId, reissue: true };
    }
    return null;
  }

  private async contactOf(projectId: number, contactId: number): Promise<boolean> {
    const contact = await this.repos.contacts.findById(contactId);
    return contact?.projectId === projectId;
  }

  private async storeViews(tracking: SiteTracking, contactId: number, raw: unknown, now: Date): Promise<number> {
    if (!Array.isArray(raw)) return 0;
    const views = raw.slice(0, MAX_COLLECT_VIEWS).flatMap((item) => {
      const view = record(item);
      const path = normalizePagePath(view?.path);
      if (!path) return [];
      const at = typeof view?.at === "number" ? view.at : NaN;
      const createdAt = at >= now.getTime() - PAST_MS && at <= now.getTime() + FUTURE_MS ? new Date(at) : now;
      return [{ projectId: tracking.projectId, contactId, path, createdAt }];
    });
    if (views.length === 0) return 0;

    const stored = await this.repos.pageViews.record(views);
    const latest = new Date(Math.max(...views.map((v) => v.createdAt.getTime())));
    await this.repos.pageViews.touchLastSeen(contactId, latest, LAST_SEEN_INTERVAL_MS);
    if (!tracking.firstViewAt) await this.repos.siteTracking.markFirstView(tracking.projectId, now);
    await this.contactChanged?.(tracking.projectId, contactId);
    return stored;
  }

  /**
   * Where a click in an email goes: the same URL, with a link token when it
   * leads to one of the workspace's domains and the recipient is a contact.
   * Anything unexpected leaves the URL as it is: a redirect must not break
   * over tracking.
   */
  async clickDestination(campaignId: number, email: string, url: string, now: Date = new Date()): Promise<string> {
    try {
      const campaign = await this.repos.campaigns.findById(campaignId);
      if (!campaign) return url;
      const tracking = await this.repos.siteTracking.findByProject(campaign.projectId);
      if (!tracking || !siteOriginAllowed(new URL(url).origin, tracking.domains)) return url;
      const contact = await this.repos.contacts.findByEmailAnyCase(campaign.projectId, email);
      if (!contact) return url;
      const token = await sealSiteLinkToken({ projectId: campaign.projectId, contactId: contact.id }, this.settings.linkSigningSecret, now);
      return withSiteLinkToken(url, token);
    } catch {
      return url;
    }
  }
}
