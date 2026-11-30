// Migration 0036: `projects.color` (ADR 0029, #388). Getestet wird der Weg eines Updates: Eine Datenbank im Stand davor
// bekommt zwölf Projekte (nicht in der Reihenfolge ihres Anlegedatums eingefügt, zwei mit demselben Datum, eines
// archiviert), dann öffnet `openDb` sie mit allen Migrationen. Jedes Projekt hat danach eine Farbe, vergeben nach
// Anlegedatum, bei gleichem Datum nach ID; die ersten zehn sind verschieden, das elfte und zwölfte tragen die des ersten
// und zweiten. Die Palette steht hier als Liste, nicht als `PROJECT_COLORS`: Die Migration kopiert sie und bleibt, wie
// sie ist, wenn sich die Palette im Code ändert.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { createProject, getProject, listProjects, openDb, schema } from "./index.ts";

const MIGRATION = "0036_project_color";
const PALETTE_OF_0036 = [
  "amber",
  "teal",
  "violet",
  "cobalt",
  "rose",
  "sky",
  "orchid",
  "moss",
  "olive",
  "brick",
];

type Column = { name: string; notnull: number; dflt_value: string | null };
const columnsOf = (sqlite: Database.Database, table: string) =>
  sqlite.prepare(`PRAGMA table_info(${table})`).all() as Column[];

test("jedes vorhandene Projekt bekommt eine Farbe nach Anlegedatum, nach zehn wieder von vorn; das nächste neue die dritte", {
  // Eigenes Test-Timeout: Alle Migrationen einer frischen Datenbank, zweimal, auf dem langsamen NAS-Runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-project-color-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  expect(columnsOf(sqlite, "projects").map((c) => c.name)).not.toContain("color");

  // [ID, Anlegedatum]; die Reihenfolge hier ist die des Einfügens, bewusst durcheinander. `tie-a` und `tie-b` haben
  // dasselbe Datum, `tie-b` wird zuerst eingefügt: Entscheiden muss die ID.
  const base = Date.UTC(2026, 0, 1);
  const inserted: [id: string, createdAt: number][] = [
    ["p-12", base + 12_000],
    ["p-02", base + 2_000],
    ["tie-b", base + 5_000],
    ["p-10", base + 10_000],
    ["p-01", base + 1_000],
    ["p-08", base + 8_000],
    ["tie-a", base + 5_000],
    ["p-11", base + 11_000],
    ["p-09", base + 9_000],
    ["p-04", base + 4_000],
    ["p-03", base + 3_000],
    ["p-07", base + 7_000],
  ];
  const insert = sqlite.prepare(
    "INSERT INTO projects (id, slug, name, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const [id, createdAt] of inserted) {
    // `p-09` ist archiviert: Auch dieses Projekt bekommt eine Farbe und zählt in der Reihe mit.
    insert.run(
      id,
      id,
      id.toUpperCase(),
      createdAt,
      createdAt,
      id === "p-09" ? createdAt + 1 : null,
    );
  }
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    expect(columnsOf(sql, "projects").find((c) => c.name === "color")).toMatchObject({
      notnull: 1,
      dflt_value: "'amber'",
    });

    // Nach Anlegedatum, bei gleichem Datum nach ID: p-01, p-02, p-03, p-04, tie-a, tie-b, p-07, p-08, p-09, p-10, p-11, p-12.
    const byAge = sql.prepare("SELECT id, color FROM projects ORDER BY created_at, id").all() as {
      id: string;
      color: string;
    }[];
    expect(byAge.map((p) => p.id)).toEqual([
      "p-01",
      "p-02",
      "p-03",
      "p-04",
      "tie-a",
      "tie-b",
      "p-07",
      "p-08",
      "p-09",
      "p-10",
      "p-11",
      "p-12",
    ]);
    expect(byAge.map((p) => p.color)).toEqual([...PALETTE_OF_0036, "amber", "teal"]);
    // Die Folgerungen des Issues, einzeln: jede Zeile hat eine Farbe, die ersten zehn sind verschieden, das elfte und
    // zwölfte wiederholen das erste und zweite.
    expect(new Set(byAge.slice(0, 10).map((p) => p.color)).size).toBe(10);
    expect(byAge[10]?.color).toBe(byAge[0]?.color);
    expect(byAge[11]?.color).toBe(byAge[1]?.color);
    // Über die Funktionen des Kerns gelesen dasselbe (archiviertes Projekt eingeschlossen).
    expect(getProject(db, "p-09")).toMatchObject({ color: "olive", archivedAt: expect.any(Date) });
    expect(listProjects(db, { archive: "all" })).toHaveLength(12);

    // Das nächste neue Projekt: amber und teal sind zweimal vergeben, die übrigen einmal, also die dritte Farbe.
    expect(createProject(db, { name: "Neu" }).color).toBe("violet");
  } finally {
    db.$client.close();
  }
});
