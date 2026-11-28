import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { USAGE_DEFAULT_CONSUMER, validConsumer } from "../index.ts";
import {
  assetUsage,
  createAsset,
  createProject,
  createVersion,
  type Db,
  getAsset,
  getProject,
  listConsumers,
  openDb,
  registerBlob,
  removeConsumer,
  searchAssets,
  syncUsage,
  trashAsset,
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

// ---------------------------------------------------------------- Verbraucher (ADR 0026)

const consumerOf = (name: string) => ({ consumer: name });
const auditRows = (action: string) =>
  (
    db.$client
      .prepare("SELECT details FROM audit_events WHERE action = ? ORDER BY rowid")
      .all(action) as { details: string }[]
  ).map((r) => JSON.parse(r.details));

test("der Name eines Verbrauchers: klein, `[a-z0-9-]`, 1 bis 64 Zeichen; Standard `default`", () => {
  expect(USAGE_DEFAULT_CONSUMER).toBe("default");
  for (const ok of ["default", "kritzel", "space-boys-2", "a", "x".repeat(64)]) {
    expect(validConsumer(ok), ok).toBe(true);
  }
  for (const bad of ["", "Kritzel", "space_boys", "a b", "x".repeat(65), "ä", "a/b"]) {
    expect(validConsumer(bad), bad).toBe(false);
  }
});

test("zwei Verbraucher melden nacheinander: Die Zeilen des ersten bleiben offen", () => {
  const { project, anker, kabine } = seed();
  syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "anker.png" }], consumerOf("a"));
  const second = syncUsage(
    db,
    project.slug,
    [{ asset: "kabine", version: 1, path: "kabine.png" }],
    consumerOf("b"),
  );
  expect(second).toMatchObject({ added: 1, removed: 0, consumer: "b" });
  expect(state(anker.id).state).toBe("in_game");
  expect(state(kabine.id).state).toBe("in_game");
  // Dieselbe Liste von `b` noch einmal ändert nichts.
  expect(
    syncUsage(db, project.slug, [{ asset: "kabine", version: 1, path: "kabine.png" }], {
      consumer: "b",
    }),
  ).toMatchObject({ added: 0, removed: 0, changed: 0, unchanged: 1 });
});

test("ein Asset in zwei Listen bleibt im Spiel, bis keine es mehr meldet", () => {
  const { project, kabine } = seed();
  const list = [{ asset: "kabine", version: 1, path: "kabine.png" }];
  syncUsage(db, project.slug, list, consumerOf("a"));
  syncUsage(db, project.slug, list, consumerOf("b"));
  syncUsage(db, project.slug, [], consumerOf("a"));
  expect(state(kabine.id).state).toBe("in_game");
  // Der Schutz vor dem Papierkorb und der Filter der Suche folgen demselben Zustand.
  expect(() => trashAsset(db, kabine.id, null)).toThrowError(
    expect.objectContaining({ code: "conflict", reason: "in_game" }),
  );
  expect(searchAssets(db, { inGame: "in_game" }).items.map((a) => a.slug)).toEqual(["kabine"]);
  syncUsage(db, project.slug, [], consumerOf("b"));
  expect(state(kabine.id).state).toBe("left_game");
  expect(searchAssets(db, { inGame: "left_game" }).items.map((a) => a.slug)).toEqual(["kabine"]);
});

test("derselbe Pfad darf bei zwei Verbrauchern auf verschiedene Versionen zeigen", () => {
  const { project, anker } = seed();
  syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "a.png" }], consumerOf("a"));
  syncUsage(db, project.slug, [{ asset: "anker", version: 2, path: "a.png" }], consumerOf("b"));
  expect(state(anker.id)).toEqual({ state: "in_game", versions: [1, 2], modified: false });
  const { items } = assetUsage(db, anker.id);
  expect(items.map((r) => [r.consumer, r.version, r.path, r.until])).toEqual(
    expect.arrayContaining([
      ["a", 1, "a.png", null],
      ["b", 2, "a.png", null],
    ]),
  );
});

test("ein Sync ohne Verbraucher ersetzt genau die Liste `default`", () => {
  const { project, anker, kabine } = seed();
  syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "a.png" }]);
  syncUsage(db, project.slug, [{ asset: "kabine", version: 1, path: "k.png" }], consumerOf("b"));
  const result = syncUsage(db, project.slug, []);
  expect(result).toMatchObject({ removed: 1, consumer: "default" });
  expect(state(anker.id).state).toBe("left_game");
  expect(state(kabine.id).state).toBe("in_game");
  expect(assetUsage(db, anker.id).items[0]?.consumer).toBe("default");
});

test("ein ungültiger Name: `invalid`, nichts wird geschrieben", () => {
  const { project, anker } = seed();
  expect(() =>
    syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "a.png" }], {
      consumer: "Kritzel",
    }),
  ).toThrowError(expect.objectContaining({ code: "invalid" }));
  expect(state(anker.id).state).toBe("never");
  expect(getProject(db, project.slug).usageSyncedAt).toBeNull();
});

test("`usage.synced` nennt den Verbraucher", () => {
  const { project } = seed();
  syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "a.png" }], { audit });
  syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "a.png" }], {
    audit,
    consumer: "kritzel",
  });
  expect(auditRows("usage.synced")).toEqual([
    { consumer: "default", added: 1, removed: 0, changed: 0 },
    { consumer: "kritzel", added: 1, removed: 0, changed: 0 },
  ]);
});

test("die Verbraucher eines Projekts: nur mit offenen Zeilen, je mit Zahl der Dateien und der ältesten", () => {
  const { project } = seed();
  const first = syncUsage(
    db,
    project.slug,
    [
      { asset: "anker", version: 1, path: "a.png" },
      { asset: "kabine", version: 1, path: "k.png" },
    ],
    consumerOf("zebra"),
  );
  syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "a.png" }], consumerOf("alt"));
  syncUsage(db, project.slug, [], consumerOf("alt"));
  syncUsage(db, project.slug, [{ asset: "boje", version: 1, path: "b.png" }]);
  expect(listConsumers(db, project.slug)).toEqual([
    { consumer: "default", files: 1, since: expect.any(Date) },
    { consumer: "zebra", files: 2, since: first.syncedAt },
  ]);
  expect(() => listConsumers(db, project.slug, ["anderes"])).toThrowError(
    expect.objectContaining({ code: "not_found" }),
  );
});

test("Abmelden schließt nur die Zeilen des einen Verbrauchers; ein unbekannter: `not_found`", () => {
  const { project, anker, kabine } = seed();
  syncUsage(db, project.slug, [{ asset: "anker", version: 1, path: "a.png" }], consumerOf("a"));
  syncUsage(db, project.slug, [{ asset: "kabine", version: 1, path: "k.png" }], consumerOf("b"));
  const synced = getProject(db, project.slug).usageSyncedAt;
  expect(removeConsumer(db, project.slug, "a", { audit })).toEqual({ closed: 1 });
  expect(state(anker.id).state).toBe("left_game");
  expect(state(kabine.id).state).toBe("in_game");
  // Abmelden ist kein Abgleich.
  expect(getProject(db, project.slug).usageSyncedAt).toEqual(synced);
  expect(auditRows("usage.consumer_removed")).toEqual([{ consumer: "a", closed: 1 }]);
  // Ohne offene Zeile ist der Verbraucher unbekannt, auch ein zweites Mal.
  for (const name of ["a", "gibts-nicht", "Ungültig"]) {
    expect(() => removeConsumer(db, project.slug, name), name).toThrowError(
      expect.objectContaining({ code: "not_found" }),
    );
  }
  expect(listConsumers(db, project.slug).map((c) => c.consumer)).toEqual(["b"]);
});
