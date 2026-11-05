// Migration 0020: Spalten `set_outcome*` an `assets` für den Ausgang eines Laufs (ADR 0014). Getestet wird der Weg eines
// Updates: Eine Datenbank im Stand davor bekommt ein Set mit Kandidaten und ein Asset, dann öffnet `openDb` sie mit allen
// Migrationen.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getCandidateSet, listCandidateSets, openDb, schema } from "./index.ts";

const MIGRATION = "0020_set_outcome";
/** Die Spalten der Migration, die heute noch da sind; `set_outcome_basis` entfiel mit Migration 0028 (#295). */
const COLUMNS = [
  "set_outcome",
  "set_outcome_reasons",
  "set_outcome_note",
  "set_outcome_by",
  "set_outcome_at",
];

test("bestehende Sets und Assets haben danach keinen Ausgang und behalten alles andere", {
  // Eigenes Test-Timeout: Alle Migrationen einer frischen Datenbank, zweimal, auf dem langsamen NAS-Runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-outcome-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  const before = (sqlite.prepare("PRAGMA table_info(assets)").all() as { name: string }[]).map(
    (c) => c.name,
  );
  for (const column of [...COLUMNS, "set_outcome_basis"]) expect(before).not.toContain(column);

  // Der Stand vor der Migration, per SQL (die Funktionen von heute setzen das Schema von heute voraus): ein Set mit
  // drei Kandidaten (einer Favorit, einer verworfen) und ein normales Asset.
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${"a".repeat(64)}', 1, 'image/png', ${now});
    INSERT INTO assets (id, project_id, slug, name, type, kind, shared_provenance, created_at, updated_at)
      VALUES ('s1', 'p1', 'lauf', 'Lauf', 'image', 'candidate_set', '{"tool":"comfyui"}', ${now}, ${now});
    INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
      VALUES ('a1', 'p1', 'anker', 'Anker', 'image', ${now}, ${now});
  `);
  for (const [n, mark] of [
    [1, "favorite"],
    [2, "rejected"],
    [3, "none"],
  ] as const) {
    sqlite.exec(`
      INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
        VALUES ('v${n}', 's1', ${n}, '{}', '{"tool":"comfyui"}', ${now + n});
      INSERT INTO version_files (version_id, path, blob_sha256, role)
        VALUES ('v${n}', 'a${n}.png', '${"a".repeat(64)}', 'main');
      INSERT INTO candidates (version_id, mark) VALUES ('v${n}', '${mark}');
    `);
  }
  sqlite.exec("UPDATE assets SET current_version_id = 'v3' WHERE id = 's1'");
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const columns = db.$client.prepare("PRAGMA table_info(assets)").all() as {
      name: string;
      notnull: number;
    }[];
    for (const column of COLUMNS) {
      expect(
        columns.find((c) => c.name === column),
        column,
      ).toMatchObject({ notnull: 0 });
    }
    expect(
      db.$client.prepare(`SELECT id, ${COLUMNS.join(", ")} FROM assets ORDER BY id`).all(),
    ).toEqual([
      {
        id: "a1",
        ...Object.fromEntries(COLUMNS.map((c) => [c, null])),
      },
      { id: "s1", ...Object.fromEntries(COLUMNS.map((c) => [c, null])) },
    ]);

    // Die Abfragen des Ausgangs finden die Sets mit Ausgang über einen Index, der nur diese Zeilen enthält.
    expect(
      db.$client
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'assets_set_outcome'",
        )
        .all(),
    ).toHaveLength(1);

    // Das Set verhält sich wie vorher: gleiche Zahl an Kandidaten, gleiche Herkunft, keine Entscheidung und keine Kette
    // (die Markierungen entfielen mit Migration 0028).
    const set = getCandidateSet(db, "s1");
    expect(set).toMatchObject({
      sharedProvenance: { tool: "comfyui" },
      counts: { total: 3, kept: 0 },
      decision: null,
      derivedFrom: [],
    });
    expect(listCandidateSets(db, { project: "p" }).items.map((s) => [s.id, s.decision])).toEqual([
      ["s1", null],
    ]);
  } finally {
    db.$client.close();
  }
});
