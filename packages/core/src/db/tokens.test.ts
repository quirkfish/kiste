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

describe("Token anlegen", () => {
  test("Format kiste_ + 32 Byte base64url; nur der SHA-256 liegt in der Datenbank, das Präfix sichtbar", () => {
    const { token, apiToken } = createApiToken(db, {
      userId: bot,
      name: "  ComfyUI-Lauf  ",
      scopes: ["comment", "read", "read"],
    });
    expect(token).toMatch(/^kiste_[A-Za-z0-9_-]{43}$/);
    expect(apiToken).toMatchObject({
      userId: bot,
      name: "ComfyUI-Lauf",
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

  test("Projekte per ID oder Slug, gespeichert als IDs; unbekannte sind ungültig", () => {
    const a = createProject(db, { name: "Space Boys" });
    const b = createProject(db, { name: "Kiste" });
    const { apiToken } = createApiToken(db, {
      userId: bot,
      name: "x",
      scopes: ["read"],
      projects: ["space-boys", b.id, a.id],
    });
    expect(apiToken.projectIds).toEqual([a.id, b.id]);
    expect(() =>
      createApiToken(db, { userId: bot, name: "x", scopes: ["read"], projects: ["gibts-nicht"] }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(listApiTokens(db, bot)).toHaveLength(1);
  });

  test.each([
    ["ohne Scope", { scopes: [] }, "invalid"],
    ["unbekannter Scope", { scopes: ["admin"] }, "invalid"],
    ["leerer Name", { name: " " }, "invalid"],
    ["zu langer Name", { name: "x".repeat(101) }, "invalid"],
    ["Ablauf in der Vergangenheit", { expiresAt: at(-1) }, "invalid"],
    ["Ablauf jetzt", { expiresAt: t0 }, "invalid"],
    ["unbekannter Benutzer", { userId: "gibts-nicht" }, "not_found"],
  ])("%s → %s", (_, patch, code) => {
    const input = { userId: bot, name: "x", scopes: ["read"], ...patch };
    // biome-ignore lint/suspicious/noExplicitAny: absichtlich ungültige Eingaben, wie sie über die API kämen.
    expect(() => createApiToken(db, input as any, t0)).toThrow(expect.objectContaining({ code }));
  });

  test("kein Token für deaktivierte Benutzer", () => {
    db.$client.prepare("update users set disabled_at = 1 where id = ?").run(bot);
    expect(() => createApiToken(db, { userId: bot, name: "x", scopes: ["read"] })).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
  });
});

describe("Token prüfen", () => {
  test("gültig: Benutzer und Token; unbekannt, widerrufen, abgelaufen, deaktiviert → undefined", () => {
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
    expect(verifyApiToken(db, "kiste_falsch", t0)).toBeUndefined();
    expect(verifyApiToken(db, "", t0)).toBeUndefined();
    expect(verifyApiToken(db, revoked.token, t0)).toBeUndefined();

    expect(verifyApiToken(db, expiring.token, at(MINUTE - 1))).toBeDefined();
    expect(verifyApiToken(db, expiring.token, at(MINUTE))).toBeUndefined();

    db.$client.prepare("update users set disabled_at = 1 where id = ?").run(bot);
    expect(verifyApiToken(db, valid.token, t0)).toBeUndefined();
  });

  test("last_used_at höchstens einmal pro Minute", () => {
    const { token, apiToken } = createApiToken(db, { userId: bot, name: "a", scopes: ["read"] });
    expect(lastUsed(apiToken.id)).toBeUndefined();
    expect(verifyApiToken(db, token, t0)?.apiToken.lastUsedAt).toEqual(t0);
    expect(lastUsed(apiToken.id)).toBe(t0.getTime());
    verifyApiToken(db, token, at(MINUTE - 1));
    expect(lastUsed(apiToken.id)).toBe(t0.getTime());
    verifyApiToken(db, token, at(MINUTE));
    expect(lastUsed(apiToken.id)).toBe(at(MINUTE).getTime());
  });

  test("per ID (Aussteller vorsignierter URLs): dieselben Regeln, last_used_at bleibt", () => {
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
    expect(getUsableApiToken(db, "gibts-nicht", t0)).toBeUndefined();
    expect(getUsableApiToken(db, revoked.apiToken.id, t0)).toBeUndefined();
    expect(getUsableApiToken(db, expiring.apiToken.id, at(MINUTE - 1))).toBeDefined();
    expect(getUsableApiToken(db, expiring.apiToken.id, at(MINUTE))).toBeUndefined();

    expect(getActiveUser(db, bot)?.handle).toBe("comfy-bot");
    db.$client.prepare("update users set disabled_at = 1 where id = ?").run(bot);
    expect(getUsableApiToken(db, valid.apiToken.id, t0)).toBeUndefined();
    expect(getActiveUser(db, bot)).toBeUndefined();
    expect(getActiveUser(db, "gibts-nicht")).toBeUndefined();
  });
});

describe("Tokens auflisten und widerrufen", () => {
  test("eigene Tokens, neueste zuerst, auch widerrufene; fremde gelten als nicht gefunden", () => {
    const other = createAgent(db, { handle: "other-bot", name: "Other" }).id;
    const first = createApiToken(db, { userId: bot, name: "eins", scopes: ["read"] });
    const second = createApiToken(db, { userId: bot, name: "zwei", scopes: ["write"] });
    const foreign = createApiToken(db, { userId: other, name: "fremd", scopes: ["read"] });

    const revoked = revokeApiToken(db, bot, first.apiToken.id, t0);
    expect(revoked.revokedAt).toEqual(t0);
    // Nochmals widerrufen ändert nichts.
    expect(revokeApiToken(db, bot, first.apiToken.id, at(MINUTE)).revokedAt).toEqual(t0);
    expect(() => revokeApiToken(db, bot, foreign.apiToken.id)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(verifyApiToken(db, foreign.token)).toBeDefined();

    expect(listApiTokens(db, bot).map((t) => [t.name, t.revokedAt !== null])).toEqual([
      ["zwei", false],
      ["eins", true],
    ]);
    expect(listApiTokens(db, other).map((t) => t.id)).toEqual([foreign.apiToken.id]);
    expect(second.apiToken.id).not.toBe(first.apiToken.id);
  });
});

describe("Projektbeschränkung", () => {
  function seed() {
    const a = createProject(db, { name: "Space Boys" });
    const b = createProject(db, { name: "Geheim" });
    const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
    const anker = createAsset(db, { project: a.id, name: "Anker" });
    const tresor = createAsset(db, { project: b.id, name: "Tresor" });
    createVersion(db, { assetId: anker.id, files });
    createVersion(db, { assetId: tresor.id, files });
    setAssetTags(db, anker.id, ["schiff"]);
    setAssetTags(db, tresor.id, ["geheim", "schiff"]);
    return { a, b, anker, tresor, allowed: [a.id] };
  }

  test("Listen, Suche und Tags zeigen nur erlaubte Projekte; ein fremdes Projekt gilt als nicht gefunden", () => {
    const { a, b, anker, tresor, allowed } = seed();
    expect(listProjects(db, { ids: allowed }).map((p) => p.slug)).toEqual(["space-boys"]);
    expect(listProjects(db).map((p) => p.slug)).toEqual(["geheim", "space-boys"]);

    expect(listAssets(db, { projectIds: allowed }).items.map((x) => x.id)).toEqual([anker.id]);
    expect(searchAssets(db, { projectIds: allowed }).items.map((x) => x.id)).toEqual([anker.id]);
    expect(searchAssets(db, { q: "tresor", projectIds: allowed }).items).toEqual([]);
    expect(searchAssets(db, { q: "tresor" }).items.map((x) => x.id)).toEqual([tresor.id]);
    expect(suggestTags(db, "", 20, allowed)).toEqual([{ name: "schiff", count: 1 }]);
    expect(suggestTags(db).map((t) => t.name)).toEqual(["schiff", "geheim"]);

    // Fremd und unbekannt sehen gleich aus.
    const notFound = { code: "not_found", message: "Projekt nicht gefunden" };
    for (const project of [b.id, b.slug, "gibts-nicht"]) {
      expect(() => getProject(db, project, allowed)).toThrow(expect.objectContaining(notFound));
      expect(() => listAssets(db, { project, projectIds: allowed })).toThrow(
        expect.objectContaining(notFound),
      );
      expect(() => searchAssets(db, { project, projectIds: allowed })).toThrow(
        expect.objectContaining(notFound),
      );
    }
    expect(getProject(db, a.slug, allowed).id).toBe(a.id);
    expect(() => getAssetByRef(db, "geheim/tresor", allowed)).toThrow(
      expect.objectContaining({
        code: "not_found",
        message: "Asset „geheim/tresor“ nicht gefunden",
      }),
    );
    expect(getAssetByRef(db, "geheim/tresor").id).toBe(tresor.id);
  });

  test("owningProjectId: Projekt, Asset, Kandidaten-Set und Kommentar; unbekannt → undefined", () => {
    const { a, b, anker, tresor } = seed();
    const comment = createComment(
      db,
      { userId: null, mayModerate: true },
      {
        assetId: tresor.id,
        body: "Hallo",
      },
    );
    expect(owningProjectId(db, "project", a.slug)).toBe(a.id);
    expect(owningProjectId(db, "project", b.id)).toBe(b.id);
    expect(owningProjectId(db, "asset", anker.id)).toBe(a.id);
    expect(owningProjectId(db, "comment", comment.id)).toBe(b.id);
    const set = createCandidateSet(db, { project: b.id, name: "Lauf" });
    expect(owningProjectId(db, "candidate_set", set.id)).toBe(b.id);
    // Ein normales Asset ist kein Kandidaten-Set.
    expect(owningProjectId(db, "candidate_set", anker.id)).toBeUndefined();
    for (const kind of ["project", "asset", "candidate_set", "comment"] as const) {
      expect(owningProjectId(db, kind, "gibts-nicht")).toBeUndefined();
    }
  });
});
