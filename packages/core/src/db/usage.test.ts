import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import {
  assetUsage,
  createAsset,
  createProject,
  createVersion,
  type Db,
  getAsset,
  getProject,
  openDb,
  registerBlob,
  searchAssets,
  syncUsage,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-usage-")), "data"));
});

const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];

/** Anker mit zwei Versionen, Kabine mit einer, dazu Boje (nie gemeldet). */
function seed() {
  const p = createProject(db, { name: "Space Boys" });
  registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  const anker = createAsset(db, { project: p.id, name: "Anker" });
  const kabine = createAsset(db, { project: p.id, name: "Kabine" });
  const boje = createAsset(db, { project: p.id, name: "Boje" });
  createVersion(db, { assetId: anker.id, files });
  createVersion(db, { assetId: anker.id, files });
  createVersion(db, { assetId: kabine.id, files });
  createVersion(db, { assetId: boje.id, files });
  return { project: p, anker, kabine, boje };
}

const state = (id: string) => getAsset(db, id).usage;
const auditCount = () =>
  db.$client
    .prepare("SELECT count(*) AS n FROM audit_events WHERE action = 'usage.synced'")
    .get() as {
    n: number;
  };
const audit = {
  auth: "admin" as const,
  actorId: null,
  tokenId: null,
  via: "direct" as const,
  requestId: null,
};

test("ein Sync macht Assets zu „im Spiel“, ein späterer ohne sie zu „nicht mehr“; nie gemeldete bleiben `never`", () => {
  const { project, anker, kabine, boje } = seed();
  const first = syncUsage(db, project.slug, [
    { asset: "anker", version: 1, path: "assets/anker.png" },
    { asset: "kabine", version: 1, path: "assets/kabine.png", modified: true },
  ]);
  expect(first).toMatchObject({ added: 2, removed: 0, changed: 0, unchanged: 0 });
  expect(state(anker.id)).toEqual({ state: "in_game", versions: [1], modified: false });
  expect(state(kabine.id)).toEqual({ state: "in_game", versions: [1], modified: true });
  expect(state(boje.id)).toEqual({ state: "never", versions: [], modified: false });
  expect(getProject(db, project.slug).usageSyncedAt).toEqual(first.syncedAt);

  const second = syncUsage(db, project.slug, [
    { asset: "anker", version: 2, path: "assets/anker.png" },
  ]);
  expect(second).toMatchObject({ added: 1, removed: 1, changed: 0, unchanged: 0 });
  expect(state(anker.id)).toEqual({ state: "in_game", versions: [2], modified: false });
  expect(state(kabine.id)).toEqual({ state: "left_game", versions: [], modified: false });

  // Der Verlauf: v2 offen, v1 geschlossen.
  const { items } = assetUsage(db, anker.id);
  expect(items.map((r) => [r.version, r.until === null])).toEqual([
    [2, true],
    [1, false],
  ]);
});

test("dieselbe Liste zweimal ändert nichts und schreibt kein zweites Protokoll; `modified` allein zählt als geändert", () => {
  const { project, kabine } = seed();
  const list = [{ asset: "kabine", version: 1, path: "kabine.png" }];
  syncUsage(db, project.slug, list, { audit });
  expect(syncUsage(db, project.slug, list, { audit })).toMatchObject({
    added: 0,
    removed: 0,
    changed: 0,
    unchanged: 1,
  });
  expect(auditCount().n).toBe(1);
  expect(
    syncUsage(db, project.slug, [{ ...list[0], modified: true } as never], { audit }),
  ).toMatchObject({ changed: 1, unchanged: 0 });
  expect(auditCount().n).toBe(2);
  expect(state(kabine.id).modified).toBe(true);
  expect(assetUsage(db, kabine.id).items).toHaveLength(1);
});

test("kommt ein Asset zurück, beginnt eine neue Zeile", () => {
  const { project, kabine } = seed();
  const list = [{ asset: "kabine", version: 1, path: "kabine.png" }];
  syncUsage(db, project.slug, list);
  syncUsage(db, project.slug, []);
  syncUsage(db, project.slug, list);
  expect(state(kabine.id).state).toBe("in_game");
  expect(assetUsage(db, kabine.id).items).toHaveLength(2);
});

test("unbekannte Version, doppelter und ungültiger Pfad: `invalid` mit den Einträgen, nichts geschrieben", () => {
  const { project, anker } = seed();
  const bad = [
    { asset: "anker", version: 9, path: "a.png" },
    { asset: "gibts-nicht", version: 1, path: "b.png" },
    { asset: "anker", version: 1, path: "../c.png" },
    { asset: "anker", version: 1, path: "/abs.png" },
    { asset: "anker", version: 1, path: "d.png" },
    { asset: "anker", version: 2, path: "d.png" },
  ];
  expect(() => syncUsage(db, project.slug, bad)).toThrowError(
    expect.objectContaining({
      code: "invalid",
      reason: "invalid_usage",
      details: {
        entries: [
          expect.objectContaining({ path: "a.png", reason: "unknown_version" }),
          expect.objectContaining({ path: "b.png", reason: "unknown_version" }),
          expect.objectContaining({ path: "../c.png", reason: "invalid_path" }),
          expect.objectContaining({ path: "/abs.png", reason: "invalid_path" }),
          expect.objectContaining({ path: "d.png", reason: "duplicate_path" }),
        ],
      },
    }),
  );
  expect(state(anker.id).state).toBe("never");
  expect(getProject(db, project.slug).usageSyncedAt).toBeNull();
});

test("ein Projekt außerhalb der erlaubten antwortet wie unbekannt", () => {
  const { project } = seed();
  expect(() => syncUsage(db, project.slug, [], { allowed: ["anderes"] })).toThrowError(
    expect.objectContaining({ code: "not_found" }),
  );
});

test("die Suche filtert nach „im Spiel“, „nicht mehr“ und „nie“", () => {
  const { project } = seed();
  syncUsage(db, project.slug, [
    { asset: "anker", version: 1, path: "anker.png" },
    { asset: "kabine", version: 1, path: "kabine.png" },
  ]);
  syncUsage(db, project.slug, [{ asset: "anker", version: 2, path: "anker.png" }]);
  const slugs = (inGame: "in_game" | "left_game" | "never") =>
    searchAssets(db, { inGame, sort: "name" }).items.map((a) => a.slug);
  expect(slugs("in_game")).toEqual(["anker"]);
  expect(slugs("left_game")).toEqual(["kabine"]);
  expect(slugs("never")).toEqual(["boje"]);
});
