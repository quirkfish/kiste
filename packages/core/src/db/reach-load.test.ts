// Projektfilter unter Last (N-3, #174): Wie verhalten sich Suche, Listen, Tags, Eingang und offenes Feedback bei
// 100.000 Versionen, wenn die Reichweite (`projectIds`) 1, 12 oder 600 Projekte nennt? Grundlage für #175, das jedem
// Menschen eine solche Liste gibt. Basis ist derselbe Aufruf ohne Liste.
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
 * Mitgliedschaften für `listUsers` (#184): Der Mensch des Seeds ist in allen Projekten Mitglied (600 Mitgliedschaften),
 * dazu 300 weitere Menschen in je zwei Projekten.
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
/** Die gemessenen Reichweiten: Basis ohne Liste, dann Listen mit 1, 12 und 600 Projekten. */
const reaches = (): Record<string, Reach> => ({
  basis: undefined,
  eins: seed.projectIds.slice(0, 1),
  zwoelf: seed.projectIds.slice(0, 12),
  alle: seed.projectIds,
});
/** Das Projekt für die Fälle mit `project`; liegt in jeder Reichweite außer `[]`. */
const FIRST = loadProjectId(0);
const NOW = new Date(Date.now() + 60_000);

const bedarf = { q: "spaceship rusty dragon", match: "any", sort: "approved" } as const;
const ohneSuche = { type: "image", sort: "updated" } as const;

/** Projekte, in denen der Mensch handeln darf (#184): die Reichweite, bei der Basis alle Projekte als Liste. */
const actionable = (reach: Reach) => reach ?? seed.projectIds;

/** Alle Aufrufe des Issues für eine Reichweite, als Thunks, damit Messung und Prüfung dieselben benutzen. */
function calls(reach: Reach) {
  const { human, agent } = seed;
  return {
    sucheBedarf: () => searchAssets(db, { ...bedarf, projectIds: reach }),
    filterSeite1: () => searchAssets(db, { ...ohneSuche, projectIds: reach }),
    sets: () => searchAssets(db, { kind: "candidate_set", projectIds: reach }),
    listAssets: () => listAssets(db, { projectIds: reach }),
    listProjects: () => listProjects(db, { ids: reach }),
    suggestTags: () => suggestTags(db, "stil", 20, reach),
    openFeedback: () => openFeedback(db, { userId: agent.id, projectIds: reach, now: NOW }),
    openRejections: () => openRejections(db, { createdBy: agent.id, projectIds: reach }),
    inboxIch: () => inbox(db, { userId: human.id, side: "me", projectIds: reach }),
    inboxAgenten: () => inbox(db, { userId: human.id, side: "agents", projectIds: reach }),
    inboxCounts: () => inboxCounts(db, { userId: human.id, projectIds: reach }),
    // #184: `review` und `candidates` nur, wo der Mensch handeln darf; hier dieselben Projekte wie die Reichweite (bei
    // der Basis alle 600 als Liste), damit die Liste wirklich in die Abfrage geht.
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
    // Die Sicht eines Menschen auf andere: Mitglieder der Projekte seiner Reichweite plus er selbst.
    listUsers: () =>
      listUsers(db, {
        view: { kind: "members", projectIds: actionable(reach), selfId: human.id },
        limit: 1000,
      }),
  };
}

describe("Projektfilter unter Last (N-3, #174)", () => {
  test("Der Seed hat 100.000 Versionen, 10.000 Kommentare, 600 Projekte, und es gibt echte Arbeit", () => {
    const n = (sql: string) => (db.$client.prepare(sql).get() as { n: number }).n;
    expect(n("SELECT count(*) AS n FROM versions")).toBe(100_000);
    expect(n("SELECT count(*) AS n FROM comments")).toBe(10_000);
    expect(n("SELECT count(*) AS n FROM projects")).toBe(PROJECTS);
    // Jedes Projekt hat Assets; die 50 Sets liegen in den ersten 50 Projekten.
    expect(n("SELECT count(DISTINCT project_id) AS n FROM assets WHERE kind = 'asset'")).toBe(
      PROJECTS,
    );
    expect(n("SELECT count(*) AS n FROM assets WHERE kind = 'candidate_set'")).toBe(50);
    // Über jedes vierte Set hat der Mensch „Keiner passt“ entschieden (ADR 0020); die übrigen warten auf ihn.
    expect(n("SELECT count(*) AS n FROM assets WHERE set_outcome = 'none'")).toBe(12);

    for (const [name, reach] of Object.entries(reaches())) {
      const c = calls(reach);
      const counts = c.inboxCounts();
      expect(counts.me, `${name}: Eingang „Ich“`).toBeGreaterThan(0);
      expect(counts.agents, `${name}: Eingang „Agenten“`).toBeGreaterThan(0);
      expect(c.openFeedback().items.length, `${name}: offenes Feedback`).toBeGreaterThan(0);
    }
    // Im ersten Projekt liegt keine Verwerfung (`i % 10 === 3` trifft kein Vielfaches von 600), in den übrigen schon.
    expect(openRejections(db, { createdBy: seed.agent.id }).length).toBeGreaterThan(0);
    expect(calls(reaches().zwoelf).openRejections().length).toBeGreaterThan(0);
  });

  test(`Alle Fälle bleiben für die Basis und die Reichweiten 1, 12 und 600 unter ${LIMIT_MS} ms`, {
    timeout: 120_000,
  }, () => {
    const timed = (run: () => unknown) => {
      run(); // Aufwärmen (Statements, Seiten-Cache)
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
      // Zweite Seite der Filtersuche, soweit es eine gibt (im einzelnen Projekt passen alle Bilder auf eine Seite).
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

  test("Die Antworten stimmen: nur Projekte der Liste, unbekannte IDs ändern nichts, [] liefert nichts", {
    timeout: 120_000,
  }, () => {
    const { human, agent } = seed;
    const r = reaches();
    const base = calls(undefined);
    const inFirst = Math.ceil(LOAD_ASSETS / PROJECTS); // Assets 0, 600, …, 24.000

    // Ein Projekt: Listen und Suche enthalten genau dessen Assets, wie mit `project`.
    const one = r.eins as readonly string[];
    const listed = listAssets(db, { projectIds: one, limit: 100 }).items;
    expect(listed).toHaveLength(inFirst);
    expect(listed.every((a) => a.projectId === FIRST)).toBe(true);
    expect(listed).toEqual(listAssets(db, { project: FIRST, limit: 100 }).items);
    const searched = searchAssets(db, { projectIds: one, limit: 100 }).items;
    expect(searched).toHaveLength(inFirst);
    expect(searched.every((a) => a.projectId === FIRST)).toBe(true);
    // Im ersten Projekt trägt jede aktuelle Version den Prompt „forest forest“.
    const forest = { q: "forest dragon", match: "any", sort: "approved", limit: 100 } as const;
    const forestOne = searchAssets(db, { ...forest, projectIds: one }).items;
    expect(forestOne).toHaveLength(inFirst);
    expect(forestOne).toEqual(searchAssets(db, { ...forest, project: FIRST }).items);
    // Die Sicht auf andere Menschen: nur Mitglieder des einen Projekts (siehe `addMembers`), dazu der Mensch und die Agenten.
    expect(
      calls(one)
        .listUsers()
        .map((u) => u.handle),
    ).toEqual(["comfy-bot", "mensch-0", "mensch-257", "rainer"]);
    expect(calls(r.alle).listUsers()).toHaveLength(OTHER_HUMANS + 2);
    const setsOne = calls(one).sets().items;
    expect(setsOne.map((s) => s.projectId)).toEqual([FIRST]);

    // Projekte: 1, 12, bei 600 dasselbe wie die Basis.
    expect(
      calls(one)
        .listProjects()
        .map((p) => p.id),
    ).toEqual([FIRST]);
    expect(calls(r.zwoelf).listProjects()).toHaveLength(12);
    expect(calls(r.alle).listProjects()).toEqual(base.listProjects());

    // Zwölf Projekte: alles stammt aus diesen.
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
    const slugs12 = new Set(seed.projectIds.slice(0, 12)); // Slug = ID im Seed
    for (const group of c12.openFeedback().items) expect(slugs12.has(group.projectSlug)).toBe(true);
    for (const rejection of c12.openRejections()) {
      expect(slugs12.has(rejection.asset.ref.split("/")[0] ?? "")).toBe(true);
    }

    // Alle 600: jeder Aufruf liefert dasselbe wie die Basis.
    const all = calls(r.alle);
    for (const [name, run] of Object.entries(base)) {
      expect(all[name as keyof typeof all](), name).toEqual(run());
    }

    // Eine unbekannte ID in der Liste ändert nichts.
    for (const [reachName, reach] of Object.entries(r)) {
      if (!reach) continue;
      const plain = calls(reach);
      const withUnknown = calls([...reach, "unbekannt"]);
      for (const [name, run] of Object.entries(plain)) {
        expect(withUnknown[name as keyof typeof withUnknown](), `${reachName}: ${name}`).toEqual(
          run(),
        );
      }
    }

    // `[]` heißt: nichts, nirgends als „alle“ gelesen.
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
    expect(none.inboxCounts()).toEqual({ me: 0, pile: 0, agents: 0 });
    expect(none.inboxIchHandeln().items).toEqual([]);
    expect(none.inboxAgentenHandeln().items).toEqual([]);
    expect(none.inboxCountsHandeln()).toEqual({ me: 0, pile: 0, agents: 0 });
    // Ohne Reichweite sieht der Mensch nur sich und die Agenten.
    expect(none.listUsers().map((u) => u.handle)).toEqual(["comfy-bot", "rainer"]);
    // Ein Projekt außerhalb der Liste gilt als nicht gefunden.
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
