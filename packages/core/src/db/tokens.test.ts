import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import {
  createAgent,
  createApiToken,
  createAsset,
  createCandidateSet,
  createComment,
  createProject,
  createVersion,
  type Db,
  getActiveUser,
  getApiToken,
  getAssetByRef,
  getProject,
  getUsableApiToken,
  listApiTokens,
  listAssets,
  listProjects,
  openDb,
  owningProjectId,
  registerBlob,
  revokeApiToken,
  searchAssets,
  setAssetTags,
  suggestTags,
  verifyApiToken,
} from "./index.ts";

const MINUTE = 60 * 1000;
const t0 = new Date("2026-10-19T12:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

let db: Db;
let bot: string;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-tokens-")), "data"));
  bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" }).id;
});

const lastUsed = (id: string) => getApiToken(db, id).lastUsedAt?.getTime();

describe("Creating tokens", () => {
  test("format kiste_ + 32 bytes base64url; only the SHA-256 is in the database, the prefix visible", () => {
    const { token, apiToken } = createApiToken(db, {
      userId: bot,
      name: "  ComfyUI-Run  ",
      scopes: ["comment", "read", "read"],
    });
    expect(token).toMatch(/^kiste_[A-Za-z0-9_-]{43}$/);
    expect(apiToken).toMatchObject({
      userId: bot,
      name: "ComfyUI-Run",
      prefix: token.slice(6, 14),
      scopes: ["read", "comment"],
      projectIds: [],
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
    });
    expect(apiToken).not.toHaveProperty("tokenSha256");

    const rows = db.$client.prepare("select * from api_tokens").all();
    expect(rows).toEqual([
      expect.objectContaining({
        token_sha256: createHash("sha256").update(token).digest("hex"),
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(JSON.stringify(rows)).not.toContain(token.slice(6));
  });

  test("projects by ID or slug, stored as IDs; unknown ones are invalid", () => {
    const a = createProject(db, { name: "Moonbase" });
    const b = createProject(db, { name: "Kiste" });
    const { apiToken } = createApiToken(db, {
      userId: bot,
      name: "x",
      scopes: ["read"],
      projects: ["moonbase", b.id, a.id],
    });
    expect(apiToken.projectIds).toEqual([a.id, b.id]);
    expect(() =>
      createApiToken(db, {
        userId: bot,
        name: "x",
        scopes: ["read"],
        projects: ["does-not-exist"],
      }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(listApiTokens(db, bot)).toHaveLength(1);
  });

  test.each([
    ["without a scope", { scopes: [] }, "invalid"],
    ["unknown scope", { scopes: ["admin"] }, "invalid"],
    ["empty name", { name: " " }, "invalid"],
    ["name too long", { name: "x".repeat(101) }, "invalid"],
    ["expiry in the past", { expiresAt: at(-1) }, "invalid"],
    ["expiry now", { expiresAt: t0 }, "invalid"],
    ["unknown user", { userId: "does-not-exist" }, "not_found"],
  ])("%s → %s", (_, patch, code) => {
    const input = { userId: bot, name: "x", scopes: ["read"], ...patch };
    // biome-ignore lint/suspicious/noExplicitAny: deliberately invalid input, as it would come via the API.
    expect(() => createApiToken(db, input as any, t0)).toThrow(expect.objectContaining({ code }));
  });

  test("no token for disabled users", () => {
    db.$client.prepare("update users set disabled_at = 1 where id = ?").run(bot);
    expect(() => createApiToken(db, { userId: bot, name: "x", scopes: ["read"] })).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
  });
});

describe("Verifying tokens", () => {
  test("valid: user and token; unknown, revoked, expired, disabled → undefined", () => {
    const valid = createApiToken(db, { userId: bot, name: "a", scopes: ["read"] }, t0);
    const expiring = createApiToken(
      db,
      { userId: bot, name: "b", scopes: ["read"], expiresAt: at(MINUTE) },
      t0,
    );
    const revoked = createApiToken(db, { userId: bot, name: "c", scopes: ["read"] }, t0);
    revokeApiToken(db, bot, revoked.apiToken.id, t0);

    expect(verifyApiToken(db, valid.token, t0)).toMatchObject({
      apiToken: { id: valid.apiToken.id, scopes: ["read"] },
      user: { id: bot, handle: "comfy-bot", kind: "agent", isAdmin: false },
    });
    expect(verifyApiToken(db, `${valid.token}x`, t0)).toBeUndefined();
    expect(verifyApiToken(db, "kiste_wrong", t0)).toBeUndefined();
    expect(verifyApiToken(db, "", t0)).toBeUndefined();
    expect(verifyApiToken(db, revoked.token, t0)).toBeUndefined();

    expect(verifyApiToken(db, expiring.token, at(MINUTE - 1))).toBeDefined();
    expect(verifyApiToken(db, expiring.token, at(MINUTE))).toBeUndefined();

    db.$client.prepare("update users set disabled_at = 1 where id = ?").run(bot);
    expect(verifyApiToken(db, valid.token, t0)).toBeUndefined();
  });

  test("last_used_at at most once per minute", () => {
    const { token, apiToken } = createApiToken(db, { userId: bot, name: "a", scopes: ["read"] });
    expect(lastUsed(apiToken.id)).toBeUndefined();
    expect(verifyApiToken(db, token, t0)?.apiToken.lastUsedAt).toEqual(t0);
    expect(lastUsed(apiToken.id)).toBe(t0.getTime());
    verifyApiToken(db, token, at(MINUTE - 1));
    expect(lastUsed(apiToken.id)).toBe(t0.getTime());
    verifyApiToken(db, token, at(MINUTE));
    expect(lastUsed(apiToken.id)).toBe(at(MINUTE).getTime());
  });

  test("by ID (issuer of presigned URLs): the same rules, last_used_at stays", () => {
    const valid = createApiToken(db, { userId: bot, name: "a", scopes: ["write"] }, t0);
    const expiring = createApiToken(
      db,
      { userId: bot, name: "b", scopes: ["read"], expiresAt: at(MINUTE) },
      t0,
    );
    const revoked = createApiToken(db, { userId: bot, name: "c", scopes: ["read"] }, t0);
    revokeApiToken(db, bot, revoked.apiToken.id, t0);

    expect(getUsableApiToken(db, valid.apiToken.id, t0)).toMatchObject({
      apiToken: { id: valid.apiToken.id, scopes: ["write"] },
      user: { id: bot, handle: "comfy-bot", kind: "agent" },
    });
    expect(lastUsed(valid.apiToken.id)).toBeUndefined();
    expect(getUsableApiToken(db, "does-not-exist", t0)).toBeUndefined();
    expect(getUsableApiToken(db, revoked.apiToken.id, t0)).toBeUndefined();
    expect(getUsableApiToken(db, expiring.apiToken.id, at(MINUTE - 1))).toBeDefined();
    expect(getUsableApiToken(db, expiring.apiToken.id, at(MINUTE))).toBeUndefined();

    expect(getActiveUser(db, bot)?.handle).toBe("comfy-bot");
    db.$client.prepare("update users set disabled_at = 1 where id = ?").run(bot);
    expect(getUsableApiToken(db, valid.apiToken.id, t0)).toBeUndefined();
    expect(getActiveUser(db, bot)).toBeUndefined();
    expect(getActiveUser(db, "does-not-exist")).toBeUndefined();
  });
});

describe("Listing and revoking tokens", () => {
  test("own tokens, newest first, revoked ones too; others' count as not found", () => {
    const other = createAgent(db, { handle: "other-bot", name: "Other" }).id;
    const first = createApiToken(db, { userId: bot, name: "one", scopes: ["read"] });
    const second = createApiToken(db, { userId: bot, name: "two", scopes: ["write"] });
    const foreign = createApiToken(db, { userId: other, name: "fremd", scopes: ["read"] });

    const revoked = revokeApiToken(db, bot, first.apiToken.id, t0);
    expect(revoked.revokedAt).toEqual(t0);
    // Revoking again changes nothing.
    expect(revokeApiToken(db, bot, first.apiToken.id, at(MINUTE)).revokedAt).toEqual(t0);
    expect(() => revokeApiToken(db, bot, foreign.apiToken.id)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(verifyApiToken(db, foreign.token)).toBeDefined();

    expect(listApiTokens(db, bot).map((t) => [t.name, t.revokedAt !== null])).toEqual([
      ["two", false],
      ["one", true],
    ]);
    expect(listApiTokens(db, other).map((t) => t.id)).toEqual([foreign.apiToken.id]);
    expect(second.apiToken.id).not.toBe(first.apiToken.id);
  });
});

describe("Project restriction", () => {
  function seed() {
    const a = createProject(db, { name: "Moonbase" });
    const b = createProject(db, { name: "Secret" });
    const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
    const anchor = createAsset(db, { project: a.id, name: "Anchor" });
    const vault = createAsset(db, { project: b.id, name: "Vault" });
    createVersion(db, { assetId: anchor.id, files });
    createVersion(db, { assetId: vault.id, files });
    setAssetTags(db, anchor.id, ["ship"]);
    setAssetTags(db, vault.id, ["secret", "ship"]);
    return { a, b, anchor, vault, allowed: [a.id] };
  }

  test("lists, search and tags show only allowed projects; a foreign project counts as not found", () => {
    const { a, b, anchor, vault, allowed } = seed();
    expect(listProjects(db, { ids: allowed }).map((p) => p.slug)).toEqual(["moonbase"]);
    expect(listProjects(db).map((p) => p.slug)).toEqual(["moonbase", "secret"]);

    expect(listAssets(db, { projectIds: allowed }).items.map((x) => x.id)).toEqual([anchor.id]);
    expect(searchAssets(db, { projectIds: allowed }).items.map((x) => x.id)).toEqual([anchor.id]);
    expect(searchAssets(db, { q: "vault", projectIds: allowed }).items).toEqual([]);
    expect(searchAssets(db, { q: "vault" }).items.map((x) => x.id)).toEqual([vault.id]);
    expect(suggestTags(db, "", 20, allowed)).toEqual([{ name: "ship", count: 1 }]);
    expect(suggestTags(db).map((t) => t.name)).toEqual(["ship", "secret"]);

    // Foreign and unknown look the same.
    const notFound = { code: "not_found", message: "Project not found" };
    for (const project of [b.id, b.slug, "does-not-exist"]) {
      expect(() => getProject(db, project, allowed)).toThrow(expect.objectContaining(notFound));
      expect(() => listAssets(db, { project, projectIds: allowed })).toThrow(
        expect.objectContaining(notFound),
      );
      expect(() => searchAssets(db, { project, projectIds: allowed })).toThrow(
        expect.objectContaining(notFound),
      );
    }
    expect(getProject(db, a.slug, allowed).id).toBe(a.id);
    expect(() => getAssetByRef(db, "secret/vault", allowed)).toThrow(
      expect.objectContaining({
        code: "not_found",
        message: 'Asset "secret/vault" not found',
      }),
    );
    expect(getAssetByRef(db, "secret/vault").id).toBe(vault.id);
  });

  test("owningProjectId: project, asset, candidate set and comment; unknown → undefined", () => {
    const { a, b, anchor, vault } = seed();
    const comment = createComment(
      db,
      { userId: null, mayModerate: true },
      {
        assetId: vault.id,
        body: "Hello",
      },
    );
    expect(owningProjectId(db, "project", a.slug)).toBe(a.id);
    expect(owningProjectId(db, "project", b.id)).toBe(b.id);
    expect(owningProjectId(db, "asset", anchor.id)).toBe(a.id);
    expect(owningProjectId(db, "comment", comment.id)).toBe(b.id);
    const set = createCandidateSet(db, { project: b.id, name: "Run" });
    expect(owningProjectId(db, "candidate_set", set.id)).toBe(b.id);
    // A normal asset is not a candidate set.
    expect(owningProjectId(db, "candidate_set", anchor.id)).toBeUndefined();
    for (const kind of ["project", "asset", "candidate_set", "comment"] as const) {
      expect(owningProjectId(db, kind, "does-not-exist")).toBeUndefined();
    }
  });
});
