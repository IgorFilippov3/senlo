import { describe, it, expect, vi } from "vitest";
import { AuthService } from "../services/authService";
import { NotFoundError, UnauthorizedError } from "../errors";
import type { ApiPrincipal, BearerRequest, BearerTokenVerifier } from "../api-principal";
import { apiKeyPrefix, generateApiKey, hashApiKey } from "../api-key";
import type { ApiKey } from "../domain";

const hashed: ApiKey & { keyHash: string } = {
  id: 1, projectId: 1, name: "new", prefix: "snl_newnewne", permissions: ["send", "manage"], keyHash: hashApiKey("snl_newnewnew"), createdAt: new Date(),
};
const legacy: ApiKey & { key: string } = {
  id: 2, projectId: 1, name: "old", prefix: "old-plain-ke", permissions: ["send"], key: "old-plain-key", createdAt: new Date(),
};

function repo() {
  return {
    findByHash: vi.fn(async (h: string) => (h === hashed.keyHash ? hashed : null)),
    findLegacyByKey: vi.fn(async (k: string) => (k === legacy.key ? legacy : null)),
    findByProject: async () => [],
    findById: async () => null,
    create: async () => hashed,
    updateLastUsed: vi.fn(async () => {}),
    delete: async () => {},
  };
}

const project = { id: 1, name: "My app", createdAt: new Date(), updatedAt: new Date() };
const projects = { findById: vi.fn(async (id: number) => (id === 1 ? project : null)) };

describe("API key hashing", () => {
  it("hashes deterministically and keeps a 12-character prefix", () => {
    const key = generateApiKey();
    expect(hashApiKey(key)).toBe(hashApiKey(key));
    expect(hashApiKey(key)).not.toContain(key.slice(4, 12));
    expect(apiKeyPrefix(key)).toBe(key.slice(0, 12));
    expect(apiKeyPrefix(key)).toMatch(/^snl_[a-z2-7]{8}$/);
  });
});

describe("AuthService.validateApiKey", () => {
  it("matches a hashed key by its hash and touches lastUsedAt", async () => {
    const r = repo();
    const service = new AuthService(r, projects);
    expect(await service.validateApiKey("snl_newnewnew")).toBe(hashed);
    expect(r.findLegacyByKey).not.toHaveBeenCalled();
    expect(r.updateLastUsed).toHaveBeenCalledWith(1);
  });

  it("still accepts a key stored in the clear from before hashing", async () => {
    const r = repo();
    expect(await new AuthService(r, projects).validateApiKey("old-plain-key")).toBe(legacy);
    expect(r.findByHash).toHaveBeenCalledWith(hashApiKey("old-plain-key"));
  });

  it("rejects an unknown key and a near miss", async () => {
    const service = new AuthService(repo(), projects);
    expect(await service.validateApiKey("snl_newnewnex")).toBeNull();
    expect(await service.validateApiKey("")).toBeNull();
  });
});

/** A request with the given client label and headers. */
const request = (client: string | null = null, headers: Record<string, string> = {}): BearerRequest => ({
  client,
  header: (name) => headers[name.toLowerCase()] ?? null,
});

const oauthPrincipal: ApiPrincipal = {
  projectId: 1,
  permissions: ["manage"],
  source: "oauth",
  actor: { userId: "user_1" },
  client: "mcp/0.2.0",
};

describe("AuthService.resolvePrincipal", () => {
  it("turns a key into a principal of its project, with its permissions and the client label", async () => {
    const service = new AuthService(repo(), projects);
    expect(await service.resolvePrincipal("snl_newnewnew", request("mcp/1.0.0"))).toEqual({
      projectId: 1,
      permissions: ["send", "manage"],
      source: "api_key",
      actor: { apiKeyId: 1 },
      client: "mcp/1.0.0",
    });
  });

  it("returns null for an unknown key", async () => {
    expect(await new AuthService(repo(), projects).resolvePrincipal("snl_nope", request())).toBeNull();
  });

  it("asks the host's verifiers, in order, for a token that is no key, with the request", async () => {
    const first = vi.fn<BearerTokenVerifier>(async () => null);
    const second = vi.fn<BearerTokenVerifier>(async (_token, req) =>
      req.header("Senlo-Mcp-Secret") === "s" ? { ...oauthPrincipal, client: req.client } : null,
    );
    const service = new AuthService(repo(), projects, [first, second]);
    const req = request("mcp/0.2.0", { "senlo-mcp-secret": "s" });
    expect(await service.resolvePrincipal("eyJ.jwt.sig", req)).toEqual(oauthPrincipal);
    expect(first).toHaveBeenCalledWith("eyJ.jwt.sig", req);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("never asks the verifiers when the token is a key", async () => {
    const verifier = vi.fn<BearerTokenVerifier>(async () => oauthPrincipal);
    const principal = await new AuthService(repo(), projects, [verifier]).resolvePrincipal("snl_newnewnew", request());
    expect(principal?.source).toBe("api_key");
    expect(verifier).not.toHaveBeenCalled();
  });

  it("returns null when no verifier takes the token", async () => {
    const service = new AuthService(repo(), projects, [async () => null]);
    expect(await service.resolvePrincipal("eyJ.jwt.sig", request())).toBeNull();
  });

  it("lets a verifier refuse a token with its own error", async () => {
    const refuse: BearerTokenVerifier = async () => {
      throw new UnauthorizedError("The access token has expired.", "Reconnect.");
    };
    const second = vi.fn<BearerTokenVerifier>(async () => oauthPrincipal);
    const service = new AuthService(repo(), projects, [refuse, second]);
    await expect(service.resolvePrincipal("eyJ.jwt.sig", request())).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      hint: "Reconnect.",
    });
    expect(second).not.toHaveBeenCalled();
  });
});

describe("AuthService.describePrincipal", () => {
  const principal = {
    projectId: 1,
    permissions: ["send", "manage"] as const,
    source: "api_key" as const,
    actor: { apiKeyId: 1 },
    client: null,
  };

  it("shows the project, permissions and the key without its secret", async () => {
    const r = { ...repo(), findById: vi.fn(async () => hashed) };
    const me = await new AuthService(r, projects).describePrincipal(principal);
    expect(me).toEqual({
      project: { id: 1, name: "My app" },
      permissions: ["send", "manage"],
      auth: { source: "api_key", apiKey: { id: 1, name: "new", prefix: "snl_newnewne" }, client: null },
    });
    expect(JSON.stringify(me)).not.toContain(hashed.keyHash);
  });

  it("is a 404 when the key's project is gone", async () => {
    await expect(
      new AuthService(repo(), projects).describePrincipal({ ...principal, projectId: 99 }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
