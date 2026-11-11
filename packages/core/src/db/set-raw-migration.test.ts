// Migration 0029: Rohmaterial-Sets (ADR 0021, #307), `assets.set_raw` und eine Version höchstens einem Kandidaten
// (`candidates.target_version_id` eindeutig). Getestet wird der Weg eines Updates: Eine Datenbank im Stand davor bekommt
// ein Set mit Favorit und Version im Ziel, ein Set ohne und ein Asset, dann öffnet `openDb` sie mit allen Migrationen.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getCandidateSet, listCandidates, openDb, schema } from "./index.ts";

const MIGRATION = "0029_set_raw";

type Column = { name: string; notnull: number };
const columnsOf = (sqlite: Database.Database, table: string) =>
  sqlite.prepare(`PRAGMA table_info(${table})`).all() as Column[];

test("bestehende Sets sind kein Rohmaterial; eine Version gehört danach höchstens einem Kandidaten", {
  // Eigenes Test-Timeout: Alle Migrationen einer frischen Datenbank, zweimal, auf dem langsamen NAS-Runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-raw-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  expect(columnsOf(sqlite, "assets").map((c) => c.name)).not.toContain("set_raw");

  // Der Stand davor, per SQL: ein Set mit Favorit #1 (seine Version v2 im Ziel „Anker“), eines ohne, das Ziel.
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${"a".repeat(64)}', 1, 'image/png', ${now});
    INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
      VALUES ('a1', 'p1', 'anker', 'Anker', 'image', ${now}, ${now});
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
      VALUES ('va1', 'a1', 1, '{}', '{}', ${now}), ('va2', 'a1', 2, '{}', '{}', ${now + 1});
    UPDATE assets SET current_version_id = 'va2' WHERE id = 'a1';
    INSERT INTO assets (id, project_id, slug, name, type, kind, set_target_id, created_at, updated_at)
      VALUES ('s1', 'p1', 'lauf', 'Lauf', 'image', 'candidate_set', 'a1', ${now}, ${now});
    INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
      VALUES ('s2', 'p1', 'lauf-2', 'Lauf 2', 'image', 'candidate_set', ${now}, ${now});
  `);
  for (const [id, set, n] of [
    ["v1", "s1", 1],
    ["v2", "s1", 2],
    ["w1", "s2", 1],
  ] as const) {
    sqlite.exec(`
      INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
        VALUES ('${id}', '${set}', ${n}, '{}', '{}', ${now + n});
      INSERT INTO version_files (version_id, path, blob_sha256, role)
        VALUES ('${id}', '${id}.png', '${"a".repeat(64)}', 'main');
      INSERT INTO candidates (version_id) VALUES ('${id}');
    `);
  }
  sqlite.exec(`
    UPDATE candidates SET target_version_id = 'va2' WHERE version_id = 'v1';
    UPDATE assets SET set_favorite_id = 'v1', set_pick_id = 'v1' WHERE id = 's1';
  `);
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    expect(columnsOf(sql, "assets").find((c) => c.name === "set_raw")).toMatchObject({
      notnull: 1,
    });
    expect(sql.prepare("SELECT id, set_raw FROM assets ORDER BY id").all()).toEqual([
      { id: "a1", set_raw: 0 },
      { id: "s1", set_raw: 0 },
      { id: "s2", set_raw: 0 },
    ]);
    expect(getCandidateSet(db, "s1")).toMatchObject({
      raw: false,
      favorite: 1,
      pick: 1,
      target: { ref: "p/anker", version: 2, currentVersion: 2 },
    });
    expect(getCandidateSet(db, "s2")).toMatchObject({ raw: false, target: null });
    expect(listCandidates(db, "s1").items.map((c) => c.targetVersion?.version ?? null)).toEqual([
      2,
      null,
    ]);

    // Ein zweiter Kandidat auf derselben Version, aus demselben oder einem anderen Set, scheitert am Index; ohne
    // Version (NULL) dürfen es beliebig viele sein.
    const assign = sql.prepare("UPDATE candidates SET target_version_id = ? WHERE version_id = ?");
    for (const other of ["v2", "w1"]) {
      expect(() => assign.run("va2", other)).toThrow(/UNIQUE constraint failed/);
    }
    assign.run("va1", "v2");
    expect(
      sql.prepare("SELECT version_id, target_version_id FROM candidates ORDER BY version_id").all(),
    ).toEqual([
      { version_id: "v1", target_version_id: "va2" },
      { version_id: "v2", target_version_id: "va1" },
      { version_id: "w1", target_version_id: null },
    ]);
  } finally {
    db.$client.close();
  }
});
