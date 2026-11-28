// Migration 0034: `usage.consumer` (ADR 0026). Getestet wird der Weg eines Updates: Eine Datenbank im Stand davor bekommt
// Zeilen in `usage`, wie es sie heute gibt (offene und geschlossene, ein Pfad zweimal nacheinander), dann öffnet `openDb`
// sie mit allen Migrationen. Jede Zeile heißt danach `default`, jede offene bleibt offen.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getAsset, openDb, schema, syncUsage } from "./index.ts";

const MIGRATION = "0034_usage_consumer";

type Column = { name: string; notnull: number; dflt_value: string | null };
const columnsOf = (sqlite: Database.Database, table: string) =>
  sqlite.prepare(`PRAGMA table_info(${table})`).all() as Column[];

test("bestehende Zeilen heißen danach `default`, offene bleiben offen; ein Sync ohne Namen ersetzt genau sie", {
  // Eigenes Test-Timeout: Alle Migrationen einer frischen Datenbank, zweimal, auf dem langsamen NAS-Runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-usage-consumer-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  expect(columnsOf(sqlite, "usage").map((c) => c.name)).not.toContain("consumer");

  const now = Date.now();
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at, usage_synced_at)
      VALUES ('p1', 'space-boys', 'Space Boys', ${now}, ${now}, ${now});
    INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
      VALUES ('a1', 'p1', 'anker', 'Anker', 'image', ${now}, ${now});
    INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
      VALUES ('a2', 'p1', 'kabine', 'Kabine', 'image', ${now}, ${now});
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
      VALUES ('v11', 'a1', 1, '{}', '{}', ${now});
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
      VALUES ('v12', 'a1', 2, '{}', '{}', ${now});
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
      VALUES ('v21', 'a2', 1, '{}', '{}', ${now});
    UPDATE assets SET current_version_id = 'v12' WHERE id = 'a1';
    UPDATE assets SET current_version_id = 'v21' WHERE id = 'a2';
    -- Anker: v1 an a.png geschlossen, dann v2 am selben Pfad offen; Kabine offen mit modified.
    INSERT INTO usage (id, project_id, asset_id, version_id, path, modified, since, until)
      VALUES ('u1', 'p1', 'a1', 'v11', 'a.png', 0, ${now - 2000}, ${now - 1000});
    INSERT INTO usage (id, project_id, asset_id, version_id, path, modified, since, until)
      VALUES ('u2', 'p1', 'a1', 'v12', 'a.png', 0, ${now - 1000}, NULL);
    INSERT INTO usage (id, project_id, asset_id, version_id, path, modified, since, until)
      VALUES ('u3', 'p1', 'a2', 'v21', 'k.png', 1, ${now - 2000}, NULL);
  `);
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    expect(columnsOf(sql, "usage").find((c) => c.name === "consumer")).toMatchObject({
      notnull: 1,
      dflt_value: "'default'",
    });
    expect(
      sql.prepare("SELECT id, consumer, path, modified, since, until FROM usage ORDER BY id").all(),
    ).toEqual([
      {
        id: "u1",
        consumer: "default",
        path: "a.png",
        modified: 0,
        since: now - 2000,
        until: now - 1000,
      },
      { id: "u2", consumer: "default", path: "a.png", modified: 0, since: now - 1000, until: null },
      { id: "u3", consumer: "default", path: "k.png", modified: 1, since: now - 2000, until: null },
    ]);
    expect(getAsset(db, "a1").usage).toEqual({ state: "in_game", versions: [2], modified: false });
    expect(getAsset(db, "a2").usage).toEqual({ state: "in_game", versions: [1], modified: true });

    // Der eindeutige Index gilt je Verbraucher: derselbe offene Pfad bei einem zweiten geht, bei `default` nicht.
    const insert = sql.prepare(
      "INSERT INTO usage (id, project_id, asset_id, version_id, path, consumer, since) VALUES (?, 'p1', 'a1', 'v11', 'a.png', ?, ?)",
    );
    insert.run("u4", "kritzel", now);
    expect(() => insert.run("u5", "default", now)).toThrowError(/UNIQUE/);

    // Ein Sync ohne Namen ersetzt genau die Liste `default`; `kritzel` bleibt.
    expect(syncUsage(db, "space-boys", [])).toMatchObject({ removed: 2, consumer: "default" });
    expect(getAsset(db, "a1").usage).toEqual({ state: "in_game", versions: [1], modified: false });
    expect(getAsset(db, "a2").usage.state).toBe("left_game");
  } finally {
    db.$client.close();
  }
});
