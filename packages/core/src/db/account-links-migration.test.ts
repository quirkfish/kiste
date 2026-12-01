// Migration `account_links` (F-71, ADR 0017). Tested is the update path: a database in the state before it gets a user
// and a project, then `openDb` opens it with all migrations.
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

const journal = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../drizzle/meta/_journal.json", import.meta.url)), "utf8"),
) as { entries: { idx: number; tag: string; when: number }[] };
const MIGRATION = journal.entries.find((e) => e.tag.endsWith("_account_links"))?.tag ?? "";

test("an update creates the table empty and leaves all old rows in place", {
  // Own test timeout: all migrations of a fresh database, twice, on a slow runner.
  timeout: 20_000,
}, () => {
  expect(MIGRATION).not.toBe("");
  const root = mkdtempSync(join(tmpdir(), "kiste-links-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO users (id, handle, name, kind, is_admin, created_at) VALUES ('u1', 'alex', 'Alex', 'human', 1, ${now});
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
  `);
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    expect(sql.prepare("SELECT count(*) AS n FROM account_links").get()).toEqual({ n: 0 });
    expect(sql.prepare("SELECT id, handle FROM users").all()).toEqual([
      { id: "u1", handle: "alex" },
    ]);
    expect(sql.prepare("SELECT id, slug FROM projects").all()).toEqual([{ id: "p1", slug: "p" }]);
    // Defaults: empty note, no memberships.
    sql
      .prepare(
        "INSERT INTO account_links (id, kind, token_sha256, expires_at, created_at) VALUES ('l1', 'invite', 'h', ?, ?)",
      )
      .run(now, now);
    expect(sql.prepare("SELECT note, memberships FROM account_links").get()).toEqual({
      note: "",
      memberships: "[]",
    });
  } finally {
    db.$client.close();
  }
});

test("the journal has ascending `when` values, the migration lies above actor_columns", () => {
  const whens = journal.entries.map((e) => e.when);
  expect(whens).toEqual([...whens].sort((a, b) => a - b));
  const when = (tag: string) => journal.entries.find((e) => e.tag === tag)?.when ?? 0;
  expect(when(MIGRATION)).toBeGreaterThan(when("0023_actor_columns"));
});
