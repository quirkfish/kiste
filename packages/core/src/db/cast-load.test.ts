// Besetzung unter Last (N-3, ADR 0025, #346): eine Seite der Besetzung samt Zählern und die Zähler aller Projekte (Start
// und Seitenleiste, ADR 0029, #390) bei 100.000 Versionen, nach dem Muster von `reach-load.test.ts`. Zuerst mit dem Seed
// auf 50 Projekte verteilt (rund 490 Assets je Projekt), dann mit allen Assets in einem Projekt als schlimmstem Fall.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { LOAD_ASSETS, type LoadSeed, loadProjectId, seedLoad } from "../../test/load-seed.ts";
import { CAST_STATES } from "../index.ts";
import { cast, castCounts, type Db, openDb } from "./index.ts";

const PROJECTS = 50;
const LIMIT_MS = 300;
/**
 * Das gemessene Projekt: Seine Assets (`i % 50 === 2`) sind Entwürfe ohne Threads, und sein Set wartet (`load-seed.ts`),
 * so dass jeder Zustand vorkommt.
 */
const MEASURED = loadProjectId(2);

let db: Db;
let seed: LoadSeed;
beforeAll(() => {
  db = openDb(mkdtempSync(join(tmpdir(), "kiste-cast-load-")));
  seed = seedLoad(db, { projects: PROJECTS });
  addUsage();
}, 180_000);

/**
 * „Im Spiel“ für jedes dritte Asset: die aktuelle Version (bei jedem neunten die Version davor) unter einem Pfad, bei
 * jedem sechsten unter einem zweiten; jedes fünfte hatte vorher Version 1 unter einem anderen Pfad (geschlossen). Jedes
 * Projekt hat einen Abgleich, und der Mensch hat in jedem Projekt einen Durchgang in der Mitte der Anlagezeiten.
 */
function addUsage() {
  const raw = db.$client;
  raw.transaction(() => {
    const now = Date.now();
    const ins = raw.prepare(
      "INSERT INTO usage (id, project_id, asset_id, version_id, path, modified, since, until) VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
    );
    const rows = raw
      .prepare("SELECT id, project_id AS projectId FROM assets WHERE kind = 'asset' ORDER BY id")
      .all() as { id: string; projectId: string }[];
    // Seit vor allen Anlagezeiten im Spiel: Neu sind dann nur die nach dem Durchgang angelegten Assets.
    const since = now - 30_000_000;
    for (const [i, a] of rows.entries()) {
      if (i % 4 === 2 || i % 3 === 0) {
        ins.run(`u${i}c`, a.projectId, a.id, `${a.id}v1`, `old/${a.id}.png`, since, since + 1000);
      }
      if (i % 3 !== 0) continue;
      const version = i % 9 === 0 ? 3 : 4;
      ins.run(`u${i}a`, a.projectId, a.id, `${a.id}v${version}`, `game/${a.id}.png`, since, null);
      if (i % 6 === 0) {
        ins.run(`u${i}b`, a.projectId, a.id, `${a.id}v${version}`, `alt/${a.id}.png`, since, null);
      }
    }
    raw.prepare("UPDATE projects SET usage_synced_at = ?").run(now);
    // „Gebraucht für“ (ADR 0028) an jedem siebten Asset; im Spiel schlägt das Spiel.
    raw
      .prepare(
        "UPDATE assets SET needed_for = 'website', needed_at = ? WHERE kind = 'asset' AND rowid % 7 = 1",
      )
      .run(now);
    const insSeen = raw.prepare(
      "INSERT INTO project_seen (user_id, project_id, seen_at) VALUES (?, ?, ?)",
    );
    // Die Anlagezeiten reichen von jetzt bis 24.500 s davor (`load-seed.ts`).
    for (const id of seed.projectIds) insSeen.run(seed.human.id, id, now - 12_000_000);
  })();
}

const timed = (run: () => unknown) => {
  run(); // Aufwärmen (Statements, Seiten-Cache)
  const start = performance.now();
  run();
  return performance.now() - start;
};

/** Die gemessenen Aufrufe für das Projekt `project`. */
function calls(project: string) {
  const userId = seed.human.id;
  const first = cast(db, { userId, project });
  return {
    seite1: () => cast(db, { userId, project }),
    seite2: () => cast(db, { userId, project, cursor: first.nextCursor ?? undefined }),
    neu: () => cast(db, { userId, project, state: "new" }),
    imSpiel: () => cast(db, { userId, project, state: "in_game" }),
    bilder: () => cast(db, { userId, project, type: "image" }),
    handeln: () => cast(db, { userId, project, actionableProjectIds: seed.projectIds }),
    zaehlerAllerProjekte: () => castCounts(db, { userId }),
  };
}

/**
 * Die Zähler aller Projekte in einer Rechnung (`castCounts`, für Start und Seitenleiste) sind je Projekt die der
 * Besetzung (`cast(…).counts`, eine Rechnung je Projekt), mit dem Abgleich. Liefert die Zähler.
 */
function expectCountsLikeCast() {
  const userId = seed.human.id;
  const counts = castCounts(db, { userId });
  // Der Seed nennt die Projekte so, dass die Reihenfolge nach Name die der IDs ist.
  expect(counts.map((c) => c.projectId)).toEqual(seed.projectIds);
  for (const entry of counts) {
    const single = cast(db, { userId, project: entry.projectId });
    expect(entry.counts, entry.projectSlug).toEqual(single.counts);
    expect(entry.syncedAt, entry.projectSlug).toEqual(single.syncedAt);
    expect(entry.syncedAt, entry.projectSlug).not.toBeNull();
  }
  return counts;
}

function measure(project: string) {
  const table = Object.entries(calls(project)).map(([name, run]) => [name, timed(run)] as const);
  console.info(
    [
      `Besetzung N-3 (${project}, ms):`,
      ...table.map(([name, ms]) => `${name} | ${ms.toFixed(1)}`),
    ].join("\n"),
  );
  for (const [name, ms] of table) {
    expect(ms, `${name}: ${ms.toFixed(1)} ms`).toBeLessThan(LIMIT_MS);
  }
}

describe("Besetzung unter Last (N-3, #346)", () => {
  test("Der Seed hat 100.000 Versionen, und die Besetzung hat Einträge in jedem Zustand", () => {
    const n = (sql: string) => (db.$client.prepare(sql).get() as { n: number }).n;
    expect(n("SELECT count(*) AS n FROM versions")).toBe(100_000);
    const result = cast(db, { userId: seed.human.id, project: MEASURED });
    const inFirst = n(
      `SELECT count(*) AS n FROM assets WHERE kind = 'asset' AND project_id = '${MEASURED}'`,
    );
    const total = Object.values(result.counts).reduce((a, b) => a + b, 0);
    // Alle Assets genau einmal, dazu das wartende Set ohne Ziel des Projekts.
    expect(total).toBe(inFirst + 1);
    for (const [state, count] of Object.entries(result.counts)) {
      expect(count, state).toBeGreaterThan(0);
    }
    expect(result.items).toHaveLength(50);
    expect(result.nextCursor).not.toBeNull();
  });

  test(`eine Seite samt Zählern und die Zähler aller Projekte (Start, Seitenleiste) bleiben bei ${PROJECTS} Projekten unter ${LIMIT_MS} ms`, {
    timeout: 60_000,
  }, () => {
    measure(MEASURED);
  });

  test(`die Zähler aller ${PROJECTS} Projekte sind je Projekt die der Besetzung, und jeder Zustand kommt vor`, {
    timeout: 60_000,
  }, () => {
    const counts = expectCountsLikeCast();
    expect(counts).toHaveLength(PROJECTS);
    for (const state of CAST_STATES) {
      expect(
        counts.some((c) => c.counts[state] > 0),
        state,
      ).toBe(true);
    }
  });

  test(`… und mit allen ${LOAD_ASSETS} Assets in einem Projekt`, { timeout: 60_000 }, () => {
    db.$client.prepare("UPDATE assets SET project_id = ? WHERE kind = 'asset'").run(MEASURED);
    db.$client.prepare("UPDATE usage SET project_id = ?").run(MEASURED);
    const result = cast(db, { userId: seed.human.id, project: MEASURED });
    expect(Object.values(result.counts).reduce((a, b) => a + b, 0)).toBe(LOAD_ASSETS + 1);
    measure(MEASURED);
    // Auch die Zähler aller Projekte stimmen: Das eine hat alle Assets, die übrigen höchstens ihr wartendes Set.
    const counts = expectCountsLikeCast();
    const measured = counts.find((c) => c.projectId === MEASURED);
    expect(Object.values(measured?.counts ?? {}).reduce((a, b) => a + b, 0)).toBe(LOAD_ASSETS + 1);
  });
});
