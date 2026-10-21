// Migration 0021: Tabelle `project_members` (F-72, ADR 0016). Getestet wird der Weg eines Updates: Eine Datenbank im Stand
// davor bekommt einen Admin, einen Nicht-Admin, einen Agenten und ein Projekt, dann öffnet `openDb` sie mit allen Migrationen.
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

test("ein Update legt die Tabelle leer an (kein Backfill) und lässt alle alten Zeilen stehen", {
  // Eigenes Test-Timeout: Alle Migrationen einer frischen Datenbank, zweimal, auf dem langsamen NAS-Runner.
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

  // Der Stand vor der Migration, per SQL: ein Admin, ein Nicht-Admin, ein Agent und ein Projekt.
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO users (id, handle, name, kind, is_admin, created_at) VALUES
      ('u-admin', 'rainer', 'Rainer', 'human', 1, ${now}),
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

    // Fremdschlüssel greifen: ein unbekanntes Projekt und ein unbekannter Benutzer sind Fehler.
    const insert = sql.prepare(
      "INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, 'viewer', ?)",
    );
    expect(() => insert.run("nope", "u-anna", now)).toThrow(/FOREIGN KEY/);
    expect(() => insert.run("p1", "nope", now)).toThrow(/FOREIGN KEY/);
    // Der Primärschlüssel verbietet ein Duplikat.
    insert.run("p1", "u-anna", now);
    expect(() => insert.run("p1", "u-anna", now)).toThrow(/UNIQUE|PRIMARY KEY/);

    // Die Abfrage je Request nutzt den Index auf `user_id`.
    const plan = sql
      .prepare("EXPLAIN QUERY PLAN SELECT project_id, role FROM project_members WHERE user_id = ?")
      .all("u-anna") as { detail: string }[];
    expect(plan.map((p) => p.detail).join("\n")).toContain("project_members_user");
  } finally {
    db.$client.close();
  }
});

test("das Journal hat aufsteigende `when`-Werte, 0021 liegt über 0020", () => {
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
