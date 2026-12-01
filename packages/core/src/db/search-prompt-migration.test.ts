// Migration 0018: every version gets `search_prompt`, from which the full-text index reads the prompt. Tested is the
// path of an update: a database in the state before gets versions, then `openDb` opens it with all migrations.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { openDb, schema, searchAssets, searchPromptOf } from "./index.ts";

test("older versions get their prompt like `searchPromptOf`, the search still finds it", {
  // Own test timeout: all migrations of a fresh database, twice, on a slow runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-prompt-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore("0018_version_search_prompt", join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });

  /** Metadata and provenance as older versions have them. */
  const rows: [Record<string, unknown>, Record<string, unknown>][] = [
    [{ auto: { generator: { prompt: "zeppelin" }, raw: { workflow: "{}" } } }, { prompt: "fog" }],
    [{ auto: { generator: { prompt: "  balloon " } } }, {}],
    [{}, { prompt: "compass" }],
    [{ auto: { generator: { prompt: 42 } } }, { prompt: ["no", "text"] }],
    [{ auto: "broken" }, {}],
  ];
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
      VALUES ('a1', 'p1', 'air', 'Air', 'image', ${now}, ${now});
  `);
  const insert = sqlite.prepare(
    "INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at) VALUES (?, 'a1', ?, ?, ?, ?)",
  );
  rows.forEach(([metadata, provenance], i) => {
    insert.run(`v${i + 1}`, i + 1, JSON.stringify(metadata), JSON.stringify(provenance), now);
  });
  sqlite.prepare("UPDATE assets SET current_version_id = 'v1' WHERE id = 'a1'").run();
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const stored = db.$client
      .prepare("SELECT search_prompt AS prompt FROM versions ORDER BY number")
      .all() as { prompt: string }[];
    expect(stored.map((r) => r.prompt)).toEqual(rows.map(([m, p]) => searchPromptOf(m, p)));
    expect(stored.map((r) => r.prompt)).toEqual(["zeppelin fog", "balloon", "compass", "", ""]);
    // `openDb` builds the index (an asset without an entry); it takes the prompt of the current version.
    expect(searchAssets(db, { q: "zeppelin" }).items.map((a) => a.slug)).toEqual(["air"]);
  } finally {
    db.$client.close();
  }
});
