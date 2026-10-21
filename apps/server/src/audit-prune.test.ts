// Aufbewahrung und Aufräumen des Audit-Logs (F-75, ADR 0018, #209).
import { Writable } from "node:stream";
import type { AuditContext } from "@kiste/core";
import { type Db, recordAccess, recordAudit, schema } from "@kiste/core/db";
import { pino } from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import { systemContext } from "./audit.ts";
import { AUDIT_PRUNE_INTERVAL_MS, createAuditPruner } from "./audit-prune.ts";
import { loadConfig } from "./config.ts";
import { testApp } from "./testing.ts";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const ADMIN: AuditContext = {
  auth: "admin",
  actorId: null,
  tokenId: null,
  via: "direct",
  requestId: null,
};
const silent = pino({ level: "silent" });

/** Logger, der die Ausgabe sammelt; `warns()` sind die Zeilen auf Stufe `warn`. */
function capture() {
  let raw = "";
  const sink = new Writable({
    write(chunk, _encoding, done) {
      raw += chunk;
      done();
    },
  });
  const warns = () =>
    raw
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { level: number; msg: string })
      .filter((l) => l.level === 40);
  return { logger: pino({ level: "info" }, sink), warns };
}

/** `count` Zeilen mit `expires_at` (oder ohne, `null`) direkt per SQL: schneller als `recordAudit` für viele Zeilen. */
function seed(db: Db, count: number, expiresAt: number | null, prefix = "seed") {
  db.$client
    .prepare(
      `INSERT INTO audit_events (id, created_at, action, auth, via, details, count, expires_at)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       SELECT printf('%s-%08d', ?, i), ?, 'asset.archived', 'admin', 'direct', '{}', 1, ? FROM n`,
    )
    .run(count, prefix, Date.now(), expiresAt);
}

const total = (db: Db) =>
  (db.$client.prepare("SELECT count(*) AS n FROM audit_events").get() as { n: number }).n;
const pruned = (db: Db) =>
  db
    .select()
    .from(schema.auditEvents)
    .all()
    .filter((r) => r.action === "audit.pruned");
const days = (row: { createdAt: Date; expiresAt: Date | null }) =>
  row.expiresAt ? (row.expiresAt.getTime() - row.createdAt.getTime()) / DAY : null;

afterEach(() => {
  vi.useRealTimers();
});

describe("Aufbewahrung aus der Konfiguration", () => {
  /** Eine Zeile je Klasse: Sicherheit, Inhalt, Zugriff, Sperre; liefert die Tage bis zum Ablauf je Aktion. */
  function writeAll(db: Db) {
    recordAudit(db, ADMIN, () => ({
      action: "token.revoked",
      projectId: null,
      target: { type: "token", id: "t1", ref: "kiste_ab12" },
      details: { name: "cli", ownerHandle: "anna" },
    }));
    recordAudit(db, ADMIN, () => ({
      action: "asset.archived",
      projectId: "p1",
      target: { type: "asset", id: "a1", ref: "p/a" },
      details: {},
    }));
    recordAccess(db, ADMIN, {
      action: "file.downloaded",
      projectId: "p1",
      target: { type: "version", id: "v1", ref: "p/a@1" },
      details: { number: 1, path: "a.png" },
    });
    recordAccess(db, systemContext(), {
      action: "login.locked",
      projectId: null,
      target: { type: "user", id: "u1", ref: "anna" },
      details: { lockedUntil: new Date().toISOString() },
    });
    return Object.fromEntries(
      db
        .select()
        .from(schema.auditEvents)
        .all()
        .map((r) => [r.action, days(r)]),
    );
  }

  test.each([
    [{}, { events: null, access: 90 }],
    [{ KISTE_AUDIT_RETENTION_DAYS: "30" }, { events: 30, access: 90 }],
    [{ KISTE_AUDIT_ACCESS_RETENTION_DAYS: "7" }, { events: null, access: 7 }],
    [
      { KISTE_AUDIT_RETENTION_DAYS: "30", KISTE_AUDIT_ACCESS_RETENTION_DAYS: "0" },
      { events: 30, access: null },
    ],
  ])("%j", (env, expected) => {
    const t = testApp({ auditRetention: loadConfig(env).auditRetention });
    expect(writeAll(t.db)).toEqual({
      "token.revoked": expected.events,
      "asset.archived": expected.events,
      "file.downloaded": expected.access,
      "login.locked": expected.access,
    });
  });

  test("eine geänderte Einstellung lässt schon geschriebene Zeilen unverändert", () => {
    const first = testApp({ auditRetention: { eventsDays: 30, accessDays: 7 } });
    expect(writeAll(first.db)).toMatchObject({ "token.revoked": 30, "file.downloaded": 7 });
    const rows = first.db.select().from(schema.auditEvents).all();
    // Ein Neustart mit anderer Einstellung: Die Prozess-Einstellung wechselt.
    const second = testApp({ auditRetention: { eventsDays: 0, accessDays: 0 } });
    expect(first.db.select().from(schema.auditEvents).all()).toEqual(rows);
    expect(writeAll(second.db)).toEqual({
      "token.revoked": null,
      "asset.archived": null,
      "file.downloaded": null,
      "login.locked": null,
    });
  });
});

describe("Lauf", () => {
  test("löscht nur Zeilen mit expires_at <= jetzt, nie Zeilen ohne", async () => {
    const t = testApp();
    const now = Date.now();
    seed(t.db, 10, now, "due");
    seed(t.db, 10, now + 1, "later");
    seed(t.db, 10, null, "never");
    const pruner = createAuditPruner({ db: t.db, logger: silent, now: () => new Date(now) });
    expect(await pruner.run()).toEqual({ deleted: 10, chunks: 1 });
    const left = t.db.$client.prepare("SELECT id FROM audit_events").all() as { id: string }[];
    expect(left.filter((r) => r.id.startsWith("due"))).toEqual([]);
    expect(left.filter((r) => r.id.startsWith("later"))).toHaveLength(10);
    expect(left.filter((r) => r.id.startsWith("never"))).toHaveLength(10);
  });

  test("3.500 abgelaufene Zeilen: vier Blöcke, dazwischen kommen andere Anfragen dran", async () => {
    const t = testApp();
    seed(t.db, 3_500, Date.now() - DAY);
    const pruner = createAuditPruner({ db: t.db, logger: silent });
    const done = pruner.run();
    // Der Lauf gibt vor jedem Block den Event-Loop frei; nach dem ersten Block kommt die gleichzeitige Anfrage dran.
    await new Promise((resolve) => setImmediate(resolve));
    const res = await t.app.request("/api/v1/health");
    expect(res.status).toBe(200);
    // Jede gesäte Zeile trägt einen Ablauf, `audit.pruned` (Standard: unbegrenzt) keinen und zählt nicht mit.
    const between = (
      t.db.$client
        .prepare("SELECT count(*) AS n FROM audit_events WHERE expires_at IS NOT NULL")
        .get() as { n: number }
    ).n;
    expect(between).toBeGreaterThan(0);
    expect(between).toBeLessThan(3_500);
    expect(pruner.running).toBeUndefined(); // `run` direkt, nicht über `maybeRun`
    expect(await done).toEqual({ deleted: 3_500, chunks: 4 });
    expect(total(t.db)).toBe(1); // nur `audit.pruned`
  });

  test("7.000 abgelaufene Zeilen: fünf Blöcke, die übrigen 2.000 bleiben für den nächsten Lauf", async () => {
    const t = testApp();
    seed(t.db, 7_000, Date.now() - DAY);
    const pruner = createAuditPruner({ db: t.db, logger: silent });
    expect(await pruner.run()).toEqual({ deleted: 5_000, chunks: 5 });
    expect(total(t.db)).toBe(2_000 + 1);
    expect(await pruner.run()).toEqual({ deleted: 2_000, chunks: 3 });
    expect(total(t.db)).toBe(2);
  });

  test("genau eine Zeile audit.pruned mit der Zahl, mit der Aufbewahrung ihrer Klasse; ohne Löschung keine", async () => {
    const t = testApp({ auditRetention: { eventsDays: 30, accessDays: 7 } });
    const now = new Date();
    const pruner = createAuditPruner({ db: t.db, logger: silent, now: () => now });
    seed(t.db, 5, null);
    expect(await pruner.run()).toEqual({ deleted: 0, chunks: 1 });
    expect(pruned(t.db)).toEqual([]);

    seed(t.db, 1_200, now.getTime() - 1, "due");
    expect(await pruner.run()).toEqual({ deleted: 1_200, chunks: 2 });
    const rows = pruned(t.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      auth: "system",
      actorId: null,
      projectId: null,
      targetType: null,
      details: { deleted: 1_200, olderThan: now.toISOString() },
    });
    expect(days(rows[0] as (typeof rows)[number])).toBe(30);
  });
});

describe("höchstens ein Lauf je Stunde", () => {
  test("innerhalb einer Stunde einer, nach Ablauf der nächste, nie zwei gleichzeitig", async () => {
    const t = testApp();
    let clock = Date.now();
    const pruner = createAuditPruner({ db: t.db, logger: silent, now: () => new Date(clock) });
    const first = pruner.maybeRun();
    expect(first).toBeDefined();
    // Noch nicht fertig: auch nach Ablauf der Stunde kein zweiter.
    clock += 2 * HOUR;
    expect(pruner.maybeRun()).toBeUndefined();
    await first;
    clock -= 2 * HOUR;
    clock += AUDIT_PRUNE_INTERVAL_MS - 1;
    expect(pruner.maybeRun()).toBeUndefined();
    clock += 1;
    const second = pruner.maybeRun();
    expect(second).toBeDefined();
    await second;
    expect(pruner.maybeRun()).toBeUndefined();
  });

  test("über die App: nach einer Antwort, je Stunde einmal; mit auditPrune: false nie", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const on = testApp({ auditPrune: true });
    const off = testApp();
    for (const t of [on, off]) seed(t.db, 3, Date.now() - 1);

    for (const t of [on, off]) expect((await t.app.request("/api/v1/health")).status).toBe(200);
    await vi.waitFor(() => expect(pruned(on.db)).toHaveLength(1));
    expect(total(off.db)).toBe(3);

    // Neue abgelaufene Zeilen bleiben bis zur nächsten Stunde liegen.
    seed(on.db, 3, Date.now() - 1, "next");
    await on.app.request("/api/v1/health");
    await on.app.request("/api/v1/nicht-da");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(total(on.db)).toBe(4);
    vi.setSystemTime(Date.now() + HOUR);
    // Auch eine abgewiesene Anfrage stößt den Lauf an.
    expect((await on.app.request("/api/v1/projects")).status).toBe(401);
    await vi.waitFor(() => expect(pruned(on.db)).toHaveLength(2));
    expect(total(on.db)).toBe(2);
    await off.app.request("/api/v1/health");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(total(off.db)).toBe(3);
  });
});

test("fail-open: bei umbenannter Tabelle antwortet jede Anfrage, eine warn-Zeile, der nächste Lauf nach einer Stunde", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const log = capture();
  const t = testApp({ auditPrune: true, logger: log.logger });
  t.db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_away");

  const health = await t.app.request("/api/v1/health");
  expect(health.status).toBe(200);
  expect(await health.json()).toMatchObject({ status: "ok" });
  await vi.waitFor(() => expect(log.warns()).toHaveLength(1));
  expect(log.warns()[0]?.msg).toBe("Aufräumen des Audit-Logs fehlgeschlagen");

  for (const path of ["/api/v1/health", "/api/v1/projects", "/api/v1/health"]) {
    const res = await t.app.request(path);
    expect(res.status).toBe(path === "/api/v1/health" ? 200 : 401);
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(log.warns()).toHaveLength(1);

  vi.setSystemTime(Date.now() + HOUR);
  expect((await t.app.request("/api/v1/health")).status).toBe(200);
  await vi.waitFor(() => expect(log.warns()).toHaveLength(2));
});

describe("Plan und Kosten bei vielen nicht abgelaufenen Zeilen", () => {
  test("die Löschung nutzt audit_expires (kein SCAN), ein leerer Lauf kostet bei 100.000 Zeilen nur die Suche", async () => {
    const t = testApp();
    seed(t.db, 50_000, Date.now() + DAY, "later");
    seed(t.db, 50_000, null, "never");
    const plan = t.db.$client
      .prepare(
        `EXPLAIN QUERY PLAN DELETE FROM audit_events
         WHERE id IN (SELECT id FROM audit_events WHERE expires_at <= ? LIMIT 1000)`,
      )
      .all(Date.now()) as { detail: string }[];
    const details = plan.map((p) => p.detail).join("\n");
    expect(details).toMatch(/SEARCH audit_events USING (COVERING )?INDEX audit_expires/);
    expect(details).not.toMatch(/SCAN audit_events(?! USING)/);

    const pruner = createAuditPruner({ db: t.db, logger: silent });
    await pruner.run(); // warm
    const started = performance.now();
    expect(await pruner.run()).toEqual({ deleted: 0, chunks: 1 });
    // Großzügig gegen parallele Last; ein Durchlauf über die Tabelle läge bei 100.000 Zeilen um ein Vielfaches höher.
    expect(performance.now() - started).toBeLessThan(50);
    expect(total(t.db)).toBe(100_000);
  });
});
