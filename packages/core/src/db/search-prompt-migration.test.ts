// Migration 0018: Jede Version bekommt `search_prompt`, aus dem der Volltextindex den Prompt liest. Getestet wird der Weg
// eines Updates: Eine Datenbank im Stand davor bekommt Versionen, dann öffnet `openDb` sie mit allen Migrationen.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { openDb, schema, searchAssets, searchPromptOf } from "./index.ts";

test("ältere Versionen bekommen ihren Prompt wie `searchPromptOf`, die Suche findet ihn weiter", {
  // Eigenes Test-Timeout: Alle Migrationen einer frischen Datenbank, zweimal, auf dem langsamen NAS-Runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-prompt-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore("0018_version_search_prompt", join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });

  /** Metadaten und Herkunft, wie ältere Versionen sie haben. */
  const rows: [Record<string, unknown>, Record<string, unknown>][] = [
    [{ auto: { generator: { prompt: "zeppelin" }, raw: { workflow: "{}" } } }, { prompt: "nebel" }],
    [{ auto: { generator: { prompt: "  ballon " } } }, {}],
    [{}, { prompt: "kompass" }],
    [{ auto: { generator: { prompt: 42 } } }, { prompt: ["kein", "text"] }],
    [{ auto: "kaputt" }, {}],
  ];
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
      VALUES ('a1', 'p1', 'luft', 'Luft', 'image', ${now}, ${now});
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
    expect(stored.map((r) => r.prompt)).toEqual(["zeppelin nebel", "ballon", "kompass", "", ""]);
    // Den Index baut `openDb` auf (ein Asset ohne Eintrag); er nimmt den Prompt der aktuellen Version.
    expect(searchAssets(db, { q: "zeppelin" }).items.map((a) => a.slug)).toEqual(["luft"]);
  } finally {
    db.$client.close();
  }
});
