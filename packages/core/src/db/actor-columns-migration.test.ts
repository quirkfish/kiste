// Migration `actor_columns`: `comments.edited_by`, `comments.reopened_by` and `candidates.promoted_by`. Tested is the
// update path: a database in the state before it gets comments (one edited, one reopened) and a set with promoted
// candidates, then `openDb` opens it with all migrations.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getComment, listCandidates, openDb, schema } from "./index.ts";

const journal = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../drizzle/meta/_journal.json", import.meta.url)), "utf8"),
) as { entries: { idx: number; tag: string; when: number }[] };
const MIGRATION = journal.entries.find((e) => e.tag.endsWith("_actor_columns"))?.tag ?? "";

const columnsOf = (sqlite: Database.Database, table: string) =>
  sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number }[];

test("an update creates the three columns empty (no backfill) and leaves all old rows in place", {
  // Own test timeout: all migrations of a fresh database, twice, on a slow runner.
  timeout: 20_000,
}, () => {
  expect(MIGRATION).not.toBe("");
  const root = mkdtempSync(join(tmpdir(), "kiste-actor-columns-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  expect(columnsOf(sqlite, "comments").map((c) => c.name)).not.toContain("edited_by");
  expect(columnsOf(sqlite, "comments").map((c) => c.name)).not.toContain("reopened_by");
  expect(columnsOf(sqlite, "candidates").map((c) => c.name)).not.toContain("promoted_by");

  // The state before the migration, via SQL (today's functions assume today's schema): an asset with an edited and a
  // reopened comment, a set with two candidates, candidate 1 promoted.
  const now = 1_700_000_000_000;
  sqlite.exec(`
    INSERT INTO users (id, handle, name, kind, is_admin, created_at) VALUES ('u1', 'anna', 'Anna', 'human', 0, ${now});
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${"a".repeat(64)}', 1, 'image/png', ${now});
    INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
      VALUES ('a1', 'p1', 'anchor', 'Anchor', 'image', ${now}, ${now});
    INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
      VALUES ('s1', 'p1', 'run', 'Run', 'image', 'candidate_set', ${now}, ${now});
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
      VALUES ('va1', 'a1', 1, '{}', '{}', ${now});
    INSERT INTO version_files (version_id, path, blob_sha256, role) VALUES ('va1', 'a.png', '${"a".repeat(64)}', 'main');
    INSERT INTO comments (id, asset_id, version_id, author_id, body, state, created_at, edited_at)
      VALUES ('c1', 'a1', 'va1', 'u1', 'edited', 'open', ${now}, ${now + 1});
    INSERT INTO comments (id, asset_id, version_id, author_id, body, state, created_at, reopened_at)
      VALUES ('c2', 'a1', 'va1', 'u1', 'reopened', 'open', ${now}, ${now + 2});
  `);
  for (const n of [1, 2]) {
    sqlite.exec(`
      INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
        VALUES ('v${n}', 's1', ${n}, '{}', '{}', ${now + n});
      INSERT INTO version_files (version_id, path, blob_sha256, role)
        VALUES ('v${n}', 'a${n}.png', '${"a".repeat(64)}', 'main');
      INSERT INTO candidates (version_id, mark) VALUES ('v${n}', 'none');
    `);
  }
  sqlite.exec(`
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
      VALUES ('va2', 'a1', 2, '{}', '{}', ${now + 5});
    INSERT INTO version_files (version_id, path, blob_sha256, role) VALUES ('va2', 'a.png', '${"a".repeat(64)}', 'main');
    UPDATE candidates SET promoted_version_id = 'va2', promoted_at = ${now + 5} WHERE version_id = 'v1';
    UPDATE assets SET current_version_id = 'va2' WHERE id = 'a1';
    UPDATE assets SET current_version_id = 'v2' WHERE id = 's1';
  `);
  // The run has an outcome: otherwise migration 0027 (ADR 0020) would turn the promotion into the pick in the target,
  // and these rows would change once more after this migration.
  sqlite.exec(
    `UPDATE assets SET set_outcome = 'none', set_outcome_at = ${now + 6} WHERE id = 's1'`,
  );
  const commentsBefore = sqlite.prepare("SELECT * FROM comments ORDER BY id").all();
  const candidatesBefore = sqlite.prepare("SELECT * FROM candidates ORDER BY version_id").all();
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    for (const [table, column] of [
      ["comments", "edited_by"],
      ["comments", "reopened_by"],
      ["candidates", "promoted_by"],
    ] as const) {
      expect(
        columnsOf(sql, table).find((c) => c.name === column),
        column,
      ).toMatchObject({ notnull: 0 });
    }
    // All new columns NULL (unknown), everything else unchanged.
    expect(sql.prepare("SELECT * FROM comments ORDER BY id").all()).toEqual(
      commentsBefore.map((c) => ({
        ...(c as object),
        edited_by: null,
        reopened_by: null,
        system: null,
      })),
    );
    // `target_version_id` came with a later migration (0026, ADR 0020), also empty; the marks were dropped with
    // migration 0028.
    expect(sql.prepare("SELECT * FROM candidates ORDER BY version_id").all()).toEqual(
      candidatesBefore.map((c) => {
        const { mark: _, marked_by: __, marked_at: ___, ...rest } = c as Record<string, unknown>;
        return { ...rest, promoted_by: null, target_version_id: null };
      }),
    );

    // The domain reads old rows without an author.
    expect(getComment(db, "c1")).toMatchObject({ body: "edited", editedBy: null });
    expect(getComment(db, "c1").editedAt).toEqual(new Date(now + 1));
    const [first, second] = listCandidates(db, "s1").items;
    expect(first?.promoted).toMatchObject({ ref: "p/anchor", version: 2, by: null });
    expect(first?.promoted?.at).toEqual(new Date(now + 5));
    expect(second?.promoted).toBeNull();
  } finally {
    db.$client.close();
  }
});

test("the journal has ascending `when` values, the migration lies above the previous one", () => {
  const whens = journal.entries.map((e) => e.when);
  expect(whens).toEqual([...whens].sort((a, b) => a - b));
  const at = journal.entries.findIndex((e) => e.tag === MIGRATION);
  expect(at).toBeGreaterThan(0);
  expect(journal.entries[at]?.idx).toBe((journal.entries[at - 1]?.idx ?? -2) + 1);
});
