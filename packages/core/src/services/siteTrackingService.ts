// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { randomBytes } from "node:crypto";
import { AccessGuard } from "../access";
import type { Caller } from "../caller";
import { NotFoundError } from "../errors";
import type { IProjectRepository, ISiteTrackingRepository } from "../ports";
import { isSiteKey, SITE_KEY_PREFIX, SiteDomainsSchema, type SiteTracking } from "../site-tracking";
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

export interface SiteTrackingRepositories {
  projects: Pick<IProjectRepository, "findById">;
  siteTracking: ISiteTrackingRepository;
}

/**
 * The install screen's settings: the site key and the allowed domains. The
 * row is made on first look, so a project never has to "turn tracking on"
 * before it sees its snippet; nothing is accepted until a domain is listed.
 */
export class SiteTrackingService {
  private readonly access: AccessGuard;

  constructor(
    private readonly repos: SiteTrackingRepositories,
    access?: AccessGuard,
    private readonly newKey: () => string = generateSiteKey,
  ) {
    this.access = access ?? new AccessGuard(repos.projects);
  }

  async get(caller: Caller, projectId: number): Promise<SiteTracking> {
    await this.access.requireProject(caller, projectId, "read");
    return (await this.repos.siteTracking.findByProject(projectId)) ?? this.repos.siteTracking.create(projectId, this.newKey());
  }

  /** A new key: the old one stops working at once, so the snippet on the site must be updated. */
  async rotateKey(caller: Caller, projectId: number): Promise<SiteTracking> {
    await this.access.requireProject(caller, projectId, "write");
    const key = this.newKey();
    return (await this.repos.siteTracking.setKey(projectId, key)) ?? this.repos.siteTracking.create(projectId, key);
  }

  async setDomains(caller: Caller, projectId: number, rawInput: unknown): Promise<SiteTracking> {
    await this.access.requireProject(caller, projectId, "write");
    const { domains } = parseInput(SiteDomainsSchema, rawInput);
    const existing = (await this.repos.siteTracking.findByProject(projectId)) ?? (await this.repos.siteTracking.create(projectId, this.newKey()));
    const saved = await this.repos.siteTracking.setDomains(existing.projectId, domains);
    if (!saved) throw new NotFoundError("Workspace");
    return saved;
  }

  /** For the public collect route: the settings behind a key, or null for anything else. No caller: the key is the credential. */
  async resolveKey(key: unknown): Promise<SiteTracking | null> {
    if (!isSiteKey(key)) return null;
    return this.repos.siteTracking.findByKey(key);
  }
}
