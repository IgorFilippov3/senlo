// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { randomBytes } from "node:crypto";
import { AccessGuard } from "../access";
import type { Caller } from "../caller";
import type { ResolveBaseUrl } from "../base-url";
import type { MailSettings } from "../config";
import { NotFoundError } from "../errors";
import type { IProjectRepository, ISiteTrackingRepository } from "../ports";
import { isSiteKey, SITE_KEY_PREFIX, SiteDomainsSchema, type SiteTracking, type SiteTrackingView } from "../site-tracking";
import { siteIdentitySecret } from "../site-tokens";
import { parseInput } from "../validation";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/**
 * `pk_` and 24 base32 characters (120 bits). It is public, so the bits only
 * keep one project's key from being guessed into another's; the alphabet has
 * 32 symbols, so a byte modulo its length is unbiased.
 */
export function generateSiteKey(): string {
  const bytes = randomBytes(24);
  let value = "";
  for (let i = 0; i < bytes.length; i++) value += ALPHABET.charAt(bytes[i] % ALPHABET.length);
  return `${SITE_KEY_PREFIX}${value}`;
}

export function generateIdentitySalt(): string {
  return randomBytes(16).toString("hex");
}

/** Where hosts serve `@senlo/tracker`'s script (its `TRACKER_PATH`). */
export const TRACKER_SCRIPT_PATH = "/s.js";

export interface SiteTrackingRepositories {
  projects: Pick<IProjectRepository, "findById">;
  siteTracking: ISiteTrackingRepository;
}

/**
 * The install screen's settings: the site key, the identity secret and the
 * allowed domains. The row is made on first look, so a project never has to
 * "turn tracking on" before it sees its snippet; nothing is accepted until a
 * domain is listed.
 */
export class SiteTrackingService {
  private readonly access: AccessGuard;

  private readonly generate: { key: () => string; salt: () => string };
  private readonly baseUrl: ResolveBaseUrl;

  constructor(
    private readonly repos: SiteTrackingRepositories,
    private readonly settings: Pick<MailSettings, "linkSigningSecret" | "appUrl">,
    access?: AccessGuard,
    options: { generate?: { key: () => string; salt: () => string }; resolveBaseUrl?: ResolveBaseUrl } = {},
  ) {
    this.access = access ?? new AccessGuard(repos.projects);
    this.generate = options.generate ?? { key: generateSiteKey, salt: generateIdentitySalt };
    this.baseUrl = options.resolveBaseUrl ?? (async () => settings.appUrl);
  }

  private async view(row: SiteTracking): Promise<SiteTrackingView> {
    const { identitySalt, ...rest } = row;
    const [identitySecret, base] = await Promise.all([
      siteIdentitySecret(identitySalt, this.settings.linkSigningSecret),
      this.baseUrl(row.projectId),
    ]);
    return { ...rest, identitySecret, scriptUrl: `${base.replace(/\/+$/, "")}${TRACKER_SCRIPT_PATH}` };
  }

  private async ensure(projectId: number): Promise<SiteTracking> {
    return (
      (await this.repos.siteTracking.findByProject(projectId)) ??
      this.repos.siteTracking.create(projectId, this.generate.key(), this.generate.salt())
    );
  }

  async get(caller: Caller, projectId: number): Promise<SiteTrackingView> {
    await this.access.requireProject(caller, projectId, "read");
    return this.view(await this.ensure(projectId));
  }

  /** A new key: the old one stops working at once, so the snippet on the site must be updated. */
  async rotateKey(caller: Caller, projectId: number): Promise<SiteTrackingView> {
    await this.access.requireProject(caller, projectId, "write");
    await this.ensure(projectId);
    const saved = await this.repos.siteTracking.setKey(projectId, this.generate.key());
    if (!saved) throw new NotFoundError("Workspace");
    return this.view(saved);
  }

  /** A new identity secret: tokens the user's server made with the old one stop recognising anyone. */
  async rotateIdentitySecret(caller: Caller, projectId: number): Promise<SiteTrackingView> {
    await this.access.requireProject(caller, projectId, "write");
    await this.ensure(projectId);
    const saved = await this.repos.siteTracking.setIdentitySalt(projectId, this.generate.salt());
    if (!saved) throw new NotFoundError("Workspace");
    return this.view(saved);
  }

  async setDomains(caller: Caller, projectId: number, rawInput: unknown): Promise<SiteTrackingView> {
    await this.access.requireProject(caller, projectId, "write");
    const { domains } = parseInput(SiteDomainsSchema, rawInput);
    await this.ensure(projectId);
    const saved = await this.repos.siteTracking.setDomains(projectId, domains);
    if (!saved) throw new NotFoundError("Workspace");
    return this.view(saved);
  }

  /** For the collect route: the settings behind a key, or null for anything else. No caller: the key is the credential. */
  async resolveKey(key: unknown): Promise<SiteTracking | null> {
    if (!isSiteKey(key)) return null;
    return this.repos.siteTracking.findByKey(key);
  }
}
