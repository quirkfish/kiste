// Migration 0028: Das alte Modell der Auswahl entfällt (ADR 0020, #295): Markierungen der Kandidaten samt ihren Indizes
// und die Basis des Ausgangs; ein letzter Ausgang `refine` wird `none`. Getestet wird der Weg eines Updates: Eine
// Datenbank im Stand davor bekommt per SQL Sets mit Markierungen, Behaltenem, Favorit und Wahl und je eine Entscheidung
// `refine`, `none` und `picked`, dann öffnet `openDb` sie mit allen Migrationen.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getCandidateSet, inbox, listCandidates, openDb, schema } from "./index.ts";

const MIGRATION = "0028_remove_marks";
const SHA = "a".repeat(64);

const columnsOf = (sqlite: Database.Database, table: string) =>
  (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const indexesOf = (sqlite: Database.Database, table: string) =>
  (
    sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? ORDER BY name")
      .all(table) as { name: string }[]
  ).map((i) => i.name);

test("Markierungen und Basis entfallen, `refine` wird `none`; alles andere bleibt, wie es war", {
  // Eigenes Test-Timeout: Alle Migrationen einer frischen Datenbank, zweimal, auf dem langsamen NAS-Runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-remove-marks-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  expect(columnsOf(sqlite, "candidates")).toEqual(
    expect.arrayContaining(["mark", "marked_by", "marked_at"]),
  );
  expect(columnsOf(sqlite, "assets")).toContain("set_outcome_basis");
  expect(indexesOf(sqlite, "candidates")).toEqual(
    expect.arrayContaining(["candidates_marked", "candidates_promoted"]),
  );

  // Der Stand davor, per SQL (die Funktionen von heute setzen das Schema von heute voraus).
  const now = 1_000_000;
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${SHA}', 1, 'image/png', ${now});
    INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u1', 'rainer', 'Rainer', 'human', ${now});
    INSERT INTO users (id, handle, name, kind, created_at) VALUES ('bot', 'comfy-bot', 'Comfy', 'agent', ${now});
  `);
  /** Ein Asset (`kind`) mit `n` Versionen `<id>-1` …, die des Agenten. */
  const asset = (id: string, n: number, kind = "asset") => {
    sqlite.exec(`
      INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
        VALUES ('${id}', 'p1', '${id}', '${id}', 'image', '${kind}', ${now}, ${now});
    `);
    for (let number = 1; number <= n; number++) {
      sqlite.exec(`
        INSERT INTO versions (id, asset_id, number, metadata, provenance, created_by, created_at)
          VALUES ('${id}-${number}', '${id}', ${number}, '{}', '{}', 'bot', ${now + number});
        INSERT INTO version_files (version_id, path, blob_sha256, role)
          VALUES ('${id}-${number}', '${id}_${number}.png', '${SHA}', 'main');
      `);
      if (kind === "candidate_set") {
        // Jeder Kandidat trägt eine Markierung Rainers; sie verschwindet, ohne dass sich sonst etwas ändert.
        sqlite.exec(`
          INSERT INTO candidates (version_id, mark, marked_by, marked_at)
            VALUES ('${id}-${number}', '${number % 2 ? "favorite" : "rejected"}', 'u1', ${now + 10 * number});
        `);
      }
    }
    sqlite.exec(`UPDATE assets SET current_version_id = '${id}-${n}' WHERE id = '${id}'`);
  };
  const decide = (id: string, kind: string, note: string) =>
    sqlite.exec(`
      UPDATE assets SET set_outcome = '${kind}', set_outcome_reasons = '["style"]', set_outcome_note = '${note}',
        set_outcome_basis = '[1]', set_outcome_by = 'u1', set_outcome_at = ${now + 500}
      WHERE id = '${id}';
    `);

  // Ein Ausgang „Neuer Lauf“, den die alte Route nach Migration 0027 noch setzen konnte.
  asset("verfeinert", 2, "candidate_set");
  decide("verfeinert", "refine", "mehr Rost");
  // „Keiner passt“ und eine Wahl (Favorit #2 im Ziel „anker“, #1 als eigenes Asset „extra“ behalten).
  asset("keiner", 1, "candidate_set");
  decide("keiner", "none", "nichts");
  asset("anker", 1);
  asset("extra", 1);
  asset("gewaehlt", 2, "candidate_set");
  sqlite.exec(`
    UPDATE candidates SET promoted_version_id = 'extra-1', promoted_at = ${now + 300}, promoted_by = 'u1'
      WHERE version_id = 'gewaehlt-1';
    UPDATE candidates SET target_version_id = 'anker-1' WHERE version_id = 'gewaehlt-2';
    UPDATE assets SET set_favorite_id = 'gewaehlt-2', set_pick_id = 'gewaehlt-2', set_target_id = 'anker'
      WHERE id = 'gewaehlt';
  `);
  decide("gewaehlt", "picked", "");
  // Ein offenes Set: Es wartet weiter.
  asset("offen", 1, "candidate_set");
  const candidatesBefore = sqlite
    .prepare(
      "SELECT version_id, promoted_version_id, promoted_at, promoted_by, target_version_id FROM candidates ORDER BY version_id",
    )
    .all();
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    expect(columnsOf(sql, "candidates")).toEqual([
      "version_id",
      "promoted_version_id",
      "promoted_at",
      "promoted_by",
      "target_version_id",
    ]);
    expect(columnsOf(sql, "assets")).not.toContain("set_outcome_basis");
    // Die Indizes der Sichtung (Markierungen, Übernahmen) sind weg; außer dem des Primärschlüssels bleibt nur der eine
    // Version je Kandidat, den erst Migration 0029 (ADR 0021) anlegt.
    expect(
      indexesOf(sql, "candidates").filter((name) => !name.startsWith("sqlite_autoindex_")),
    ).toEqual(["candidates_target_version"]);
    // Die neu gebaute Tabelle hält dieselben Zeilen und Fremdschlüssel.
    expect(
      sql
        .prepare(
          "SELECT version_id, promoted_version_id, promoted_at, promoted_by, target_version_id FROM candidates ORDER BY version_id",
        )
        .all(),
    ).toEqual(candidatesBefore);
    expect(sql.pragma("foreign_key_check")).toEqual([]);
    expect(
      (
        sql.prepare("SELECT sql FROM sqlite_master WHERE name = 'candidates'").get() as {
          sql: string;
        }
      ).sql,
    ).toContain("FOREIGN KEY (`promoted_by`) REFERENCES `users`(`id`)");

    const decision = (id: string) =>
      sql
        .prepare(
          `SELECT set_outcome AS kind, set_outcome_reasons AS reasons, set_outcome_note AS note, set_outcome_by AS by,
             set_outcome_at AS at FROM assets WHERE id = ?`,
        )
        .get(id);
    expect(decision("verfeinert")).toEqual({
      kind: "none",
      reasons: '["style"]',
      note: "mehr Rost",
      by: "u1",
      at: now + 500,
    });
    expect(decision("keiner")).toMatchObject({ kind: "none", note: "nichts" });
    expect(decision("gewaehlt")).toMatchObject({ kind: "picked", by: "u1", at: now + 500 });
    expect(decision("offen")).toEqual({
      kind: null,
      reasons: null,
      note: null,
      by: null,
      at: null,
    });
    expect(
      sql.prepare("SELECT DISTINCT set_outcome FROM assets ORDER BY set_outcome").all(),
    ).toEqual([{ set_outcome: null }, { set_outcome: "none" }, { set_outcome: "picked" }]);

    // So lesen Set, Kandidaten und Eingang die Daten von heute.
    expect(getCandidateSet(db, "verfeinert")).toMatchObject({
      counts: { total: 2, kept: 0 },
      decision: { kind: "none", reasons: ["style"], note: "mehr Rost", by: { handle: "rainer" } },
    });
    expect(getCandidateSet(db, "gewaehlt")).toMatchObject({
      counts: { total: 2, kept: 1 },
      favorite: 2,
      pick: 2,
      target: { assetId: "anker", ref: "p/anker", version: 1 },
      decision: { kind: "picked", pick: { number: 2, ref: "p/anker", version: 1 } },
    });
    expect(
      listCandidates(db, "gewaehlt").items.map((c) => [
        c.number,
        c.promoted?.ref ?? null,
        c.promoted?.by?.handle ?? null,
        c.targetVersion?.version ?? null,
      ]),
    ).toEqual([
      [1, "p/extra", "rainer", null],
      [2, null, null, 1],
    ]);
    for (const c of listCandidates(db, "verfeinert").items) expect(c).not.toHaveProperty("mark");
    expect(inbox(db, { userId: "u1", side: "me" }).items.map((e) => e.assetId)).toEqual(["offen"]);
  } finally {
    db.$client.close();
  }
});

test("verwaiste Verweise in `candidates` halten das Update nicht auf: sie werden NULL, verwaiste Zeilen entfallen", {
  timeout: 20_000,
}, () => {
  // Der Migrator führt alle Migrationen in einer Transaktion aus; darin wirkt `PRAGMA foreign_keys=OFF` nicht, und die
  // Kopie in die neu gebaute Tabelle prüft jeden Fremdschlüssel. Solche Daten entstehen nur an den Fremdschlüsseln
  // vorbei (z. B. in der sqlite3-Shell); ohne Reparatur käme der Server nach dem Update nicht mehr hoch.
  const root = mkdtempSync(join(tmpdir(), "kiste-remove-marks-dangling-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });
  const now = 1_000_000;
  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u1', 'rainer', 'Rainer', 'human', ${now});
    INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
      VALUES ('lauf', 'p1', 'lauf', 'Lauf', 'image', 'candidate_set', ${now}, ${now}),
             ('extra', 'p1', 'extra', 'Extra', 'image', 'asset', ${now}, ${now});
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_by, created_at)
      VALUES ('lauf-1', 'lauf', 1, '{}', '{}', 'u1', ${now}),
             ('lauf-2', 'lauf', 2, '{}', '{}', 'u1', ${now}),
             ('extra-1', 'extra', 1, '{}', '{}', 'u1', ${now});
  `);
  // An den Fremdschlüsseln vorbei: ein behaltenes Asset und ein Ziel, deren Versionen fehlen, ein Urheber, den es nicht
  // mehr gibt, und eine Zeile ohne Version.
  sqlite.pragma("foreign_keys = OFF");
  sqlite.exec(`
    INSERT INTO candidates (version_id, promoted_version_id, promoted_at, promoted_by, target_version_id)
      VALUES ('lauf-1', 'weg', ${now}, 'u1', 'auch-weg'),
             ('lauf-2', 'extra-1', ${now}, 'niemand', NULL),
             ('verwaist', NULL, NULL, NULL, NULL);
  `);
  expect(sqlite.pragma("foreign_key_check(candidates)")).toHaveLength(4);
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    expect(
      sql
        .prepare(
          "SELECT version_id, promoted_version_id, promoted_at, promoted_by, target_version_id FROM candidates ORDER BY version_id",
        )
        .all(),
    ).toEqual([
      // Ohne die behaltene Version ist der Kandidat nicht behalten: alle drei Spalten leer.
      {
        version_id: "lauf-1",
        promoted_version_id: null,
        promoted_at: null,
        promoted_by: null,
        target_version_id: null,
      },
      // Nur der Urheber fehlt: Das Behalten bleibt, ohne Urheber wie beim Admin-Token.
      {
        version_id: "lauf-2",
        promoted_version_id: "extra-1",
        promoted_at: now,
        promoted_by: null,
        target_version_id: null,
      },
    ]);
    expect(sql.pragma("foreign_key_check")).toEqual([]);
    expect(getCandidateSet(db, "lauf").counts).toEqual({ total: 2, kept: 1 });
  } finally {
    db.$client.close();
  }
});
