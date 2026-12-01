// Cast under load (N-3, ADR 0025): one page of the cast with its counters and the counters of all projects (start page
// and sidebar, ADR 0029) with 100,000 versions, following the pattern of `reach-load.test.ts`. First with the seed
// spread over 50 projects (about 490 assets per project), then with all assets in one project as the worst case.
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
 * The measured project: its assets (`i % 50 === 2`) are drafts without threads, and its set is waiting (`load-seed.ts`),
 * so every state occurs.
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
 * "In game" for every third asset: the current version (for every ninth the version before) under one path, for every
 * sixth under a second one; every fifth had version 1 under another path before (closed). Every project has a sync, and
 * the human has a pass in every project in the middle of the creation times.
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
    // In game since before all creation times: then only the assets created after the pass are new.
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
    // "Needed for" (ADR 0028) on every seventh asset; in game beats it.
    raw
      .prepare(
        "UPDATE assets SET needed_for = 'website', needed_at = ? WHERE kind = 'asset' AND rowid % 7 = 1",
      )
      .run(now);
    const insSeen = raw.prepare(
      "INSERT INTO project_seen (user_id, project_id, seen_at) VALUES (?, ?, ?)",
    );
    // The creation times range from now to 24,500 s before (`load-seed.ts`).
    for (const id of seed.projectIds) insSeen.run(seed.human.id, id, now - 12_000_000);
  })();
}

const timed = (run: () => unknown) => {
  run(); // warm-up (statements, page cache)
  const start = performance.now();
  run();
  return performance.now() - start;
};

/** The measured calls for project `project`. */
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
 * The counters of all projects in one computation (`castCounts`, for start page and sidebar) are per project those of
 * the cast (`cast(…).counts`, one computation per project), with the sync. Returns the counters.
 */
function expectCountsLikeCast() {
  const userId = seed.human.id;
  const counts = castCounts(db, { userId });
  // The seed names the projects so that the order by name is that of the IDs.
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

describe("Cast under load (N-3)", () => {
  test("the seed has 100,000 versions, and the cast has entries in every state", () => {
    const n = (sql: string) => (db.$client.prepare(sql).get() as { n: number }).n;
    expect(n("SELECT count(*) AS n FROM versions")).toBe(100_000);
    const result = cast(db, { userId: seed.human.id, project: MEASURED });
    const inFirst = n(
      `SELECT count(*) AS n FROM assets WHERE kind = 'asset' AND project_id = '${MEASURED}'`,
    );
    const total = Object.values(result.counts).reduce((a, b) => a + b, 0);
    // All assets exactly once, plus the project's waiting set without a target.
    expect(total).toBe(inFirst + 1);
    for (const [state, count] of Object.entries(result.counts)) {
      expect(count, state).toBeGreaterThan(0);
    }
    expect(result.items).toHaveLength(50);
    expect(result.nextCursor).not.toBeNull();
  });

  test(`one page with counters and the counters of all projects (start page, sidebar) stay under ${LIMIT_MS} ms with ${PROJECTS} projects`, {
    timeout: 60_000,
  }, () => {
    measure(MEASURED);
  });

  test(`the counters of all ${PROJECTS} projects are per project those of the cast, and every state occurs`, {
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

  test(`… and with all ${LOAD_ASSETS} assets in one project`, { timeout: 60_000 }, () => {
    db.$client.prepare("UPDATE assets SET project_id = ? WHERE kind = 'asset'").run(MEASURED);
    db.$client.prepare("UPDATE usage SET project_id = ?").run(MEASURED);
    const result = cast(db, { userId: seed.human.id, project: MEASURED });
    expect(Object.values(result.counts).reduce((a, b) => a + b, 0)).toBe(LOAD_ASSETS + 1);
    measure(MEASURED);
    // The counters of all projects are right too: the one has all assets, the others at most their waiting set.
    const counts = expectCountsLikeCast();
    const measured = counts.find((c) => c.projectId === MEASURED);
    expect(Object.values(measured?.counts ?? {}).reduce((a, b) => a + b, 0)).toBe(LOAD_ASSETS + 1);
  });
});
