// Migration 0021: table `project_members` (F-72, ADR 0016). Tested is the update path: a database in the state before it
// gets an admin, a non-admin, an agent and a project, then `openDb` opens it with all migrations.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { openDb, schema } from "./index.ts";

const MIGRATION = "0021_project_members";

test("an update creates the table empty (no backfill) and leaves all old rows in place", {
  // Own test timeout: all migrations of a fresh database, twice, on a slow runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-members-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  expect(
    sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'project_members'").all(),
  ).toEqual([]);

  // The state before the migration, via SQL: an admin, a non-admin, an agent and a project.
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO users (id, handle, name, kind, is_admin, created_at) VALUES
      ('u-admin', 'alex', 'Alex', 'human', 1, ${now}),
      ('u-anna', 'anna', 'Anna', 'human', 0, ${now}),
      ('u-bot', 'comfy-bot', 'Comfy', 'agent', 0, ${now});
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
  `);
  const oldRows = (conn: Database.Database) => ({
    users: conn.prepare("SELECT id, handle, kind, is_admin FROM users ORDER BY id").all(),
    projects: conn.prepare("SELECT id, slug FROM projects").all(),
  });
  const expected = oldRows(sqlite);
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    expect(sql.prepare("SELECT count(*) AS n FROM project_members").get()).toEqual({ n: 0 });
    expect(oldRows).toBeDefined();
    expect(oldRows(sql)).toEqual(expected);

    // Foreign keys apply: an unknown project and an unknown user are errors.
    const insert = sql.prepare(
      "INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)",
    );
    expect(() => insert.run("nope", "u-anna", now)).toThrow(/FOREIGN KEY/);
    expect(() => insert.run("p1", "nope", now)).toThrow(/FOREIGN KEY/);
    // The primary key forbids a duplicate.
    insert.run("p1", "u-anna", now);
    expect(() => insert.run("p1", "u-anna", now)).toThrow(/UNIQUE|PRIMARY KEY/);

    // The per-request query uses the index on `user_id`.
    const plan = sql
      .prepare("EXPLAIN QUERY PLAN SELECT project_id, role FROM project_members WHERE user_id = ?")
      .all("u-anna") as { detail: string }[];
    expect(plan.map((p) => p.detail).join("\n")).toContain("project_members_user");
  } finally {
    db.$client.close();
  }
});

test("the journal has ascending `when` values, 0021 lies above 0020", () => {
  const journal = JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../drizzle/meta/_journal.json", import.meta.url)),
      "utf8",
    ),
  ) as { entries: { idx: number; tag: string; when: number }[] };
  const whens = journal.entries.map((e) => e.when);
  expect(whens).toEqual([...whens].sort((a, b) => a - b));
  expect(new Set(whens).size).toBe(whens.length);
  const when = (tag: string) => journal.entries.find((e) => e.tag === tag)?.when ?? 0;
  expect(when(MIGRATION)).toBeGreaterThan(when("0020_set_outcome"));
  expect(journal.entries.find((e) => e.tag === MIGRATION)?.idx).toBe(21);
});
