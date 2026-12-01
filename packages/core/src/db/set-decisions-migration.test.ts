// Migration 0027: decisions of old sets (ADR 0020, "legacy data"). The test follows an update: a database in the state
// before gets, via SQL, an open set, one with the outcome "New run", one with promotions, one with only rejected
// candidates and one with rejected and open ones, then `openDb` opens it with all migrations.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getCandidateSet, inbox, listCandidates, openDb, schema } from "./index.ts";

const MIGRATION = "0027_set_decisions";
const SHA = "a".repeat(64);

test("old sets get their decision: promotions become `picked`, only rejected ones `none`, `refine` becomes `none`", {
  // Own test timeout: all migrations of a fresh database, twice, on a slow runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-decisions-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });

  const now = 1_000_000;
  /** A set with `n` candidates (versions `<id>-1` …), marks per number. */
  const set = (id: string, n: number, marks: Record<number, [string, string, number]> = {}) => {
    sqlite.exec(`
      INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
        VALUES ('${id}', 'p1', '${id}', '${id}', 'image', 'candidate_set', ${now}, ${now + 5});
    `);
    for (let number = 1; number <= n; number++) {
      const [mark, by, at] = marks[number] ?? ["none", null, null];
      sqlite.exec(`
        INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
          VALUES ('${id}-${number}', '${id}', ${number}, '{}', '{}', ${now + number});
        INSERT INTO version_files (version_id, path, blob_sha256, role)
          VALUES ('${id}-${number}', '${id}_${number}.png', '${SHA}', 'main');
        INSERT INTO candidates (version_id, mark, marked_by, marked_at)
          VALUES ('${id}-${number}', '${mark}', ${by ? `'${by}'` : "NULL"}, ${at ?? "NULL"});
      `);
    }
  };
  /** A normal asset with `n` versions (`<id>-1` …). */
  const asset = (id: string, n: number) => {
    sqlite.exec(`
      INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
        VALUES ('${id}', 'p1', '${id}', '${id}', 'image', ${now}, ${now});
    `);
    for (let number = 1; number <= n; number++) {
      sqlite.exec(`
        INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
          VALUES ('${id}-${number}', '${id}', ${number}, '{}', '{}', ${now + 100 * number});
      `);
    }
    sqlite.exec(`UPDATE assets SET current_version_id = '${id}-${n}' WHERE id = '${id}'`);
  };
  const promote = (candidate: string, version: string, by: string, at: number) =>
    sqlite
      .prepare(
        "UPDATE candidates SET promoted_version_id = ?, promoted_by = ?, promoted_at = ? WHERE version_id = ?",
      )
      .run(version, by, at, candidate);

  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${SHA}', 1, 'image/png', ${now});
    INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u1', 'alex', 'Alex', 'human', ${now});
    INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u2', 'anna', 'Anna', 'human', ${now});
  `);
  // Open: a favorite (old mark) and an unmarked candidate. It stays as it is and waits.
  set("open", 2, { 1: ["favorite", "u1", now + 50] });
  // An old outcome "New run" with reasons and note.
  set("refined", 2);
  sqlite.exec(`
    UPDATE assets SET set_outcome = 'refine', set_outcome_reasons = '["style"]', set_outcome_note = 'more rust',
      set_outcome_basis = '[1]', set_outcome_by = 'u2', set_outcome_at = ${now + 60}
    WHERE id = 'refined';
  `);
  // Promoted: #1 and #3 as versions 1 and 2 of "anchor" (#3 last), #2 as an asset of its own "extra", earlier.
  set("promoted", 3, { 2: ["rejected", "u2", now + 10] });
  asset("anchor", 2);
  asset("extra", 1);
  promote("promoted-1", "anchor-1", "u2", now + 100);
  promote("promoted-2", "extra-1", "u2", now + 150);
  promote("promoted-3", "anchor-2", "u1", now + 200);
  // With a target (the agent named it on creation): only promotions into this target count. For "targethit" #2 went to
  // "anchor", #1 later into "extra2": the pick is #2. For "foreigntarget" none went to "buoy": it stays open and waits,
  // #1 counts as kept.
  set("targethit", 2);
  asset("extra2", 1);
  sqlite.exec(`UPDATE assets SET set_target_id = 'anchor' WHERE id = 'targethit'`);
  sqlite.exec(`
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
      VALUES ('anchor-3', 'anchor', 3, '{}', '{}', ${now + 300});
  `);
  promote("targethit-2", "anchor-3", "u2", now + 250);
  promote("targethit-1", "extra2-1", "u1", now + 260);
  set("foreigntarget", 2);
  asset("buoy", 1);
  asset("extra3", 1);
  sqlite.exec(`UPDATE assets SET set_target_id = 'buoy' WHERE id = 'foreigntarget'`);
  promote("foreigntarget-1", "extra3-1", "u1", now + 270);
  // All rejected: Alex marked last.
  set("allrejected", 2, { 1: ["rejected", "u2", now + 300], 2: ["rejected", "u1", now + 400] });
  // Rejected and open: keeps waiting.
  set("partly", 2, { 1: ["rejected", "u1", now + 300] });
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    const decision = (id: string) =>
      sql
        .prepare(
          `SELECT set_outcome AS kind, set_outcome_reasons AS reasons, set_outcome_note AS note, set_outcome_by AS by,
             set_outcome_at AS at, set_pick_id AS pick, set_target_id AS target, set_favorite_id AS favorite
           FROM assets WHERE id = ?`,
        )
        .get(id);
    const open = { kind: null, reasons: null, note: null, by: null, at: null, pick: null };

    expect(decision("open")).toMatchObject({ ...open, target: null, favorite: null });
    expect(decision("partly")).toMatchObject({ ...open, target: null, favorite: null });
    expect(decision("refined")).toMatchObject({
      kind: "none",
      reasons: '["style"]',
      note: "more rust",
      by: "u2",
      at: now + 60,
      pick: null,
      target: null,
    });
    expect(decision("promoted")).toMatchObject({
      kind: "picked",
      reasons: "[]",
      note: "",
      by: "u1",
      at: now + 200,
      pick: "promoted-3",
      target: "anchor",
      favorite: null,
    });
    expect(decision("allrejected")).toMatchObject({
      kind: "none",
      reasons: "[]",
      note: "",
      by: "u1",
      at: now + 400,
      pick: null,
      target: null,
    });

    expect(decision("targethit")).toMatchObject({
      kind: "picked",
      by: "u2",
      at: now + 250,
      pick: "targethit-2",
      target: "anchor",
    });
    expect(decision("foreigntarget")).toMatchObject({ ...open, target: "buoy", favorite: null });
    expect(
      sql
        .prepare(
          `SELECT c.version_id AS id, c.promoted_version_id AS promoted, c.target_version_id AS target
           FROM candidates c JOIN versions v ON v.id = c.version_id
           WHERE v.asset_id IN ('targethit', 'foreigntarget') ORDER BY v.asset_id DESC, v.number`,
        )
        .all(),
    ).toEqual([
      { id: "targethit-1", promoted: "extra2-1", target: null },
      { id: "targethit-2", promoted: null, target: "anchor-3" },
      { id: "foreigntarget-1", promoted: "extra3-1", target: null },
      { id: "foreigntarget-2", promoted: null, target: null },
    ]);

    // What lies in the target is afterwards the version in the target; what went into an asset of its own stays "kept as".
    expect(
      sql
        .prepare(
          `SELECT c.version_id AS id, c.promoted_version_id AS promoted, c.promoted_by AS by, c.target_version_id AS target
           FROM candidates c JOIN versions v ON v.id = c.version_id WHERE v.asset_id = 'promoted' ORDER BY v.number`,
        )
        .all(),
    ).toEqual([
      { id: "promoted-1", promoted: null, by: null, target: "anchor-1" },
      { id: "promoted-2", promoted: "extra-1", by: "u2", target: null },
      { id: "promoted-3", promoted: null, by: null, target: "anchor-2" },
    ]);
    expect(
      listCandidates(db, "promoted").items.map((c) => [
        c.number,
        c.targetVersion?.version ?? null,
        c.promoted?.ref ?? null,
      ]),
    ).toEqual([
      [1, 1, null],
      [2, null, "p/extra"],
      [3, 2, null],
    ]);

    // The decisions as set and feedback read them.
    expect(getCandidateSet(db, "promoted")).toMatchObject({
      favorite: null,
      pick: 3,
      target: { assetId: "anchor", ref: "p/anchor", version: 2 },
      decision: {
        kind: "picked",
        pick: { number: 3, ref: "p/anchor", version: 2 },
        favorite: null,
        by: { handle: "alex" },
      },
    });
    expect(getCandidateSet(db, "refined")).toMatchObject({
      decision: {
        kind: "none",
        reasons: ["style"],
        note: "more rust",
        pick: null,
        by: { handle: "anna" },
      },
    });
    expect(getCandidateSet(db, "allrejected").decision).toMatchObject({
      kind: "none",
      at: new Date(now + 400),
      by: { handle: "alex" },
    });

    // In the inbox only the sets without a decision still wait.
    expect(
      inbox(db, { userId: "u1", side: "me" })
        .items.map((e) => e.assetId)
        .sort(),
    ).toEqual(["foreigntarget", "open", "partly"]);
  } finally {
    db.$client.close();
  }
});
