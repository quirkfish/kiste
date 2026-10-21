// Protokoll unter Last (N-3, #208): 100.000 Versionen und 500.000 Zeilen `audit_events`; jede Seite von `GET /audit`
// unter 300 ms, jeder Plan über einen Index. Wächter für das Verhalten des Optimierers bei `action IN (…) ORDER BY id
// DESC LIMIT n` (ADR 0018): Der Plan zeigt dort `USE TEMP B-TREE FOR ORDER BY`, SQLite bricht aber je Wert vorzeitig
// ab; das belegt nur die Zeit. Ändert ein Update von SQLite das, schlägt dieser Test an.
import { rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { AUDIT_ACTIONS, AUDIT_CATALOG, type AuditAction, actionsWithPrefix } from "@kiste/core";
import { type AuditFilter, createProject, listAudit, listAuditQuery } from "@kiste/core/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "./testing.ts";

const LIMIT_MS = 300;
/** Fälle mit `action IN (…)`: Hier ist die Zeit der Beleg, nicht der Plan. */
const IN_LIMIT_MS = 50;
const ROWS = 500_000;
const ASSETS = 25_000;
const PROJECTS = 12;
const ACTORS = 40;
const DAY = 24 * 60 * 60 * 1000;
const SPAN_DAYS = 400;

/**
 * Deterministischer Zufall (mulberry32), damit ein roter Lauf wiederholbar ist; kein `Math.random`. Kein LCG mit
 * `% n`: Dessen niedrige Bits wiederholen sich bei festen Aufrufmustern je Zeile, seltene Aktionen kämen nie vor.
 */
function random(seed: number) {
  let state = seed >>> 0;
  return (n: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return Math.floor((((x ^ (x >>> 14)) >>> 0) / 2 ** 32) * n);
  };
}

/** Eine UUIDv7 zum Zeitpunkt `ms`, eindeutig über die laufende Nummer `seq`; aufsteigend, solange `ms` steigt. */
function idAt(ms: number, seq: number) {
  const ts = ms.toString(16).padStart(12, "0");
  return `${ts.slice(0, 8)}-${ts.slice(8)}-7000-8000-${seq.toString(16).padStart(12, "0")}`;
}

const t = testApp();
const raw = t.db.$client;
const end = Date.now() - DAY;
const start = end - SPAN_DAYS * DAY;
const seeded = {
  projectIds: [] as string[],
  actorIds: [] as string[],
  ids: [] as string[],
  target: { type: "version", id: "" },
  seedMs: 0,
  fileMb: 0,
};

beforeAll(() => {
  const begin = performance.now();
  const pick = random(208);
  for (let p = 0; p < PROJECTS; p++) {
    seeded.projectIds.push(createProject(t.db, { name: `Last ${p}` }).id);
  }
  const insUser = raw.prepare(
    "INSERT INTO users (id, handle, name, kind, is_admin, created_at) VALUES (?, ?, ?, ?, 0, ?)",
  );
  const insAsset = raw.prepare(
    "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, kind, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'image', 1, 'asset', ?, ?)",
  );
  const insVersion = raw.prepare(
    "INSERT INTO versions (id, asset_id, number, note, status, metadata, provenance, created_by, created_at) VALUES (?, ?, ?, '', 'draft', '{}', '{}', NULL, ?)",
  );
  const insAudit = raw.prepare(
    `INSERT INTO audit_events (id, created_at, action, auth, actor_id, actor_handle, via, project_id, target_type,
       target_id, target_ref, details, request_id, count)
     VALUES (?, ?, ?, ?, ?, ?, 'direct', ?, ?, ?, ?, ?, ?, 1)`,
  );
  // Schiefe Verteilung wie in der Messung der Planung: 45 % Downloads, 25 % neue Versionen, `member.removed` selten
  // (0,05 %), der Rest gleich verteilt auf die übrigen Aktionen.
  const others = AUDIT_ACTIONS.filter(
    (a) => !["file.downloaded", "version.created", "member.removed"].includes(a),
  );
  const actionOf = (roll: number): AuditAction =>
    roll < 4_500
      ? "file.downloaded"
      : roll < 7_000
        ? "version.created"
        : roll < 7_005
          ? "member.removed"
          : (others[roll % others.length] as AuditAction);

  // Großer Seiten-Cache nur für den Seed: Die Indizes auf Akteur und Ziel wachsen in zufälliger Reihenfolge, mit dem
  // Standard (2 MB) schreibt SQLite ihre Seiten immer wieder aus. Die Messung danach läuft wieder mit dem Standard.
  const cacheSize = raw.pragma("cache_size", { simple: true });
  raw.pragma("cache_size = -262144");
  raw.transaction(() => {
    for (let a = 0; a < ACTORS; a++) {
      const id = idAt(start - DAY + a, a);
      insUser.run(id, `last-${a}`, `Last ${a}`, a % 4 === 0 ? "agent" : "human", start);
      seeded.actorIds.push(id);
    }
    // 25.000 Assets zu je 4 Versionen, verteilt auf die Projekte.
    for (let i = 0; i < ASSETS; i++) {
      const id = `a${String(i).padStart(6, "0")}`;
      const project = seeded.projectIds[i % PROJECTS] as string;
      insAsset.run(id, project, id, `Asset ${i}`, start, start);
      for (let n = 1; n <= 4; n++) insVersion.run(`${id}v${n}`, id, n, start);
    }
    // 500.000 Zeilen mit aufsteigenden IDs über 400 Tage; ein Projekt mit 40 %, ein Akteur mit 30 %, 5 % ohne Projekt.
    const step = (end - start) / ROWS;
    for (let i = 0; i < ROWS; i++) {
      const at = Math.floor(start + i * step);
      const id = idAt(at, i);
      const action = actionOf(pick(10_000));
      const p = pick(100);
      const projectId =
        p < 5 ? null : p < 45 ? seeded.projectIds[0] : seeded.projectIds[1 + pick(PROJECTS - 1)];
      const actorId = pick(100) < 30 ? seeded.actorIds[0] : seeded.actorIds[1 + pick(ACTORS - 1)];
      const type = AUDIT_CATALOG[action].target;
      const asset = `a${String(pick(ASSETS)).padStart(6, "0")}`;
      const targetId =
        type === "version"
          ? `${asset}v${1 + pick(4)}`
          : type === "asset"
            ? asset
            : type === "project"
              ? projectId
              : type === "user"
                ? seeded.actorIds[pick(ACTORS)]
                : type
                  ? `x${pick(50_000)}`
                  : null;
      const details = action === "file.downloaded" ? '{"number":1,"path":"a.png"}' : '{"number":1}';
      insAudit.run(
        id,
        at,
        action,
        actorId === seeded.actorIds[0] ? "session" : "token",
        actorId,
        "last",
        projectId,
        type,
        targetId,
        targetId ? `ref/${targetId}` : null,
        details,
        `req-${i}`,
      );
      seeded.ids.push(id);
    }
  })();
  raw.pragma(`cache_size = ${cacheSize}`);
  // Ein Ziel mit mehreren Zeilen: das Ziel einer Zeile aus der Mitte.
  const row = raw
    .prepare(
      "SELECT target_type AS type, target_id AS id FROM audit_events WHERE action = 'version.created' AND id >= ? LIMIT 1",
    )
    .get(seeded.ids[ROWS / 2]) as { type: string; id: string };
  seeded.target = row;
  seeded.seedMs = performance.now() - begin;
  raw.pragma("wal_checkpoint(TRUNCATE)");
  seeded.fileMb = statSync(join(t.dataDir, "kiste.db")).size / 1024 ** 2;
}, 180_000);

afterAll(() => {
  raw.close();
  rmSync(dirname(t.dataDir), { recursive: true, force: true });
});

/** Plan einer Seite: Zeilen, die `audit_events` lesen. */
function planOf(filter: AuditFilter) {
  const page = listAuditQuery(t.db, filter);
  if (!page) throw new Error("keine Abfrage");
  const { sql, params } = page.query.toSQL();
  return (raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map(
    (p) => p.detail,
  );
}

const timed = async <T>(run: () => T | Promise<T>) => {
  await run(); // Aufwärmen (Statements, Seiten-Cache)
  const begin = performance.now();
  const result = await run();
  return { ms: performance.now() - begin, result };
};

describe("Protokoll N-3", () => {
  test("jede Seite unter 300 ms, jeder Plan über einen Index", { timeout: 120_000 }, async () => {
    expect(raw.prepare("SELECT count(*) AS n FROM versions").get()).toEqual({ n: 100_000 });
    expect(raw.prepare("SELECT count(*) AS n FROM audit_events").get()).toEqual({ n: ROWS });

    const [bigProject] = seeded.projectIds as [string];
    const [bigActor] = seeded.actorIds as [string];
    const middle = start + (SPAN_DAYS / 2) * DAY;
    const first = listAudit(t.db, {});
    const filters: Record<string, AuditFilter> = {
      ersteSeite: {},
      seite2: { cursor: first.nextCursor },
      tiefeSeite: { cursor: seeded.ids[ROWS / 2] },
      limit200: { limit: 200 },
      projekt: { projectId: bigProject },
      akteur: { actorId: bigActor },
      haeufigeAktion: { actions: "file.downloaded" },
      selteneAktion: { actions: "member.removed" },
      praefixAsset: { actions: actionsWithPrefix("asset.") },
      praefixMember: { actions: actionsWithPrefix("member.") },
      ziel: { target: seeded.target },
      einTag: { from: new Date(middle), to: new Date(middle + DAY) },
      dreissigTage: { from: new Date(middle), to: new Date(middle + 30 * DAY) },
      kombination: {
        projectId: bigProject,
        actorId: bigActor,
        actions: actionsWithPrefix("asset."),
        from: new Date(middle),
        to: new Date(middle + 30 * DAY),
      },
    };

    const results: Record<string, { ms: number; items: number; inList: boolean }> = {};
    for (const [name, filter] of Object.entries(filters)) {
      const inList = Array.isArray(filter.actions) && filter.actions.length > 1;
      const plan = planOf(filter);
      const label = `${name}\n${plan.join("\n")}`;
      const reads = plan.filter((d) => /\baudit_events\b/.test(d));
      expect(reads.length, label).toBeGreaterThan(0);
      for (const d of reads) expect(d, label).toMatch(/USING (COVERING )?INDEX /);
      if (!inList)
        expect(
          plan.some((d) => d.includes("TEMP B-TREE")),
          label,
        ).toBe(false);
      const { ms, result } = await timed(() => listAudit(t.db, filter));
      results[name] = { ms, items: result.items.length, inList };
    }
    // Die ganze Route für die erste Seite, mit den Nachschlagen für Projekte und Benutzer.
    const route = await timed(async () => {
      const res = await t.app.request("/api/v1/audit", {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { items: { project: { slug: string } | null }[] };
    });
    results.route = { ms: route.ms, items: route.result.items.length, inList: false };
    expect(route.result.items.some((i) => i.project?.slug)).toBe(true);

    // Die Fälle treffen, was sie sollen: volle Seiten, wo es viele Treffer gibt, und überhaupt Treffer bei den seltenen.
    for (const name of [
      "ersteSeite",
      "seite2",
      "tiefeSeite",
      "projekt",
      "akteur",
      "praefixAsset",
    ]) {
      expect(results[name]?.items, name).toBe(50);
    }
    expect(results.limit200?.items).toBe(200);
    for (const name of ["selteneAktion", "praefixMember", "ziel", "einTag", "kombination"]) {
      expect(results[name]?.items, name).toBeGreaterThan(0);
    }

    for (const [name, { ms, inList }] of Object.entries(results)) {
      expect(ms, `${name}: ${ms.toFixed(1)} ms`).toBeLessThan(inList ? IN_LIMIT_MS : LIMIT_MS);
    }
    console.info(
      `Protokoll N-3: ${Object.entries(results)
        .map(([name, { ms }]) => `${name} ${ms.toFixed(1)} ms`)
        .join(
          ", ",
        )}; Seed ${(seeded.seedMs / 1000).toFixed(1)} s, Datei ${seeded.fileMb.toFixed(0)} MB`,
    );
  });
});
