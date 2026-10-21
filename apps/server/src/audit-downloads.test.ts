// Zugriffe im Audit-Log (F-75, ADR 0018, Klasse Zugriff): Dateiabrufe über `files/` und Download-URLs, verdichtet je
// Akteur, Weg, Datei und Fenster; fail-open. `GET /blobs/{sha256}` bleibt eine benannte Lücke.
import { readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { Writable } from "node:stream";
import { newId } from "@kiste/core";
import { AUDIT_ACCESS_WINDOW_MS, getVersion, recordAccess, schema } from "@kiste/core/db";
import { pino } from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import { TEST_TOKEN, testApp } from "./testing.ts";

const DAY = 24 * 60 * 60 * 1000;
const WINDOW = AUDIT_ACCESS_WINDOW_MS;
/**
 * Feste Zeit am Anfang eines Fensters, in der Zukunft: `newId` läuft nie rückwärts, eine Zeit vor der letzten ID ergäbe
 * IDs (und damit `created_at`) aus der echten Uhr. Eine Minute nach Fensterbeginn, damit kein Test über die Grenze rutscht;
 * `setup` rückt sie je Test weiter, weil ein Test die Zeit über das Fenster hinaus stellt.
 */
let BASE = (Math.floor(Date.now() / WINDOW) + 2) * WINDOW + 60_000;
const at = (ms: number) => vi.setSystemTime(BASE + ms);

const TEXT = "0123456789";
const png = readFileSync(
  new URL("../../../packages/core/test/fixtures/comfyui.png", import.meta.url),
);

const apps: ReturnType<typeof testApp>[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

/** Logger, der alles auffängt. */
function capture() {
  const out = { raw: "" };
  const sink = new Writable({
    write(chunk, _encoding, done) {
      out.raw += chunk;
      done();
    },
  });
  const lines = () =>
    out.raw
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { level: number; msg: string; reqId?: string; action?: string });
  return { logger: pino({ level: "trace" }, sink), lines };
}

/** Pfad und Query einer absoluten URL, für `app.request`. */
const local = (url: string) => {
  const { pathname, search } = new URL(url);
  return pathname + search;
};

async function setup(options: Parameters<typeof testApp>[0] = {}) {
  BASE += 4 * WINDOW;
  vi.useFakeTimers({ toFake: ["Date"] });
  at(0);
  const t = testApp(options);
  apps.push(t);
  const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
  const asset = (await t.api("POST", "/assets", { project: project.id, name: "Anker" })).body;
  const shaText = await t.upload(TEXT, "text/plain");
  const shaOther = await t.upload("anderes", "text/plain");
  const created = await t.api("POST", `/assets/${asset.id}/versions`, {
    files: [
      { path: "zahlen.txt", sha256: shaText, role: "main" },
      { path: "texte/anderes.txt", sha256: shaOther, role: "extra" },
    ],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const version = getVersion(t.db, asset.id, 1);
  const filePath = (path = "zahlen.txt") => `/api/v1/assets/${asset.id}/versions/1/files/${path}`;
  /** Ein Request mit beliebigen Headern (Anmeldung, Range, If-None-Match). */
  const send = async (path: string, headers: Record<string, string> = {}, method = "GET") =>
    t.app.request(path, { method, headers });
  const admin = { Authorization: `Bearer ${TEST_TOKEN}` };
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  /** Stellt eine Download-URL aus (Standard: Admin-Token) und liefert sie. */
  const downloadUrl = async (
    headers: Record<string, string> = admin,
    body: Record<string, unknown> = { path: "zahlen.txt" },
  ) => {
    const res = await t.app.request("/api/v1/download-urls", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Origin: "http://localhost:3000" },
      body: JSON.stringify({ assetId: asset.id, version: 1, ...body }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as { url: string; expiresAt: string };
  };
  /** Die Zugriffszeilen, nach ID (Zeit) sortiert. */
  const rows = () =>
    t.db
      .select()
      .from(schema.auditEvents)
      .all()
      .filter((r) => r.action === "file.downloaded" || r.action === "download_url.issued")
      .sort((a, b) => a.id.localeCompare(b.id));
  /** Zahl der Zeilen und Summe von `count`: Jeder Zugriff erhöht genau eines davon um eins. */
  const tally = () => {
    const all = rows();
    return { rows: all.length, accesses: all.reduce((sum, r) => sum + r.count, 0) };
  };
  return { ...t, project, asset, version, filePath, send, admin, bearer, downloadUrl, rows, tally };
}

describe("GET …/files/{path}", () => {
  test("200 schreibt eine Zeile; weitere Abrufe im Fenster, auch Range mit 206, erhöhen count und last_at", async () => {
    const t = await setup();
    const vera = t.user("vera", { projects: { "space-boys": "viewer" } });

    const res = await t.send(t.filePath(), { Cookie: vera.cookie });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(TEXT);
    const [row] = t.rows();
    expect(t.rows()).toHaveLength(1);
    expect(row).toMatchObject({
      action: "file.downloaded",
      auth: "session",
      actorId: vera.id,
      actorHandle: "vera",
      tokenId: null,
      via: "direct",
      projectId: t.project.id,
      targetType: "version",
      targetId: t.version.id,
      targetRef: "space-boys/anker@1",
      details: { number: 1, path: "zahlen.txt" },
      count: 1,
    });
    expect(row?.createdAt.getTime()).toBe(BASE);
    expect(row?.expiresAt?.getTime()).toBe(BASE + 90 * DAY);
    expect(row?.requestId).toEqual(expect.any(String));

    at(1_000);
    expect((await t.send(t.filePath(), { Cookie: vera.cookie })).status).toBe(200);
    at(2_000);
    const ranged = await t.send(t.filePath(), { Cookie: vera.cookie, Range: "bytes=2-4" });
    expect(ranged.status).toBe(206);
    expect(await ranged.text()).toBe("234");

    expect(t.rows()).toHaveLength(1);
    expect(t.rows()[0]).toMatchObject({ count: 3, id: row?.id });
    expect(t.rows()[0]?.lastAt?.getTime()).toBe(BASE + 2_000);
  });

  test("andere Datei, anderer Akteur, anderes Token desselben Agenten, anderes via, nächstes Fenster: eigene Zeile", async () => {
    const t = await setup();
    const vera = t.user("vera", { projects: { "space-boys": "viewer" } });
    const otto = t.user("otto", { projects: { "space-boys": "viewer" } });
    const bot = t.agent("comfy-bot");
    const first = t.token(bot.id);
    const second = t.token(bot.id);
    const ok = async (path: string, headers: Record<string, string>) =>
      expect((await t.send(path, headers)).status).toBe(200);

    await ok(t.filePath(), { Cookie: vera.cookie });
    await ok(t.filePath("texte/anderes.txt"), { Cookie: vera.cookie });
    await ok(t.filePath(), { Cookie: otto.cookie });
    await ok(t.filePath(), t.bearer(first.token));
    await ok(t.filePath(), t.bearer(second.token));
    // Dasselbe Token über eine Download-URL: via presigned.
    await ok(local((await t.downloadUrl(t.bearer(first.token))).url), {});
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toHaveLength(6);

    at(WINDOW);
    await ok(t.filePath(), { Cookie: vera.cookie });
    const downloads = t.rows().filter((r) => r.action === "file.downloaded");
    expect(downloads).toHaveLength(7);
    expect(downloads.every((r) => r.count === 1)).toBe(true);
    expect(downloads.map((r) => [r.actorId, r.tokenId, r.via, r.details])).toEqual([
      [vera.id, null, "direct", { number: 1, path: "zahlen.txt" }],
      [vera.id, null, "direct", { number: 1, path: "texte/anderes.txt" }],
      [otto.id, null, "direct", { number: 1, path: "zahlen.txt" }],
      [bot.id, first.id, "direct", { number: 1, path: "zahlen.txt" }],
      [bot.id, second.id, "direct", { number: 1, path: "zahlen.txt" }],
      [bot.id, first.id, "presigned", { number: 1, path: "zahlen.txt" }],
      [vera.id, null, "direct", { number: 1, path: "zahlen.txt" }],
    ]);
  });

  test("keine Zeile bei 304, 416, HEAD, 404, 401, 403 und einem Token ohne read", async () => {
    const t = await setup();
    const vera = t.user("vera", { projects: { "space-boys": "viewer" } });
    const nobody = t.user("nobody");
    const writeOnly = t.token(vera.id, { scopes: ["write"] });
    const cookie = { Cookie: vera.cookie };
    const etag = `"${t.version.files[0]?.sha256}"`;

    const cases: [string, Promise<Response>, number][] = [
      ["304", t.send(t.filePath(), { ...cookie, "If-None-Match": etag }), 304],
      ["416", t.send(t.filePath(), { ...cookie, Range: "bytes=100-" }), 416],
      ["HEAD", t.send(t.filePath(), cookie, "HEAD"), 200],
      ["HEAD mit Range", t.send(t.filePath(), { ...cookie, Range: "bytes=0-1" }, "HEAD"), 206],
      ["unbekannte Datei", t.send(t.filePath("fehlt.txt"), cookie), 404],
      [
        "unbekannte Version",
        t.send(`/api/v1/assets/${t.asset.id}/versions/9/files/zahlen.txt`, cookie),
        404,
      ],
      ["kein Mitglied", t.send(t.filePath(), { Cookie: nobody.cookie }), 404],
      ["ohne Anmeldung", t.send(t.filePath()), 401],
      ["Token ohne read", t.send(t.filePath(), t.bearer(writeOnly.token)), 403],
    ];
    for (const [name, res, status] of cases) expect((await res).status, name).toBe(status);
    expect(t.rows()).toEqual([]);
  });

  test("mit dem Admin-Token: auth admin ohne Benutzer", async () => {
    const t = await setup();
    expect((await t.send(t.filePath(), t.admin)).status).toBe(200);
    expect(t.rows()).toEqual([
      expect.objectContaining({
        action: "file.downloaded",
        auth: "admin",
        actorId: null,
        actorHandle: null,
        tokenId: null,
        tokenPrefix: null,
        via: "direct",
      }),
    ]);
  });
});

describe("GET /downloads/{id}", () => {
  test("gültig: Zeile mit dem Aussteller (Token-Präfix) und via presigned, auch für eine Rendition", async () => {
    const t = await setup();
    const bot = t.agent("comfy-bot");
    const client = t.token(bot.id);
    const created = await t.downloadUrl(t.bearer(client.token));
    // Wer die URL abruft, ist egal: Sie zählt für ihren Aussteller.
    const res = await t.send(local(created.url));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(TEXT);
    expect((await t.send(local(created.url), { Range: "bytes=0-1" })).status).toBe(206);

    const download = t.rows().find((r) => r.action === "file.downloaded");
    expect(download).toMatchObject({
      auth: "token",
      actorId: bot.id,
      actorHandle: "comfy-bot",
      tokenId: client.id,
      via: "presigned",
      targetId: t.version.id,
      targetRef: "space-boys/anker@1",
      details: { number: 1, path: "zahlen.txt" },
      count: 2,
    });
    expect(download?.tokenPrefix).toMatch(/^.{4,}$/);
    expect(client.token).toContain(download?.tokenPrefix);

    // Eine Rendition: Version 2 mit einem Bild, dessen Thumbnail der Job erzeugt.
    const shaPng = await t.upload(png, "image/png");
    await t.api("POST", `/assets/${t.asset.id}/versions`, {
      files: [{ path: "bild.png", sha256: shaPng, role: "main" }],
    });
    await t.drain();
    const thumb = await t.downloadUrl(t.bearer(client.token), {
      version: 2,
      rendition: "thumb-256",
    });
    expect((await t.send(local(thumb.url))).status).toBe(200);
    expect(
      t
        .rows()
        .filter((r) => r.action === "file.downloaded")
        .at(-1),
    ).toMatchObject({
      targetRef: "space-boys/anker@2",
      details: { number: 2, rendition: "thumb-256" },
      via: "presigned",
    });
  });

  test("keine Zeile bei falscher Signatur", async () => {
    const t = await setup();
    const { url } = await t.downloadUrl();
    const forged = new URL(url);
    forged.searchParams.set("sig", `${forged.searchParams.get("sig")?.slice(0, -1)}x`);
    expect((await t.send(local(forged.href))).status).toBe(403);
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toEqual([]);
  });

  test("keine Zeile bei abgelaufener URL", async () => {
    const t = await setup();
    const { url, expiresAt } = await t.downloadUrl();
    vi.setSystemTime(Date.parse(expiresAt));
    expect((await t.send(local(url))).status).toBe(403);
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toEqual([]);
  });

  test("keine Zeile bei widerrufenem Token des Ausstellers", async () => {
    const t = await setup();
    const bot = t.agent("comfy-bot");
    const client = t.token(bot.id);
    const { url } = await t.downloadUrl(t.bearer(client.token));
    await t.api("POST", `/agents/${bot.id}/tokens/${client.id}/revoke`);
    expect((await t.send(local(url))).status).toBe(403);
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toEqual([]);
  });

  test("keine Zeile bei deaktiviertem Aussteller (Agent mit Token, Mensch mit Session)", async () => {
    const t = await setup();
    const bot = t.agent("comfy-bot");
    const fromBot = await t.downloadUrl(t.bearer(t.token(bot.id).token));
    const vera = t.user("vera", { projects: { "space-boys": "viewer" } });
    const fromVera = await t.downloadUrl({ Cookie: vera.cookie });
    await t.api("POST", `/agents/${bot.id}/disable`);
    t.db.$client.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").run(Date.now(), vera.id);
    expect((await t.send(local(fromBot.url))).status).toBe(403);
    expect((await t.send(local(fromVera.url))).status).toBe(403);
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toEqual([]);
  });

  test("keine Zeile bei 304 und HEAD", async () => {
    const t = await setup();
    const { url } = await t.downloadUrl();
    const etag = `"${t.version.files[0]?.sha256}"`;
    expect((await t.send(local(url), { "If-None-Match": etag })).status).toBe(304);
    expect((await t.send(local(url), {}, "HEAD")).status).toBe(200);
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toEqual([]);
  });
});

describe("POST /download-urls", () => {
  test("schreibt download_url.issued; viele Ausstellungen im Fenster bleiben eine Zeile", async () => {
    const t = await setup();
    const bot = t.agent("comfy-bot");
    const client = t.token(bot.id);
    await t.downloadUrl(t.bearer(client.token));
    expect(t.rows()).toEqual([
      expect.objectContaining({
        action: "download_url.issued",
        auth: "token",
        actorId: bot.id,
        tokenId: client.id,
        via: "direct",
        projectId: t.project.id,
        targetType: "version",
        targetId: t.version.id,
        targetRef: "space-boys/anker@1",
        details: { number: 1, path: "zahlen.txt" },
        count: 1,
      }),
    ]);
    expect(t.rows()[0]?.expiresAt?.getTime()).toBe(BASE + 90 * DAY);

    // Stellvertretend für 10.000: Die Zahl der Zeilen bleibt konstant, `count` zählt jede Ausstellung.
    const ISSUED = 300;
    for (let i = 1; i < ISSUED; i++) await t.downloadUrl(t.bearer(client.token));
    expect(t.rows()).toHaveLength(1);
    expect(t.rows()[0]?.count).toBe(ISSUED);
  });

  test("ein unbekanntes Asset, eine unbekannte Datei oder Rendition schreibt nichts", async () => {
    const t = await setup();
    for (const body of [
      { assetId: newId(), version: 1, path: "zahlen.txt" },
      { assetId: t.asset.id, version: 9, path: "zahlen.txt" },
      { assetId: t.asset.id, version: 1, path: "fehlt.txt" },
      { assetId: t.asset.id, version: 1, rendition: "thumb-256" },
    ]) {
      const res = await t.api("POST", "/download-urls", body);
      expect(res.status, JSON.stringify(body)).toBe(404);
    }
    expect(t.rows()).toEqual([]);
  });
});

test("GET /blobs/{sha256} schreibt keine Zeile (benannte Lücke)", async () => {
  const t = await setup();
  const res = await t.send(`/api/v1/blobs/${t.version.files[0]?.sha256}`, t.admin);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(TEXT);
  expect(t.rows()).toEqual([]);
});

test("fail-open: ohne Tabelle liefern Dateiabruf, Download-URL und Einlösen weiter aus, mit warn und reqId", async () => {
  const log = capture();
  const t = await setup({ logger: log.logger });
  const { url } = await t.downloadUrl();
  t.db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_weg");

  const file = await t.send(t.filePath(), { ...t.admin, "X-Request-Id": "abruf-1" });
  expect(file.status).toBe(200);
  expect(await file.text()).toBe(TEXT);
  const presigned = await t.send(local(url), { "X-Request-Id": "abruf-2" });
  expect(presigned.status).toBe(200);
  expect(await presigned.text()).toBe(TEXT);
  const issued = await t.app.request("/api/v1/download-urls", {
    method: "POST",
    headers: { ...t.admin, "Content-Type": "application/json", "X-Request-Id": "abruf-3" },
    body: JSON.stringify({ assetId: t.asset.id, version: 1, path: "zahlen.txt" }),
  });
  expect(issued.status).toBe(200);
  expect(((await issued.json()) as { url: string }).url).toMatch(/\/downloads\//);

  const warnings = log.lines().filter((l) => l.level === 40 && l.msg.includes("Audit-Log"));
  expect(warnings.map((l) => [l.reqId, l.action])).toEqual([
    ["abruf-1", "file.downloaded"],
    ["abruf-2", "file.downloaded"],
    ["abruf-3", "download_url.issued"],
  ]);
});

test("ein Abruf ist genau ein Schreibvorgang: eine Zeile mehr oder count plus 1", async () => {
  const t = await setup();
  const vera = t.user("vera", { projects: { "space-boys": "viewer" } });
  const { url } = await t.downloadUrl({ Cookie: vera.cookie });
  const steps: [string, () => Promise<Response>, "row" | "count"][] = [
    ["erster Abruf", () => t.send(t.filePath(), { Cookie: vera.cookie }), "row"],
    ["zweiter Abruf", () => t.send(t.filePath(), { Cookie: vera.cookie }), "count"],
    ["Range", () => t.send(t.filePath(), { Cookie: vera.cookie, Range: "bytes=0-0" }), "count"],
    ["andere Datei", () => t.send(t.filePath("texte/anderes.txt"), { Cookie: vera.cookie }), "row"],
    ["Download-URL", () => t.send(local(url)), "row"],
    ["Download-URL erneut", () => t.send(local(url)), "count"],
    [
      "Ausstellen erneut",
      async () => {
        await t.downloadUrl({ Cookie: vera.cookie });
        return new Response(null, { status: 200 });
      },
      "count",
    ],
  ];
  for (const [name, step, effect] of steps) {
    const before = t.tally();
    expect((await step()).status, name).toBeLessThan(300);
    const after = t.tally();
    expect(after.accesses - before.accesses, name).toBe(1);
    expect(after.rows - before.rows, name).toBe(effect === "row" ? 1 : 0);
  }
});

// Messung der Planung (nur Ausgabe, kein Grenzwert: Auf dem NAS-Runner hängt jeder Schreibvorgang an `fsync`).
// Lauf: `KISTE_AUDIT_BENCH=1 npx vitest run apps/server/src/audit-downloads.test.ts -t Messung --silent=false`.
test.skipIf(!process.env.KISTE_AUDIT_BENCH)(
  "Messung: 2.000 neue und 2.000 verdichtete Zeilen auf 100.000 Zeilen",
  { timeout: 120_000 },
  async () => {
    vi.useRealTimers();
    const t = testApp();
    apps.push(t);
    const project = (await t.api("POST", "/projects", { name: "Messung" })).body;
    const audit = (tokenId: string) =>
      ({ auth: "token", actorId: null, tokenId, via: "direct", requestId: null }) as const;
    const event = (i: number) =>
      ({
        action: "file.downloaded",
        projectId: project.id,
        target: { type: "version", id: `v${i}`, ref: `messung/a@${i}` },
        details: { number: 1, path: `datei-${i}.png` },
      }) as const;
    t.db.$client.transaction(() => {
      for (let i = 0; i < 100_000; i++) recordAccess(t.db, audit(`seed-${i % 50}`), event(i));
    })();
    const time = (label: string, run: (i: number) => void) => {
      const start = performance.now();
      for (let i = 0; i < 2_000; i++) run(i);
      const ms = performance.now() - start;
      console.log(`${label}: 2.000 in ${ms.toFixed(0)} ms, ${(ms / 2_000).toFixed(3)} ms je Zeile`);
    };
    time("neue Zeilen", (i) => recordAccess(t.db, audit("neu"), event(200_000 + i)));
    time("Verdichtungen", () => recordAccess(t.db, audit("neu"), event(200_000)));
  },
);
