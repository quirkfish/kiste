// Project filter under load (N-3): how do search, lists, tags, inbox and open feedback behave with 100,000 versions
// when the reach (`projectIds`) names 1, 12 or 600 projects? The baseline is the same call without a list.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { LOAD_ASSETS, type LoadSeed, loadProjectId, seedLoad } from "../../test/load-seed.ts";
import {
  type Db,
  inbox,
  inboxCounts,
  listAssets,
  listProjects,
  listUsers,
  openDb,
  openFeedback,
  openRejections,
  searchAssets,
  suggestTags,
} from "./index.ts";

const PROJECTS = 600;
const LIMIT_MS = 300;

let db: Db;
let seed: LoadSeed;
beforeAll(() => {
  db = openDb(mkdtempSync(join(tmpdir(), "kiste-reach-load-")));
  seed = seedLoad(db, { projects: PROJECTS });
  addMembers();
}, 180_000);

/**
 * Memberships for `listUsers`: the seed's human is a member of all projects (600 memberships), plus 300 more humans in
 * two projects each.
 */
const OTHER_HUMANS = 300;
function addMembers() {
  const raw = db.$client;
  raw.transaction(() => {
    const now = Date.now();
    const insUser = raw.prepare(
      "INSERT INTO users (id, handle, name, kind, created_at) VALUES (?, ?, ?, 'human', ?)",
    );
    const insMember = raw.prepare(
      "INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)",
    );
    for (const id of seed.projectIds) insMember.run(id, seed.human.id, "editor", now);
    for (let i = 0; i < OTHER_HUMANS; i++) {
      const id = `u-mensch-${i}`;
      insUser.run(id, `mensch-${i}`, `Mensch ${i}`, now);
      insMember.run(loadProjectId(i % PROJECTS), id, "viewer", now);
      insMember.run(loadProjectId((i * 7 + 1) % PROJECTS), id, "commenter", now);
    }
  })();
}

type Reach = readonly string[] | undefined;
/** The measured reaches: baseline without a list, then lists with 1, 12 and 600 projects. */
const reaches = (): Record<string, Reach> => ({
  basis: undefined,
  eins: seed.projectIds.slice(0, 1),
  zwoelf: seed.projectIds.slice(0, 12),
  all: seed.projectIds,
});
/** The project for the cases with `project`; it lies in every reach except `[]`. */
const FIRST = loadProjectId(0);
const NOW = new Date(Date.now() + 60_000);

const bedarf = { q: "spaceship rusty dragon", match: "any", sort: "approved" } as const;
const ohneSuche = { type: "image", sort: "updated" } as const;

/** Projects in which the human may act: the reach, for the baseline all projects as a list. */
const actionable = (reach: Reach) => reach ?? seed.projectIds;

/** All calls for one reach, as thunks, so measuring and checking use the same ones. */
function calls(reach: Reach) {
  const { human, agent } = seed;
  return {
    sucheBedarf: () => searchAssets(db, { ...bedarf, projectIds: reach }),
    filterSeite1: () => searchAssets(db, { ...ohneSuche, projectIds: reach }),
    sets: () => searchAssets(db, { kind: "candidate_set", projectIds: reach }),
    listAssets: () => listAssets(db, { projectIds: reach }),
    listProjects: () => listProjects(db, { ids: reach }),
    suggestTags: () => suggestTags(db, "style", 20, reach),
    openFeedback: () => openFeedback(db, { userId: agent.id, projectIds: reach, now: NOW }),
    openRejections: () => openRejections(db, { createdBy: agent.id, projectIds: reach }),
    inboxIch: () => inbox(db, { userId: human.id, side: "me", projectIds: reach }),
    inboxAgenten: () => inbox(db, { userId: human.id, side: "agents", projectIds: reach }),
    inboxCounts: () => inboxCounts(db, { userId: human.id, projectIds: reach }),
    // `review` and `candidates` only where the human may act; here the same projects as the reach (for the baseline
    // all 600 as a list), so the list really goes into the query.
    inboxIchHandeln: () =>
      inbox(db, {
        userId: human.id,
        side: "me",
        projectIds: reach,
        actionableProjectIds: actionable(reach),
      }),
    inboxAgentenHandeln: () =>
      inbox(db, {
        userId: human.id,
        side: "agents",
        projectIds: reach,
        actionableProjectIds: actionable(reach),
      }),
    inboxCountsHandeln: () =>
      inboxCounts(db, {
        userId: human.id,
        projectIds: reach,
        actionableProjectIds: actionable(reach),
      }),
    // A human's view of others: members of the projects in their reach plus themselves.
    listUsers: () =>
      listUsers(db, {
        view: { kind: "members", projectIds: actionable(reach), selfId: human.id },
        limit: 1000,
      }),
  };
}

describe("Project filter under load (N-3)", () => {
  test("the seed has 100,000 versions, 10,000 comments, 600 projects, and there is real work", () => {
    const n = (sql: string) => (db.$client.prepare(sql).get() as { n: number }).n;
    expect(n("SELECT count(*) AS n FROM versions")).toBe(100_000);
    expect(n("SELECT count(*) AS n FROM comments")).toBe(10_000);
    expect(n("SELECT count(*) AS n FROM projects")).toBe(PROJECTS);
    // Every project has assets; the 50 sets lie in the first 50 projects.
    expect(n("SELECT count(DISTINCT project_id) AS n FROM assets WHERE kind = 'asset'")).toBe(
      PROJECTS,
    );
    expect(n("SELECT count(*) AS n FROM assets WHERE kind = 'candidate_set'")).toBe(50);
    // The human decided "None fits" on every fourth set (ADR 0020); the others wait for them.
    expect(n("SELECT count(*) AS n FROM assets WHERE set_outcome = 'none'")).toBe(12);

    for (const [name, reach] of Object.entries(reaches())) {
      const c = calls(reach);
      const counts = c.inboxCounts();
      expect(counts.me, `${name}: inbox "me"`).toBeGreaterThan(0);
      expect(counts.agents, `${name}: inbox "agents"`).toBeGreaterThan(0);
      expect(c.openFeedback().items.length, `${name}: offenes Feedback`).toBeGreaterThan(0);
    }
    // The first project has no rejection (`i % 10 === 3` hits no multiple of 600), the others do.
    expect(openRejections(db, { createdBy: seed.agent.id }).length).toBeGreaterThan(0);
    expect(calls(reaches().zwoelf).openRejections().length).toBeGreaterThan(0);
  });

  test(`all cases stay under ${LIMIT_MS} ms for the baseline and the reaches 1, 12 and 600`, {
    timeout: 120_000,
  }, () => {
    const timed = (run: () => unknown) => {
      run(); // warm-up (statements, page cache)
      const start = performance.now();
      const result = run();
      return { ms: performance.now() - start, result };
    };
    const table: Record<string, Record<string, number | undefined>> = {};
    const record = (reachName: string, caseName: string, ms: number | undefined) => {
      table[caseName] ??= {};
      (table[caseName] as Record<string, number | undefined>)[reachName] = ms;
    };

    for (const [reachName, reach] of Object.entries(reaches())) {
      const c = calls(reach);
      for (const [caseName, run] of Object.entries(c)) {
        record(reachName, caseName, timed(run).ms);
      }
      // Second page of the filter search, if there is one (in the single project all images fit on one page).
      const cursor = searchAssets(db, { ...ohneSuche, projectIds: reach }).nextCursor;
      record(
        reachName,
        "filterSeite2",
        cursor
          ? timed(() => searchAssets(db, { ...ohneSuche, projectIds: reach, cursor })).ms
          : undefined,
      );
      const { human } = seed;
      record(
        reachName,
        "inboxIchProjekt",
        timed(() => inbox(db, { userId: human.id, side: "me", project: FIRST, projectIds: reach }))
          .ms,
      );
      record(
        reachName,
        "inboxAgentenProjekt",
        timed(() =>
          inbox(db, { userId: human.id, side: "agents", project: FIRST, projectIds: reach }),
        ).ms,
      );
      for (const side of ["me", "agents"] as const) {
        record(
          reachName,
          `inbox${side === "me" ? "Ich" : "Agenten"}ProjektHandeln`,
          timed(() =>
            inbox(db, {
              userId: human.id,
              side,
              project: FIRST,
              projectIds: reach,
              actionableProjectIds: actionable(reach),
            }),
          ).ms,
        );
      }
    }

    const fmt = (ms: number | undefined) => (ms === undefined ? "–" : ms.toFixed(1));
    const names = Object.keys(reaches());
    console.info(
      [
        `Projektfilter N-3 (ms): Fall | ${names.join(" | ")}`,
        ...Object.entries(table).map(
          ([caseName, row]) => `${caseName} | ${names.map((n) => fmt(row[n])).join(" | ")}`,
        ),
      ].join("\n"),
    );
    for (const [caseName, row] of Object.entries(table)) {
      for (const [reachName, ms] of Object.entries(row)) {
        if (ms === undefined) continue;
        expect(ms, `${caseName} (${reachName}): ${ms.toFixed(1)} ms`).toBeLessThan(LIMIT_MS);
      }
    }
  });

  test("the answers are right: only projects of the list, unknown IDs change nothing, [] returns nothing", {
    timeout: 120_000,
  }, () => {
    const { human, agent } = seed;
    const r = reaches();
    const base = calls(undefined);
    const inFirst = Math.ceil(LOAD_ASSETS / PROJECTS); // Assets 0, 600, …, 24.000

    // One project: lists and search contain exactly its assets, as with `project`.
    const one = r.eins as readonly string[];
    const listed = listAssets(db, { projectIds: one, limit: 100 }).items;
    expect(listed).toHaveLength(inFirst);
    expect(listed.every((a) => a.projectId === FIRST)).toBe(true);
    expect(listed).toEqual(listAssets(db, { project: FIRST, limit: 100 }).items);
    const searched = searchAssets(db, { projectIds: one, limit: 100 }).items;
    expect(searched).toHaveLength(inFirst);
    expect(searched.every((a) => a.projectId === FIRST)).toBe(true);
    // In the first project every current version carries the prompt "forest forest".
    const forest = { q: "forest dragon", match: "any", sort: "approved", limit: 100 } as const;
    const forestOne = searchAssets(db, { ...forest, projectIds: one }).items;
    expect(forestOne).toHaveLength(inFirst);
    expect(forestOne).toEqual(searchAssets(db, { ...forest, project: FIRST }).items);
    // The view of other humans: only members of the one project (see `addMembers`), plus the human and the agents.
    expect(
      calls(one)
        .listUsers()
        .map((u) => u.handle),
    ).toEqual(["alex", "comfy-bot", "mensch-0", "mensch-257"]);
    expect(calls(r.all).listUsers()).toHaveLength(OTHER_HUMANS + 2);
    const setsOne = calls(one).sets().items;
    expect(setsOne.map((s) => s.projectId)).toEqual([FIRST]);

    // Projects: 1, 12, for 600 the same as the baseline.
    expect(
      calls(one)
        .listProjects()
        .map((p) => p.id),
    ).toEqual([FIRST]);
    expect(calls(r.zwoelf).listProjects()).toHaveLength(12);
    expect(calls(r.all).listProjects()).toEqual(base.listProjects());

    // Twelve projects: everything comes from these.
    const twelve = new Set(r.zwoelf);
    const c12 = calls(r.zwoelf);
    for (const hit of [
      ...c12.sucheBedarf().items,
      ...c12.filterSeite1().items,
      ...c12.sets().items,
    ]) {
      expect(twelve.has(hit.projectId)).toBe(true);
    }
    for (const asset of c12.listAssets().items) expect(twelve.has(asset.projectId)).toBe(true);
    for (const entry of [...c12.inboxIch().items, ...c12.inboxAgenten().items]) {
      expect(twelve.has(entry.projectId)).toBe(true);
    }
    const slugs12 = new Set(seed.projectIds.slice(0, 12)); // slug = ID in the seed
    for (const group of c12.openFeedback().items) expect(slugs12.has(group.projectSlug)).toBe(true);
    for (const rejection of c12.openRejections()) {
      expect(slugs12.has(rejection.asset.ref.split("/")[0] ?? "")).toBe(true);
    }

    // All 600: every call returns the same as the baseline.
    const all = calls(r.all);
    for (const [name, run] of Object.entries(base)) {
      expect(all[name as keyof typeof all](), name).toEqual(run());
    }

    // An unknown ID in the list changes nothing.
    for (const [reachName, reach] of Object.entries(r)) {
      if (!reach) continue;
      const plain = calls(reach);
      const withUnknown = calls([...reach, "unknown"]);
      for (const [name, run] of Object.entries(plain)) {
        expect(withUnknown[name as keyof typeof withUnknown](), `${reachName}: ${name}`).toEqual(
          run(),
        );
      }
    }

    // `[]` means: nothing, never read as "all".
    const none = calls([]);
    expect(none.sucheBedarf().items).toEqual([]);
    expect(none.filterSeite1().items).toEqual([]);
    expect(none.sets().items).toEqual([]);
    expect(none.listAssets().items).toEqual([]);
    expect(none.listProjects()).toEqual([]);
    expect(none.suggestTags()).toEqual([]);
    expect(none.openFeedback().items).toEqual([]);
    expect(none.openRejections()).toEqual([]);
    expect(none.inboxIch().items).toEqual([]);
    expect(none.inboxAgenten().items).toEqual([]);
    expect(none.inboxCounts()).toEqual({ me: 0, agents: 0 });
    expect(none.inboxIchHandeln().items).toEqual([]);
    expect(none.inboxAgentenHandeln().items).toEqual([]);
    expect(none.inboxCountsHandeln()).toEqual({ me: 0, agents: 0 });
    // Without a reach the human sees only themselves and the agents.
    expect(none.listUsers().map((u) => u.handle)).toEqual(["alex", "comfy-bot"]);
    // A project outside the list counts as not found.
    const notFound = expect.objectContaining({ code: "not_found" });
    expect(() =>
      inbox(db, { userId: human.id, side: "me", project: FIRST, projectIds: [] }),
    ).toThrow(notFound);
    expect(() => openFeedback(db, { userId: agent.id, project: FIRST, projectIds: [] })).toThrow(
      notFound,
    );
    expect(() => listAssets(db, { project: FIRST, projectIds: [] })).toThrow(notFound);
    expect(() => searchAssets(db, { project: FIRST, projectIds: [] })).toThrow(notFound);
  });
});
