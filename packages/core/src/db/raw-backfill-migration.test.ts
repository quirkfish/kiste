// Migration 0030: backfill of old raw sets from `provenance.sources` (ADR 0021, "legacy data"). The test follows an
// update: a database in the state before gets, via SQL, sets without a favorite whose candidates are named in `sources`
// by versions of normal assets, one for each missing condition, and broken provenance; then `openDb` opens it with all
// migrations.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getCandidateSet, inbox, listCandidates, openDb, schema } from "./index.ts";

const MIGRATION = "0030_raw_backfill";
const SHA = "a".repeat(64);
const P = "harbor";

/** Provenance with `sources` (as JSON text, `sources` arbitrary). */
const sourcing = (sources: unknown) => JSON.stringify({ tool: "blender", sources });

type Row = Record<string, unknown>;
/** All rows the migration could touch, per table by key. */
const dump = (sqlite: Database.Database) => {
  const rows = (query: string, key: string) =>
    Object.fromEntries((sqlite.prepare(query).all() as Row[]).map((r) => [r[key], r]));
  return {
    assets: rows("SELECT * FROM assets", "id"),
    versions: rows(
      "SELECT id, asset_id, number, note, status, provenance, created_by, created_at FROM versions",
      "id",
    ),
    candidates: rows("SELECT * FROM candidates", "version_id"),
    comments: rows("SELECT * FROM comments", "id"),
    audit: (sqlite.prepare("SELECT count(*) AS n FROM audit_events").get() as { n: number }).n,
  };
};

test("old raw sets get target, version in the target, favorite and pick from `sources`; all others stay", {
  // Own test timeout: all migrations of a fresh database, twice, on a slow runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-raw-backfill-migration-"));
  try {
    const dataDir = join(root, "data");
    mkdirSync(dataDir);
    migrationsBefore(MIGRATION, join(root, "before"));
    const sqlite = new Database(join(dataDir, "kiste.db"));
    migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });

    const now = 1_000_000;
    const insertAsset = sqlite.prepare(
      `INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'image', ?, ${now}, ${now + 5})`,
    );
    const insertVersion = sqlite.prepare(
      `INSERT INTO versions (id, asset_id, number, status, metadata, provenance, created_at)
       VALUES (?, ?, ?, ?, '{}', ?, ?)`,
    );
    /** A set with `n` candidates (versions `<id>-1` …), slug `id`. */
    const set = (id: string, n: number, project = "p1") => {
      insertAsset.run(id, project, id, id, "candidate_set");
      for (let number = 1; number <= n; number++) {
        insertVersion.run(`${id}-${number}`, id, number, "draft", "{}", now + number);
        sqlite.exec(`
          INSERT INTO version_files (version_id, path, blob_sha256, role)
            VALUES ('${id}-${number}', '${id}_${number}.png', '${SHA}', 'main');
          INSERT INTO candidates (version_id) VALUES ('${id}-${number}');
        `);
      }
    };
    /**
     * A normal asset with one version per provenance (`<id>-1` …, raw JSON text, broken ones too); the last one is the
     * current one.
     */
    const asset = (id: string, provenances: string[], project = "p1") => {
      insertAsset.run(id, project, id, id, "asset");
      provenances.forEach((provenance, i) => {
        insertVersion.run(`${id}-${i + 1}`, id, i + 1, "draft", provenance, now + 100 * (i + 1));
      });
      sqlite.exec(
        `UPDATE assets SET current_version_id = '${id}-${provenances.length}' WHERE id = '${id}'`,
      );
    };

    sqlite.exec(`
      INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', '${P}', 'Harbor', ${now}, ${now});
      INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p2', 'sketchbook', 'Sketchbook', ${now}, ${now});
      INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${SHA}', 1, 'image/png', ${now});
      INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u1', 'alex', 'Alex', 'human', ${now});
    `);

    // The case "thirst": versions 1 and 2 of "thirst" name candidate #1 of "thirst-takes" (2 next to a reference to an
    // asset and a candidate that does not exist), version 3 is a later revision without `sources` and current.
    set("thirst-takes", 2);
    asset("thirst", [
      sourcing([`${P}/thirst-takes#1`]),
      sourcing([`${P}/thirst-takes#1`, `${P}/rock@2`, `${P}/thirst-takes#7`]),
      "{}",
    ]);
    sqlite.exec(`
      UPDATE versions SET status = 'approved' WHERE id = 'thirst-1';
      UPDATE versions SET status = 'review' WHERE id = 'thirst-2';
    `);
    // The form `@n`, with the target already set on creation (the same asset): candidate #2.
    set("sparks", 3);
    asset("spark", [sourcing([`${P}/sparks@2`])]);
    sqlite.exec(`UPDATE assets SET set_target_id = 'spark' WHERE id = 'sparks'`);
    // Only the version that names two candidates does not count, the set's others do: "gm" 1 names #1, 2 names #1 in
    // both forms (one candidate), 3 names #1 and @2. The latest counted version is 2, not the latest naming one, 3.
    set("mixed", 2);
    asset("gm", [
      sourcing([`${P}/mixed#1`]),
      sourcing([`${P}/mixed#1`, `${P}/mixed@1`]),
      sourcing([`${P}/mixed#1`, `${P}/mixed@2`]),
    ]);

    // From here on each set lacks one condition; it stays as it is.
    // Two candidates in one version, also of two sets.
    set("two-candidates", 2);
    asset("zk", [sourcing([`${P}/two-candidates#1`, `${P}/two-candidates@2`])]);
    set("set-a", 1);
    set("set-b", 1);
    asset("ab", [sourcing([`${P}/set-a#1`, `${P}/set-b#1`])]);
    // Two assets name the same candidate.
    set("two-assets", 1);
    asset("za-1", [sourcing([`${P}/two-assets#1`])]);
    asset("za-2", [sourcing([`${P}/two-assets#1`])]);
    // Two versions of an asset name different candidates.
    set("two-numbers", 2);
    asset("zn", [sourcing([`${P}/two-numbers#1`]), sourcing([`${P}/two-numbers#2`])]);
    // Another target.
    set("foreign-target", 1);
    asset("buoy", ["{}"]);
    asset("fz", [sourcing([`${P}/foreign-target#1`])]);
    sqlite.exec(`UPDATE assets SET set_target_id = 'buoy' WHERE id = 'foreign-target'`);
    // A favorite (candidate #2), without a version in the target.
    set("favorite", 2);
    asset("fav", [sourcing([`${P}/favorite#1`])]);
    sqlite.exec(
      `UPDATE assets SET set_favorite_id = 'favorite-2', set_pick_id = 'favorite-2' WHERE id = 'favorite'`,
    );
    // A "None fits" decision.
    set("decided", 1);
    asset("ent", [sourcing([`${P}/decided#1`])]);
    sqlite.exec(`
      UPDATE assets SET set_outcome = 'none', set_outcome_reasons = '[]', set_outcome_note = '', set_outcome_by = 'u1',
        set_outcome_at = ${now + 50}
      WHERE id = 'decided';
    `);
    // An archived asset.
    set("archived", 1);
    asset("arch", [sourcing([`${P}/archived#1`])]);
    sqlite.exec(`UPDATE assets SET archived_at = ${now + 60} WHERE id = 'arch'`);
    // An asset in another project.
    set("project", 1);
    asset("foreign", [sourcing([`${P}/project#1`])], "p2");
    // An old slug of the set.
    set("new-name", 1);
    asset("old", [sourcing([`${P}/old-name#1`])]);
    // Another slug of the project (project "sketchbook" exists, but the set lies in "harbor").
    set("old-project", 1);
    asset("ap", [sourcing([`sketchbook/old-project#1`])]);
    // A candidate that does not exist.
    set("missing", 2);
    asset("fe", [sourcing([`${P}/missing#3`])]);
    // A version that is already a candidate's version in the target (copy from the set "source" with a favorite).
    set("copy", 1);
    set("source", 1);
    asset("ko", [sourcing([`${P}/copy#1`])]);
    sqlite.exec(`
      UPDATE candidates SET target_version_id = 'ko-1' WHERE version_id = 'source-1';
      UPDATE assets SET set_target_id = 'ko', set_favorite_id = 'source-1', set_pick_id = 'source-1' WHERE id = 'source';
    `);
    // Already a raw set, without a favorite: versions 1 and 2 of "gb" name #1, version 2 is reported with `set_built` and
    // stays the version of #1 in the target.
    set("built", 2);
    asset("gb", [sourcing([`${P}/built#1`]), sourcing([`${P}/built#1`])]);
    sqlite.exec(`
      UPDATE assets SET set_raw = 1, set_target_id = 'gb' WHERE id = 'built';
      UPDATE candidates SET target_version_id = 'gb-2' WHERE version_id = 'built-1';
    `);
    // A candidate of a follow-up set (not an asset of kind `asset`) names candidate #1.
    set("base", 1);
    set("follow-up", 1);
    sqlite
      .prepare("UPDATE versions SET provenance = ? WHERE id = 'follow-up-1'")
      .run(sourcing([`${P}/base#1`]));
    // `sources` as text, as an object and with entries that are not strings.
    set("text", 1);
    asset("tx", [sourcing(`${P}/text#1`)]);
    set("object", 1);
    asset("ob", [sourcing({ ref: `${P}/object#1` })]);
    set("entries", 1);
    asset("ei", [sourcing([{ ref: `${P}/entries#1` }, [`${P}/entries#1`], 1, null, true])]);
    // Broken provenance: truncated JSON, no JSON, empty, JSON5, an array instead of an object.
    set("broken", 1);
    asset("ka", [
      `{"sources": ["${P}/broken#1"`,
      `sources: ${P}/broken#1`,
      "",
      `{sources: ['${P}/broken#1']}`,
      JSON.stringify([`${P}/broken#1`]),
    ]);

    const before = dump(sqlite);
    expect(before.audit).toBe(0);
    sqlite.close();

    const db = openDb(dataDir);
    try {
      const sql = db.$client;
      const after = dump(sql);
      // Columns of later migrations (0032 trash) did not exist before.
      for (const row of Object.values(after.assets) as Row[]) {
        for (const key of Object.keys(row))
          if (!(key in (before.assets[row.id as string] as Row))) delete row[key];
      }

      // Exactly the three sets and their candidates change, nothing else: neither assets (current version, target,
      // `updated_at`) nor versions (status), comments or audit.
      const expected = structuredClone(before);
      Object.assign(expected.assets["thirst-takes"] as Row, {
        set_raw: 1,
        set_target_id: "thirst",
        set_favorite_id: "thirst-takes-1",
        set_pick_id: "thirst-takes-1",
      });
      Object.assign(expected.candidates["thirst-takes-1"] as Row, {
        target_version_id: "thirst-2",
      });
      Object.assign(expected.assets.sparks as Row, {
        set_raw: 1,
        set_favorite_id: "sparks-2",
        set_pick_id: "sparks-2",
      });
      Object.assign(expected.candidates["sparks-2"] as Row, { target_version_id: "spark-1" });
      Object.assign(expected.assets.mixed as Row, {
        set_raw: 1,
        set_target_id: "gm",
        set_favorite_id: "mixed-1",
        set_pick_id: "mixed-1",
      });
      Object.assign(expected.candidates["mixed-1"] as Row, { target_version_id: "gm-2" });
      expect(after).toEqual(expected);
      expect(after.audit).toBe(0);
      expect(after.assets.thirst).toMatchObject({ current_version_id: "thirst-3" });

      // As set and candidates read it: raw, target with the latest naming version, favorite and pick #1, no decision;
      // the target's current version stays 3.
      expect(getCandidateSet(db, "thirst-takes")).toMatchObject({
        raw: true,
        favorite: 1,
        pick: 1,
        target: { assetId: "thirst", ref: `${P}/thirst`, version: 2, currentVersion: 3 },
        decision: null,
      });
      expect(
        listCandidates(db, "thirst-takes").items.map((c) => c.targetVersion?.version ?? null),
      ).toEqual([2, null]);
      expect(getCandidateSet(db, "sparks")).toMatchObject({
        raw: true,
        favorite: 2,
        pick: 2,
        target: { ref: `${P}/spark`, version: 1, currentVersion: 1 },
        decision: null,
      });
      expect(getCandidateSet(db, "mixed")).toMatchObject({
        raw: true,
        favorite: 1,
        pick: 1,
        target: { ref: `${P}/gm`, version: 2, currentVersion: 3 },
        decision: null,
      });
      // The raw set with a reported version stays a question without a favorite; #1 still lies as version 2 in the target.
      expect(getCandidateSet(db, "built")).toMatchObject({
        raw: true,
        favorite: null,
        pick: null,
        target: { ref: `${P}/gb` },
        decision: null,
      });
      expect(
        listCandidates(db, "built").items.map((c) => c.targetVersion?.version ?? null),
      ).toEqual([2, null]);
      expect(getCandidateSet(db, "two-numbers")).toMatchObject({
        raw: false,
        favorite: null,
        pick: null,
        target: null,
      });

      // With a favorite the three no longer wait; the other sets without a favorite and decision still do.
      const waiting = inbox(db, { userId: "u1", side: "me", limit: 100 }).items.map(
        (e) => e.assetId,
      );
      expect(waiting).not.toContain("thirst-takes");
      expect(waiting).not.toContain("sparks");
      expect(waiting).not.toContain("mixed");
      expect(waiting).toEqual(
        expect.arrayContaining([
          "two-numbers",
          "broken",
          "entries",
          "copy",
          "old-project",
          "built",
        ]),
      );

      // The temporary tables are gone.
      expect(
        sql.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'raw_backfill%'").all(),
      ).toEqual([]);
    } finally {
      db.$client.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
