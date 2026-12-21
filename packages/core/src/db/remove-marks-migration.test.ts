// Migration 0028: the old selection model goes away (ADR 0020): the candidates' marks with their indices and the
// outcome's basis; a last outcome `refine` becomes `none`. The test follows an update: a database in the state before
// gets, via SQL, sets with marks, kept candidates, favorite and pick and one decision each of `refine`, `none` and
// `picked`, then `openDb` opens it with all migrations.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getCandidateSet, inbox, listCandidates, openDb, schema } from "./index.ts";

const MIGRATION = "0028_remove_marks";
const SHA = "a".repeat(64);

const columnsOf = (sqlite: Database.Database, table: string) =>
  (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const indexesOf = (sqlite: Database.Database, table: string) =>
  (
    sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? ORDER BY name")
      .all(table) as { name: string }[]
  ).map((i) => i.name);

test("marks and basis go away, `refine` becomes `none`; everything else stays as it was", {
  // Own test timeout: all migrations of a fresh database, twice, on a slow runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-remove-marks-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  expect(columnsOf(sqlite, "candidates")).toEqual(
    expect.arrayContaining(["mark", "marked_by", "marked_at"]),
  );
  expect(columnsOf(sqlite, "assets")).toContain("set_outcome_basis");
  expect(indexesOf(sqlite, "candidates")).toEqual(
    expect.arrayContaining(["candidates_marked", "candidates_promoted"]),
  );

  // The state before, via SQL (today's functions assume today's schema).
  const now = 1_000_000;
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${SHA}', 1, 'image/png', ${now});
    INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u1', 'alex', 'Alex', 'human', ${now});
    INSERT INTO users (id, handle, name, kind, created_at) VALUES ('bot', 'comfy-bot', 'Comfy', 'agent', ${now});
  `);
  /** An asset (`kind`) with `n` versions `<id>-1` …, those of the agent. */
  const asset = (id: string, n: number, kind = "asset") => {
    sqlite.exec(`
      INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
        VALUES ('${id}', 'p1', '${id}', '${id}', 'image', '${kind}', ${now}, ${now});
    `);
    for (let number = 1; number <= n; number++) {
      sqlite.exec(`
        INSERT INTO versions (id, asset_id, number, metadata, provenance, created_by, created_at)
          VALUES ('${id}-${number}', '${id}', ${number}, '{}', '{}', 'bot', ${now + number});
        INSERT INTO version_files (version_id, path, blob_sha256, role)
          VALUES ('${id}-${number}', '${id}_${number}.png', '${SHA}', 'main');
      `);
      if (kind === "candidate_set") {
        // Every candidate carries a mark by Alex; it disappears without anything else changing.
        sqlite.exec(`
          INSERT INTO candidates (version_id, mark, marked_by, marked_at)
            VALUES ('${id}-${number}', '${number % 2 ? "favorite" : "rejected"}', 'u1', ${now + 10 * number});
        `);
      }
    }
    sqlite.exec(`UPDATE assets SET current_version_id = '${id}-${n}' WHERE id = '${id}'`);
  };
  const decide = (id: string, kind: string, note: string) =>
    sqlite.exec(`
      UPDATE assets SET set_outcome = '${kind}', set_outcome_reasons = '["style"]', set_outcome_note = '${note}',
        set_outcome_basis = '[1]', set_outcome_by = 'u1', set_outcome_at = ${now + 500}
      WHERE id = '${id}';
    `);

  // An outcome "New run" that the old route could still set after migration 0027.
  asset("refined", 2, "candidate_set");
  decide("refined", "refine", "more rust");
  // "None fits" and a pick (favorite #2 in the target "anchor", #1 kept as an asset of its own "extra").
  asset("nonefits", 1, "candidate_set");
  decide("nonefits", "none", "nothing");
  asset("anchor", 1);
  asset("extra", 1);
  asset("chosen", 2, "candidate_set");
  sqlite.exec(`
    UPDATE candidates SET promoted_version_id = 'extra-1', promoted_at = ${now + 300}, promoted_by = 'u1'
      WHERE version_id = 'chosen-1';
    UPDATE candidates SET target_version_id = 'anchor-1' WHERE version_id = 'chosen-2';
    UPDATE assets SET set_favorite_id = 'chosen-2', set_pick_id = 'chosen-2', set_target_id = 'anchor'
      WHERE id = 'chosen';
  `);
  decide("chosen", "picked", "");
  // An open set: it keeps waiting.
  asset("open", 1, "candidate_set");
  const candidatesBefore = sqlite
    .prepare(
      "SELECT version_id, promoted_version_id, promoted_at, promoted_by, target_version_id FROM candidates ORDER BY version_id",
    )
    .all();
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    expect(columnsOf(sql, "candidates")).toEqual([
      "version_id",
      "promoted_version_id",
      "promoted_at",
      "promoted_by",
      "target_version_id",
    ]);
    expect(columnsOf(sql, "assets")).not.toContain("set_outcome_basis");
    // The indices of the review (marks, promotions) are gone; besides the primary key only the one-version-per-candidate
    // index remains, which migration 0029 (ADR 0021) creates only later, and the lookup index of kept candidates that
    // migration 0043 (ADR 0035) adds for deleting versions.
    expect(
      indexesOf(sql, "candidates").filter((name) => !name.startsWith("sqlite_autoindex_")),
    ).toEqual(["candidates_promoted_version", "candidates_target_version"]);
    // The rebuilt table holds the same rows and foreign keys.
    expect(
      sql
        .prepare(
          "SELECT version_id, promoted_version_id, promoted_at, promoted_by, target_version_id FROM candidates ORDER BY version_id",
        )
        .all(),
    ).toEqual(candidatesBefore);
    expect(sql.pragma("foreign_key_check")).toEqual([]);
    expect(
      (
        sql.prepare("SELECT sql FROM sqlite_master WHERE name = 'candidates'").get() as {
          sql: string;
        }
      ).sql,
    ).toContain("FOREIGN KEY (`promoted_by`) REFERENCES `users`(`id`)");

    const decision = (id: string) =>
      sql
        .prepare(
          `SELECT set_outcome AS kind, set_outcome_reasons AS reasons, set_outcome_note AS note, set_outcome_by AS by,
             set_outcome_at AS at FROM assets WHERE id = ?`,
        )
        .get(id);
    expect(decision("refined")).toEqual({
      kind: "none",
      reasons: '["style"]',
      note: "more rust",
      by: "u1",
      at: now + 500,
    });
    expect(decision("nonefits")).toMatchObject({ kind: "none", note: "nothing" });
    expect(decision("chosen")).toMatchObject({ kind: "picked", by: "u1", at: now + 500 });
    expect(decision("open")).toEqual({
      kind: null,
      reasons: null,
      note: null,
      by: null,
      at: null,
    });
    expect(
      sql.prepare("SELECT DISTINCT set_outcome FROM assets ORDER BY set_outcome").all(),
    ).toEqual([{ set_outcome: null }, { set_outcome: "none" }, { set_outcome: "picked" }]);

    // This is how set, candidates and inbox read today's data.
    expect(getCandidateSet(db, "refined")).toMatchObject({
      counts: { total: 2, kept: 0 },
      decision: { kind: "none", reasons: ["style"], note: "more rust", by: { handle: "alex" } },
    });
    expect(getCandidateSet(db, "chosen")).toMatchObject({
      counts: { total: 2, kept: 1 },
      favorite: 2,
      pick: 2,
      target: { assetId: "anchor", ref: "p/anchor", version: 1 },
      decision: { kind: "picked", pick: { number: 2, ref: "p/anchor", version: 1 } },
    });
    expect(
      listCandidates(db, "chosen").items.map((c) => [
        c.number,
        c.promoted?.ref ?? null,
        c.promoted?.by?.handle ?? null,
        c.targetVersion?.version ?? null,
      ]),
    ).toEqual([
      [1, "p/extra", "alex", null],
      [2, null, null, 1],
    ]);
    for (const c of listCandidates(db, "refined").items) expect(c).not.toHaveProperty("mark");
    expect(inbox(db, { userId: "u1", side: "me" }).items.map((e) => e.assetId)).toEqual(["open"]);
  } finally {
    db.$client.close();
  }
});

test("dangling references in `candidates` do not stop the update: they become NULL, orphaned rows go away", {
  timeout: 20_000,
}, () => {
  // The migrator runs all migrations in one transaction; `PRAGMA foreign_keys=OFF` has no effect in it, and the copy into
  // the rebuilt table checks every foreign key. Such data only arises by bypassing the foreign keys (e.g. in the sqlite3
  // shell); without a repair the server would not come up after the update.
  const root = mkdtempSync(join(tmpdir(), "kiste-remove-marks-dangling-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  const now = 1_000_000;
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u1', 'alex', 'Alex', 'human', ${now});
    INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
      VALUES ('run', 'p1', 'run', 'Run', 'image', 'candidate_set', ${now}, ${now}),
             ('extra', 'p1', 'extra', 'Extra', 'image', 'asset', ${now}, ${now});
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_by, created_at)
      VALUES ('run-1', 'run', 1, '{}', '{}', 'u1', ${now}),
             ('run-2', 'run', 2, '{}', '{}', 'u1', ${now}),
             ('extra-1', 'extra', 1, '{}', '{}', 'u1', ${now});
  `);
  // Bypassing the foreign keys: a kept asset and a target whose versions are missing, an author who no longer exists,
  // and a row without a version.
  sqlite.pragma("foreign_keys = OFF");
  sqlite.exec(`
    INSERT INTO candidates (version_id, promoted_version_id, promoted_at, promoted_by, target_version_id)
      VALUES ('run-1', 'gone', ${now}, 'u1', 'also-gone'),
             ('run-2', 'extra-1', ${now}, 'nobody', NULL),
             ('orphan', NULL, NULL, NULL, NULL);
  `);
  expect(sqlite.pragma("foreign_key_check(candidates)")).toHaveLength(4);
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    expect(
      sql
        .prepare(
          "SELECT version_id, promoted_version_id, promoted_at, promoted_by, target_version_id FROM candidates ORDER BY version_id",
        )
        .all(),
    ).toEqual([
      // Without the kept version the candidate is not kept: all three columns empty.
      {
        version_id: "run-1",
        promoted_version_id: null,
        promoted_at: null,
        promoted_by: null,
        target_version_id: null,
      },
      // Only the author is missing: keeping stays, without an author as with the admin token.
      {
        version_id: "run-2",
        promoted_version_id: "extra-1",
        promoted_at: now,
        promoted_by: null,
        target_version_id: null,
      },
    ]);
    expect(sql.pragma("foreign_key_check")).toEqual([]);
    expect(getCandidateSet(db, "run").counts).toEqual({ total: 2, kept: 1 });
  } finally {
    db.$client.close();
  }
});
