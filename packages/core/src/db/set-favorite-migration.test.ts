// Migration 0026: favorite, pick, target and thread on `assets`, the version in the target on `candidates` (ADR 0020).
// The test follows an update: a database in the state before gets a set with candidates, one with an outcome and an
// asset, then `openDb` opens it with all migrations.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getCandidateSet, listCandidates, openDb, schema } from "./index.ts";

const MIGRATION = "0026_set_favorite_pick";
const SET_COLUMNS = ["set_favorite_id", "set_pick_id", "set_target_id", "set_pick_thread_id"];

type Column = { name: string; notnull: number };
const columnsOf = (sqlite: Database.Database, table: string) =>
  sqlite.prepare(`PRAGMA table_info(${table})`).all() as Column[];

test("existing sets afterwards have neither favorite nor pick nor target and keep everything else", {
  // Own test timeout: all migrations of a fresh database, twice, on a slow runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-favorite-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  const names = (table: string) => columnsOf(sqlite, table).map((c) => c.name);
  for (const column of SET_COLUMNS) expect(names("assets")).not.toContain(column);
  expect(names("candidates")).not.toContain("target_version_id");

  // The state before, via SQL: a set with an outcome and two candidates (one promoted into the asset), one without, an
  // asset. With an outcome, because migration 0027 (ADR 0020) turns a set without an outcome but with a promotion into
  // a pick in the target.
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${"a".repeat(64)}', 1, 'image/png', ${now});
    INSERT INTO assets (id, project_id, slug, name, type, kind, set_outcome, set_outcome_reasons, set_outcome_note,
        set_outcome_basis, set_outcome_at, created_at, updated_at)
      VALUES ('s1', 'p1', 'run', 'Run', 'image', 'candidate_set', 'refine', '[]', 'more', '[1]', ${now}, ${now}, ${now});
    INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
      VALUES ('s2', 'p1', 'run-2', 'Run 2', 'image', 'candidate_set', ${now}, ${now});
    INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
      VALUES ('a1', 'p1', 'anchor', 'Anchor', 'image', ${now}, ${now});
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
      VALUES ('va1', 'a1', 1, '{}', '{}', ${now});
  `);
  for (const n of [1, 2]) {
    sqlite.exec(`
      INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
        VALUES ('v${n}', 's1', ${n}, '{}', '{}', ${now + n});
      INSERT INTO version_files (version_id, path, blob_sha256, role)
        VALUES ('v${n}', 'a${n}.png', '${"a".repeat(64)}', 'main');
      INSERT INTO candidates (version_id, mark, promoted_version_id) VALUES ('v${n}', 'none', ${n === 1 ? "'va1'" : "NULL"});
    `);
  }
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    for (const column of SET_COLUMNS) {
      expect(
        columnsOf(sql, "assets").find((c) => c.name === column),
        column,
      ).toMatchObject({ notnull: 0 });
    }
    expect(columnsOf(sql, "candidates").find((c) => c.name === "target_version_id")).toMatchObject({
      notnull: 0,
    });
    expect(
      sql.prepare(`SELECT id, ${SET_COLUMNS.join(", ")} FROM assets ORDER BY id`).all(),
    ).toEqual(
      ["a1", "s1", "s2"].map((id) => ({
        id,
        ...Object.fromEntries(SET_COLUMNS.map((c) => [c, null])),
      })),
    );
    expect(
      sql
        .prepare("SELECT version_id, promoted_version_id, target_version_id FROM candidates")
        .all(),
    ).toEqual([
      { version_id: "v1", promoted_version_id: "va1", target_version_id: null },
      { version_id: "v2", promoted_version_id: null, target_version_id: null },
    ]);

    // The sets behave as before; an old outcome is a `none` decision without a pick (migration 0027 turns `refine` into
    // `none`, the basis goes away with migration 0028).
    expect(getCandidateSet(db, "s1")).toMatchObject({
      favorite: null,
      pick: null,
      target: null,
      decision: { kind: "none", pick: null, favorite: null, note: "more" },
    });
    expect(getCandidateSet(db, "s2")).toMatchObject({
      favorite: null,
      pick: null,
      target: null,
      decision: null,
    });
    expect(listCandidates(db, "s1").items.map((c) => [c.number, c.targetVersion])).toEqual([
      [1, null],
      [2, null],
    ]);
  } finally {
    db.$client.close();
  }
});
