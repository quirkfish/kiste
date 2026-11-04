// Migration 0027: Entscheidungen alter Sets (ADR 0020, „Altdaten“, #294). Getestet wird der Weg eines Updates: Eine
// Datenbank im Stand davor bekommt per SQL ein offenes Set, eines mit Ausgang „Neuer Lauf“, eines mit Übernahmen, eines mit
// lauter verworfenen Kandidaten und eines mit verworfenen und offenen, dann öffnet `openDb` sie mit allen Migrationen.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getCandidateSet, inbox, listCandidates, openDb, schema } from "./index.ts";

const MIGRATION = "0027_set_decisions";
const SHA = "a".repeat(64);

test("alte Sets bekommen ihre Entscheidung: Übernahmen werden `picked`, lauter Verworfene `none`, `refine` wird `none`", {
  // Eigenes Test-Timeout: Alle Migrationen einer frischen Datenbank, zweimal, auf dem langsamen NAS-Runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-decisions-migration-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  migrationsBefore(MIGRATION, join(root, "before"));
  const sqlite = new Database(join(dataDir, "kiste.db"));
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });

  const now = 1_000_000;
  /** Ein Set mit `n` Kandidaten (Versionen `<id>-1` …), Markierungen je Nummer. */
  const set = (id: string, n: number, marks: Record<number, [string, string, number]> = {}) => {
    sqlite.exec(`
      INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
        VALUES ('${id}', 'p1', '${id}', '${id}', 'image', 'candidate_set', ${now}, ${now + 5});
    `);
    for (let number = 1; number <= n; number++) {
      const [mark, by, at] = marks[number] ?? ["none", null, null];
      sqlite.exec(`
        INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
          VALUES ('${id}-${number}', '${id}', ${number}, '{}', '{}', ${now + number});
        INSERT INTO version_files (version_id, path, blob_sha256, role)
          VALUES ('${id}-${number}', '${id}_${number}.png', '${SHA}', 'main');
        INSERT INTO candidates (version_id, mark, marked_by, marked_at)
          VALUES ('${id}-${number}', '${mark}', ${by ? `'${by}'` : "NULL"}, ${at ?? "NULL"});
      `);
    }
  };
  /** Ein normales Asset mit `n` Versionen (`<id>-1` …). */
  const asset = (id: string, n: number) => {
    sqlite.exec(`
      INSERT INTO assets (id, project_id, slug, name, type, created_at, updated_at)
        VALUES ('${id}', 'p1', '${id}', '${id}', 'image', ${now}, ${now});
    `);
    for (let number = 1; number <= n; number++) {
      sqlite.exec(`
        INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
          VALUES ('${id}-${number}', '${id}', ${number}, '{}', '{}', ${now + 100 * number});
      `);
    }
    sqlite.exec(`UPDATE assets SET current_version_id = '${id}-${n}' WHERE id = '${id}'`);
  };
  const promote = (candidate: string, version: string, by: string, at: number) =>
    sqlite
      .prepare(
        "UPDATE candidates SET promoted_version_id = ?, promoted_by = ?, promoted_at = ? WHERE version_id = ?",
      )
      .run(version, by, at, candidate);

  sqlite.exec(`
    INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', 'p', 'P', ${now}, ${now});
    INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${SHA}', 1, 'image/png', ${now});
    INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u1', 'rainer', 'Rainer', 'human', ${now});
    INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u2', 'anna', 'Anna', 'human', ${now});
  `);
  // Offen: ein Favorit (alte Markierung) und ein unmarkierter Kandidat. Es bleibt, wie es ist, und wartet.
  set("offen", 2, { 1: ["favorite", "u1", now + 50] });
  // Ein alter Ausgang „Neuer Lauf“ mit Gründen und Notiz.
  set("verfeinert", 2);
  sqlite.exec(`
    UPDATE assets SET set_outcome = 'refine', set_outcome_reasons = '["style"]', set_outcome_note = 'mehr Rost',
      set_outcome_basis = '[1]', set_outcome_by = 'u2', set_outcome_at = ${now + 60}
    WHERE id = 'verfeinert';
  `);
  // Übernommen: #1 und #3 als Versionen 1 und 2 von „anker“ (#3 zuletzt), #2 als eigenes Asset „extra“, früher.
  set("uebernommen", 3, { 2: ["rejected", "u2", now + 10] });
  asset("anker", 2);
  asset("extra", 1);
  promote("uebernommen-1", "anker-1", "u2", now + 100);
  promote("uebernommen-2", "extra-1", "u2", now + 150);
  promote("uebernommen-3", "anker-2", "u1", now + 200);
  // Mit Ziel (der Agent nannte es beim Anlegen, #296): Nur Übernahmen in dieses Ziel zählen. Bei „zielgetroffen“ ging #2
  // nach „anker“, #1 später in „extra2“: Die Wahl ist #2. Bei „fremdziel“ ging keine nach „boje“: Es bleibt offen und
  // wartet, #1 gilt als behalten.
  set("zielgetroffen", 2);
  asset("extra2", 1);
  sqlite.exec(`UPDATE assets SET set_target_id = 'anker' WHERE id = 'zielgetroffen'`);
  sqlite.exec(`
    INSERT INTO versions (id, asset_id, number, metadata, provenance, created_at)
      VALUES ('anker-3', 'anker', 3, '{}', '{}', ${now + 300});
  `);
  promote("zielgetroffen-2", "anker-3", "u2", now + 250);
  promote("zielgetroffen-1", "extra2-1", "u1", now + 260);
  set("fremdziel", 2);
  asset("boje", 1);
  asset("extra3", 1);
  sqlite.exec(`UPDATE assets SET set_target_id = 'boje' WHERE id = 'fremdziel'`);
  promote("fremdziel-1", "extra3-1", "u1", now + 270);
  // Alle verworfen: zuletzt markiert hat Rainer.
  set("verworfen", 2, { 1: ["rejected", "u2", now + 300], 2: ["rejected", "u1", now + 400] });
  // Verworfen und offen: wartet weiter.
  set("teils", 2, { 1: ["rejected", "u1", now + 300] });
  sqlite.close();

  const db = openDb(dataDir);
  try {
    const sql = db.$client;
    const decision = (id: string) =>
      sql
        .prepare(
          `SELECT set_outcome AS kind, set_outcome_reasons AS reasons, set_outcome_note AS note, set_outcome_by AS by,
             set_outcome_at AS at, set_pick_id AS pick, set_target_id AS target, set_favorite_id AS favorite
           FROM assets WHERE id = ?`,
        )
        .get(id);
    const open = { kind: null, reasons: null, note: null, by: null, at: null, pick: null };

    expect(decision("offen")).toMatchObject({ ...open, target: null, favorite: null });
    expect(decision("teils")).toMatchObject({ ...open, target: null, favorite: null });
    expect(decision("verfeinert")).toMatchObject({
      kind: "none",
      reasons: '["style"]',
      note: "mehr Rost",
      by: "u2",
      at: now + 60,
      pick: null,
      target: null,
    });
    expect(decision("uebernommen")).toMatchObject({
      kind: "picked",
      reasons: "[]",
      note: "",
      by: "u1",
      at: now + 200,
      pick: "uebernommen-3",
      target: "anker",
      favorite: null,
    });
    expect(decision("verworfen")).toMatchObject({
      kind: "none",
      reasons: "[]",
      note: "",
      by: "u1",
      at: now + 400,
      pick: null,
      target: null,
    });

    expect(decision("zielgetroffen")).toMatchObject({
      kind: "picked",
      by: "u2",
      at: now + 250,
      pick: "zielgetroffen-2",
      target: "anker",
    });
    expect(decision("fremdziel")).toMatchObject({ ...open, target: "boje", favorite: null });
    expect(
      sql
        .prepare(
          `SELECT c.version_id AS id, c.promoted_version_id AS promoted, c.target_version_id AS target
           FROM candidates c JOIN versions v ON v.id = c.version_id
           WHERE v.asset_id IN ('zielgetroffen', 'fremdziel') ORDER BY v.asset_id DESC, v.number`,
        )
        .all(),
    ).toEqual([
      { id: "zielgetroffen-1", promoted: "extra2-1", target: null },
      { id: "zielgetroffen-2", promoted: null, target: "anker-3" },
      { id: "fremdziel-1", promoted: "extra3-1", target: null },
      { id: "fremdziel-2", promoted: null, target: null },
    ]);

    // Was im Ziel liegt, ist danach die Version im Ziel; was in ein eigenes Asset ging, bleibt „behalten als“.
    expect(
      sql
        .prepare(
          `SELECT c.version_id AS id, c.promoted_version_id AS promoted, c.promoted_by AS by, c.target_version_id AS target
           FROM candidates c JOIN versions v ON v.id = c.version_id WHERE v.asset_id = 'uebernommen' ORDER BY v.number`,
        )
        .all(),
    ).toEqual([
      { id: "uebernommen-1", promoted: null, by: null, target: "anker-1" },
      { id: "uebernommen-2", promoted: "extra-1", by: "u2", target: null },
      { id: "uebernommen-3", promoted: null, by: null, target: "anker-2" },
    ]);
    expect(
      listCandidates(db, "uebernommen").items.map((c) => [
        c.number,
        c.targetVersion?.version ?? null,
        c.promoted?.ref ?? null,
      ]),
    ).toEqual([
      [1, 1, null],
      [2, null, "p/extra"],
      [3, 2, null],
    ]);

    // Die Entscheidungen, wie Set und Feedback sie lesen.
    expect(getCandidateSet(db, "uebernommen")).toMatchObject({
      favorite: null,
      pick: 3,
      target: { assetId: "anker", ref: "p/anker", version: 2 },
      outcome: null,
      decision: {
        kind: "picked",
        pick: { number: 3, ref: "p/anker", version: 2 },
        favorite: null,
        by: { handle: "rainer" },
      },
    });
    expect(getCandidateSet(db, "verfeinert")).toMatchObject({
      decision: {
        kind: "none",
        reasons: ["style"],
        note: "mehr Rost",
        pick: null,
        by: { handle: "anna" },
      },
    });
    expect(getCandidateSet(db, "verworfen").decision).toMatchObject({
      kind: "none",
      at: new Date(now + 400),
      by: { handle: "rainer" },
    });

    // Im Eingang warten nur noch die Sets ohne Entscheidung.
    expect(
      inbox(db, { userId: "u1", side: "me" })
        .items.map((e) => e.assetId)
        .sort(),
    ).toEqual(["fremdziel", "offen", "teils"]);
  } finally {
    db.$client.close();
  }
});
