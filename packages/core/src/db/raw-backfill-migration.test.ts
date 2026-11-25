// Migration 0030: Nachtragung alter Rohmaterial-Sets aus `provenance.sources` (ADR 0021, „Altbestand“, #309). Getestet
// wird der Weg eines Updates: Eine Datenbank im Stand davor bekommt per SQL Sets ohne Favorit, deren Kandidaten Versionen
// normaler Assets in `sources` nennen, je eines für jede Bedingung, die fehlt, und kaputte Herkunft; dann öffnet `openDb`
// sie mit allen Migrationen.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { expect, test } from "vitest";
import { migrationsBefore } from "../../test/migrations.ts";
import { getCandidateSet, inbox, listCandidates, openDb, schema } from "./index.ts";

const MIGRATION = "0030_raw_backfill";
const SHA = "a".repeat(64);
const P = "zwergen-idler";

/** Herkunft mit `sources` (als JSON-Text, `sources` beliebig). */
const sourcing = (sources: unknown) => JSON.stringify({ tool: "blender", sources });

type Row = Record<string, unknown>;
/** Alle Zeilen, die die Migration berühren könnte, je Tabelle nach Schlüssel. */
const dump = (sqlite: Database.Database) => {
  const rows = (query: string, key: string) =>
    Object.fromEntries((sqlite.prepare(query).all() as Row[]).map((r) => [r[key], r]));
  return {
    assets: rows("SELECT * FROM assets", "id"),
    versions: rows(
      "SELECT id, asset_id, number, note, status, provenance, created_by, created_at FROM versions",
      "id",
    ),
    candidates: rows("SELECT * FROM candidates", "version_id"),
    comments: rows("SELECT * FROM comments", "id"),
    audit: (sqlite.prepare("SELECT count(*) AS n FROM audit_events").get() as { n: number }).n,
  };
};

test("alte Rohmaterial-Sets bekommen Ziel, Version im Ziel, Favorit und Wahl aus `sources`; alle anderen bleiben", {
  // Eigenes Test-Timeout: Alle Migrationen einer frischen Datenbank, zweimal, auf dem langsamen NAS-Runner.
  timeout: 20_000,
}, () => {
  const root = mkdtempSync(join(tmpdir(), "kiste-raw-backfill-migration-"));
  try {
    const dataDir = join(root, "data");
    mkdirSync(dataDir);
    migrationsBefore(MIGRATION, join(root, "before"));
    const sqlite = new Database(join(dataDir, "kiste.db"));
    migrate(drizzle(sqlite, { schema }), { migrationsFolder: join(root, "before") });

    const now = 1_000_000;
    const insertAsset = sqlite.prepare(
      `INSERT INTO assets (id, project_id, slug, name, type, kind, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'image', ?, ${now}, ${now + 5})`,
    );
    const insertVersion = sqlite.prepare(
      `INSERT INTO versions (id, asset_id, number, status, metadata, provenance, created_at)
       VALUES (?, ?, ?, ?, '{}', ?, ?)`,
    );
    /** Ein Set mit `n` Kandidaten (Versionen `<id>-1` …), Slug `id`. */
    const set = (id: string, n: number, project = "p1") => {
      insertAsset.run(id, project, id, id, "candidate_set");
      for (let number = 1; number <= n; number++) {
        insertVersion.run(`${id}-${number}`, id, number, "draft", "{}", now + number);
        sqlite.exec(`
          INSERT INTO version_files (version_id, path, blob_sha256, role)
            VALUES ('${id}-${number}', '${id}_${number}.png', '${SHA}', 'main');
          INSERT INTO candidates (version_id) VALUES ('${id}-${number}');
        `);
      }
    };
    /**
     * Ein normales Asset mit einer Version je Herkunft (`<id>-1` …, roher JSON-Text, auch kaputter); die letzte ist die
     * aktuelle.
     */
    const asset = (id: string, provenances: string[], project = "p1") => {
      insertAsset.run(id, project, id, id, "asset");
      provenances.forEach((provenance, i) => {
        insertVersion.run(`${id}-${i + 1}`, id, i + 1, "draft", provenance, now + 100 * (i + 1));
      });
      sqlite.exec(
        `UPDATE assets SET current_version_id = '${id}-${provenances.length}' WHERE id = '${id}'`,
      );
    };

    sqlite.exec(`
      INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p1', '${P}', 'Zwergen', ${now}, ${now});
      INSERT INTO projects (id, slug, name, created_at, updated_at) VALUES ('p2', 'kritzel', 'Kritzel', ${now}, ${now});
      INSERT INTO blobs (sha256, size, mime, created_at) VALUES ('${SHA}', 1, 'image/png', ${now});
      INSERT INTO users (id, handle, name, kind, created_at) VALUES ('u1', 'rainer', 'Rainer', 'human', ${now});
    `);

    // Der Fall „durst“: Version 1 und 2 von „durst“ nennen Kandidat #1 von „durst-aufnahmen“ (2 neben einem Verweis auf
    // ein Asset und einem Kandidaten, den es nicht gibt), Version 3 ist eine spätere Fassung ohne `sources` und aktuell.
    set("durst-aufnahmen", 2);
    asset("durst", [
      sourcing([`${P}/durst-aufnahmen#1`]),
      sourcing([`${P}/durst-aufnahmen#1`, `${P}/fels@2`, `${P}/durst-aufnahmen#7`]),
      "{}",
    ]);
    sqlite.exec(`
      UPDATE versions SET status = 'approved' WHERE id = 'durst-1';
      UPDATE versions SET status = 'review' WHERE id = 'durst-2';
    `);
    // Die Form `@n`, mit dem Ziel schon beim Anlegen (dasselbe Asset): Kandidat #2.
    set("funken", 3);
    asset("funke", [sourcing([`${P}/funken@2`])]);
    sqlite.exec(`UPDATE assets SET set_target_id = 'funke' WHERE id = 'funken'`);
    // Nur die Version zählt nicht, die zwei Kandidaten nennt, die übrigen des Sets schon: „gm“ 1 nennt #1, 2 nennt #1 in
    // beiden Formen (ein Kandidat), 3 nennt #1 und @2. Die jüngste gezählte Version ist 2, nicht die jüngste nennende 3.
    set("gemischt", 2);
    asset("gm", [
      sourcing([`${P}/gemischt#1`]),
      sourcing([`${P}/gemischt#1`, `${P}/gemischt@1`]),
      sourcing([`${P}/gemischt#1`, `${P}/gemischt@2`]),
    ]);

    // Ab hier fehlt jedem Set eine Bedingung; es bleibt, wie es ist.
    // Zwei Kandidaten in einer Version, auch zweier Sets.
    set("zwei-kandidaten", 2);
    asset("zk", [sourcing([`${P}/zwei-kandidaten#1`, `${P}/zwei-kandidaten@2`])]);
    set("set-a", 1);
    set("set-b", 1);
    asset("ab", [sourcing([`${P}/set-a#1`, `${P}/set-b#1`])]);
    // Zwei Assets nennen denselben Kandidaten.
    set("zwei-assets", 1);
    asset("za-1", [sourcing([`${P}/zwei-assets#1`])]);
    asset("za-2", [sourcing([`${P}/zwei-assets#1`])]);
    // Zwei Versionen eines Assets nennen verschiedene Kandidaten.
    set("zwei-nummern", 2);
    asset("zn", [sourcing([`${P}/zwei-nummern#1`]), sourcing([`${P}/zwei-nummern#2`])]);
    // Ein anderes Ziel.
    set("fremdziel", 1);
    asset("boje", ["{}"]);
    asset("fz", [sourcing([`${P}/fremdziel#1`])]);
    sqlite.exec(`UPDATE assets SET set_target_id = 'boje' WHERE id = 'fremdziel'`);
    // Ein Favorit (Kandidat #2), ohne Version im Ziel.
    set("favorit", 2);
    asset("fav", [sourcing([`${P}/favorit#1`])]);
    sqlite.exec(
      `UPDATE assets SET set_favorite_id = 'favorit-2', set_pick_id = 'favorit-2' WHERE id = 'favorit'`,
    );
    // Eine Entscheidung „Keiner passt“.
    set("entschieden", 1);
    asset("ent", [sourcing([`${P}/entschieden#1`])]);
    sqlite.exec(`
      UPDATE assets SET set_outcome = 'none', set_outcome_reasons = '[]', set_outcome_note = '', set_outcome_by = 'u1',
        set_outcome_at = ${now + 50}
      WHERE id = 'entschieden';
    `);
    // Ein archiviertes Asset.
    set("archiv", 1);
    asset("arch", [sourcing([`${P}/archiv#1`])]);
    sqlite.exec(`UPDATE assets SET archived_at = ${now + 60} WHERE id = 'arch'`);
    // Ein Asset in einem anderen Projekt.
    set("projekt", 1);
    asset("fremd", [sourcing([`${P}/projekt#1`])], "p2");
    // Ein alter Slug des Sets.
    set("neuer-name", 1);
    asset("alt", [sourcing([`${P}/alter-name#1`])]);
    // Ein anderer Slug des Projekts (Projekt „kritzel“ gibt es, das Set liegt aber in „zwergen-idler“).
    set("alt-projekt", 1);
    asset("ap", [sourcing([`kritzel/alt-projekt#1`])]);
    // Ein Kandidat, den es nicht gibt.
    set("fehlt", 2);
    asset("fe", [sourcing([`${P}/fehlt#3`])]);
    // Eine Version, die schon Version eines Kandidaten im Ziel ist (Kopie aus dem Set „quelle“ mit Favorit).
    set("kopie", 1);
    set("quelle", 1);
    asset("ko", [sourcing([`${P}/kopie#1`])]);
    sqlite.exec(`
      UPDATE candidates SET target_version_id = 'ko-1' WHERE version_id = 'quelle-1';
      UPDATE assets SET set_target_id = 'ko', set_favorite_id = 'quelle-1', set_pick_id = 'quelle-1' WHERE id = 'quelle';
    `);
    // Schon ein Rohmaterial-Set (nach #307 angelegt), ohne Favorit: Version 1 und 2 von „gb“ nennen #1, Version 2 ist mit
    // `set_built` gemeldet und bleibt die Version von #1 im Ziel.
    set("gebaut", 2);
    asset("gb", [sourcing([`${P}/gebaut#1`]), sourcing([`${P}/gebaut#1`])]);
    sqlite.exec(`
      UPDATE assets SET set_raw = 1, set_target_id = 'gb' WHERE id = 'gebaut';
      UPDATE candidates SET target_version_id = 'gb-2' WHERE version_id = 'gebaut-1';
    `);
    // Ein Kandidat eines Folge-Sets (kein Asset der Art `asset`) nennt Kandidat #1.
    set("basis", 1);
    set("folge", 1);
    sqlite
      .prepare("UPDATE versions SET provenance = ? WHERE id = 'folge-1'")
      .run(sourcing([`${P}/basis#1`]));
    // `sources` als Text, als Objekt und mit Einträgen, die keine Zeichenketten sind.
    set("text", 1);
    asset("tx", [sourcing(`${P}/text#1`)]);
    set("objekt", 1);
    asset("ob", [sourcing({ ref: `${P}/objekt#1` })]);
    set("eintraege", 1);
    asset("ei", [sourcing([{ ref: `${P}/eintraege#1` }, [`${P}/eintraege#1`], 1, null, true])]);
    // Kaputte Herkunft: abgeschnittenes JSON, kein JSON, leer, JSON5, ein Array statt eines Objekts.
    set("kaputt", 1);
    asset("ka", [
      `{"sources": ["${P}/kaputt#1"`,
      `sources: ${P}/kaputt#1`,
      "",
      `{sources: ['${P}/kaputt#1']}`,
      JSON.stringify([`${P}/kaputt#1`]),
    ]);

    const before = dump(sqlite);
    expect(before.audit).toBe(0);
    sqlite.close();

    const db = openDb(dataDir);
    try {
      const sql = db.$client;
      const after = dump(sql);
      // Spalten späterer Migrationen (0032 Papierkorb) gab es vorher nicht.
      for (const row of Object.values(after.assets) as Row[]) {
        for (const key of Object.keys(row))
          if (!(key in (before.assets[row.id as string] as Row))) delete row[key];
      }

      // Genau die drei Sets und ihre Kandidaten ändern sich, sonst nichts: weder Assets (aktuelle Version, Ziel,
      // `updated_at`) noch Versionen (Status), Kommentare oder Audit.
      const expected = structuredClone(before);
      Object.assign(expected.assets["durst-aufnahmen"] as Row, {
        set_raw: 1,
        set_target_id: "durst",
        set_favorite_id: "durst-aufnahmen-1",
        set_pick_id: "durst-aufnahmen-1",
      });
      Object.assign(expected.candidates["durst-aufnahmen-1"] as Row, {
        target_version_id: "durst-2",
      });
      Object.assign(expected.assets.funken as Row, {
        set_raw: 1,
        set_favorite_id: "funken-2",
        set_pick_id: "funken-2",
      });
      Object.assign(expected.candidates["funken-2"] as Row, { target_version_id: "funke-1" });
      Object.assign(expected.assets.gemischt as Row, {
        set_raw: 1,
        set_target_id: "gm",
        set_favorite_id: "gemischt-1",
        set_pick_id: "gemischt-1",
      });
      Object.assign(expected.candidates["gemischt-1"] as Row, { target_version_id: "gm-2" });
      expect(after).toEqual(expected);
      expect(after.audit).toBe(0);
      expect(after.assets.durst).toMatchObject({ current_version_id: "durst-3" });

      // Wie Set und Kandidaten es lesen: Rohmaterial, Ziel mit der jüngsten nennenden Version, Favorit und Wahl #1, keine
      // Entscheidung; die aktuelle Version des Ziels bleibt 3.
      expect(getCandidateSet(db, "durst-aufnahmen")).toMatchObject({
        raw: true,
        favorite: 1,
        pick: 1,
        target: { assetId: "durst", ref: `${P}/durst`, version: 2, currentVersion: 3 },
        decision: null,
      });
      expect(
        listCandidates(db, "durst-aufnahmen").items.map((c) => c.targetVersion?.version ?? null),
      ).toEqual([2, null]);
      expect(getCandidateSet(db, "funken")).toMatchObject({
        raw: true,
        favorite: 2,
        pick: 2,
        target: { ref: `${P}/funke`, version: 1, currentVersion: 1 },
        decision: null,
      });
      expect(getCandidateSet(db, "gemischt")).toMatchObject({
        raw: true,
        favorite: 1,
        pick: 1,
        target: { ref: `${P}/gm`, version: 2, currentVersion: 3 },
        decision: null,
      });
      // Das Rohmaterial-Set mit gemeldeter Version bleibt eine Frage ohne Favorit; #1 liegt weiter als Version 2 im Ziel.
      expect(getCandidateSet(db, "gebaut")).toMatchObject({
        raw: true,
        favorite: null,
        pick: null,
        target: { ref: `${P}/gb` },
        decision: null,
      });
      expect(
        listCandidates(db, "gebaut").items.map((c) => c.targetVersion?.version ?? null),
      ).toEqual([2, null]);
      expect(getCandidateSet(db, "zwei-nummern")).toMatchObject({
        raw: false,
        favorite: null,
        pick: null,
        target: null,
      });

      // Mit Favorit warten die drei nicht mehr; die übrigen Sets ohne Favorit und Entscheidung schon.
      const waiting = inbox(db, { userId: "u1", side: "me", limit: 100 }).items.map(
        (e) => e.assetId,
      );
      expect(waiting).not.toContain("durst-aufnahmen");
      expect(waiting).not.toContain("funken");
      expect(waiting).not.toContain("gemischt");
      expect(waiting).toEqual(
        expect.arrayContaining([
          "zwei-nummern",
          "kaputt",
          "eintraege",
          "kopie",
          "alt-projekt",
          "gebaut",
        ]),
      );

      // Die temporären Tabellen sind weg.
      expect(
        sql.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'raw_backfill%'").all(),
      ).toEqual([]);
    } finally {
      db.$client.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
