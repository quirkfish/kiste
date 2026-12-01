// Accesses in the audit log (F-75, ADR 0018, class access): file fetches via `files/` and download URLs, condensed
// per actor, way, file and window; fail-open. `GET /blobs/{sha256}` stays a named gap.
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
 * Fixed time at the start of a window, in the future: `newId` never runs backwards, a time before the last ID would
 * give IDs (and thus `created_at`) from the real clock. One minute after the start of the window so no test slips over
 * the boundary; `setup` moves it on per test, because one test sets the time beyond the window.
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

/** Logger that captures everything. */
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

/** Path and query of an absolute URL, for `app.request`. */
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
  const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
  const asset = (await t.api("POST", "/assets", { project: project.id, name: "Anchor" })).body;
  const shaText = await t.upload(TEXT, "text/plain");
  const shaOther = await t.upload("other", "text/plain");
  const created = await t.api("POST", `/assets/${asset.id}/versions`, {
    files: [
      { path: "numbers.txt", sha256: shaText, role: "main" },
      { path: "texts/other.txt", sha256: shaOther, role: "extra" },
    ],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const version = getVersion(t.db, asset.id, 1);
  const filePath = (path = "numbers.txt") => `/api/v1/assets/${asset.id}/versions/1/files/${path}`;
  /** A request with arbitrary headers (authentication, range, If-None-Match). */
  const send = async (path: string, headers: Record<string, string> = {}, method = "GET") =>
    t.app.request(path, { method, headers });
  const admin = { Authorization: `Bearer ${TEST_TOKEN}` };
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  /** Issues a download URL (default: admin token) and returns it. */
  const downloadUrl = async (
    headers: Record<string, string> = admin,
    body: Record<string, unknown> = { path: "numbers.txt" },
  ) => {
    const res = await t.app.request("/api/v1/download-urls", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Origin: "http://localhost:3000" },
      body: JSON.stringify({ assetId: asset.id, version: 1, ...body }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as { url: string; expiresAt: string };
  };
  /** The access rows, sorted by ID (time). */
  const rows = () =>
    t.db
      .select()
      .from(schema.auditEvents)
      .all()
      .filter((r) => r.action === "file.downloaded" || r.action === "download_url.issued")
      .sort((a, b) => a.id.localeCompare(b.id));
  /** Number of rows and sum of `count`: every access increases exactly one of them by one. */
  const tally = () => {
    const all = rows();
    return { rows: all.length, accesses: all.reduce((sum, r) => sum + r.count, 0) };
  };
  return { ...t, project, asset, version, filePath, send, admin, bearer, downloadUrl, rows, tally };
}

describe("GET …/files/{path}", () => {
  test("200 writes a row; further fetches in the window, range with 206 too, increase count and last_at", async () => {
    const t = await setup();
    const vera = t.user("vera", { projects: { moonbase: "viewer" } });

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
      targetRef: "moonbase/anchor@1",
      details: { number: 1, path: "numbers.txt" },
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

  test("another file, another actor, another token of the same agent, another via, next window: a row of its own", async () => {
    const t = await setup();
    const vera = t.user("vera", { projects: { moonbase: "viewer" } });
    const otto = t.user("otto", { projects: { moonbase: "viewer" } });
    const bot = t.agent("comfy-bot");
    const first = t.token(bot.id);
    const second = t.token(bot.id);
    const ok = async (path: string, headers: Record<string, string>) =>
      expect((await t.send(path, headers)).status).toBe(200);

    await ok(t.filePath(), { Cookie: vera.cookie });
    await ok(t.filePath("texts/other.txt"), { Cookie: vera.cookie });
    await ok(t.filePath(), { Cookie: otto.cookie });
    await ok(t.filePath(), t.bearer(first.token));
    await ok(t.filePath(), t.bearer(second.token));
    // The same token via a download URL: via presigned.
    await ok(local((await t.downloadUrl(t.bearer(first.token))).url), {});
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toHaveLength(6);

    at(WINDOW);
    await ok(t.filePath(), { Cookie: vera.cookie });
    const downloads = t.rows().filter((r) => r.action === "file.downloaded");
    expect(downloads).toHaveLength(7);
    expect(downloads.every((r) => r.count === 1)).toBe(true);
    expect(downloads.map((r) => [r.actorId, r.tokenId, r.via, r.details])).toEqual([
      [vera.id, null, "direct", { number: 1, path: "numbers.txt" }],
      [vera.id, null, "direct", { number: 1, path: "texts/other.txt" }],
      [otto.id, null, "direct", { number: 1, path: "numbers.txt" }],
      [bot.id, first.id, "direct", { number: 1, path: "numbers.txt" }],
      [bot.id, second.id, "direct", { number: 1, path: "numbers.txt" }],
      [bot.id, first.id, "presigned", { number: 1, path: "numbers.txt" }],
      [vera.id, null, "direct", { number: 1, path: "numbers.txt" }],
    ]);
  });

  test("no row for 304, 416, HEAD, 404, 401, 403 and a token without read", async () => {
    const t = await setup();
    const vera = t.user("vera", { projects: { moonbase: "viewer" } });
    const nobody = t.user("nobody");
    const writeOnly = t.token(vera.id, { scopes: ["write"] });
    const cookie = { Cookie: vera.cookie };
    const etag = `"${t.version.files[0]?.sha256}"`;

    const cases: [string, Promise<Response>, number][] = [
      ["304", t.send(t.filePath(), { ...cookie, "If-None-Match": etag }), 304],
      ["416", t.send(t.filePath(), { ...cookie, Range: "bytes=100-" }), 416],
      ["HEAD", t.send(t.filePath(), cookie, "HEAD"), 200],
      ["HEAD with range", t.send(t.filePath(), { ...cookie, Range: "bytes=0-1" }, "HEAD"), 206],
      ["unknown file", t.send(t.filePath("missing.txt"), cookie), 404],
      [
        "unbekannte Version",
        t.send(`/api/v1/assets/${t.asset.id}/versions/9/files/numbers.txt`, cookie),
        404,
      ],
      ["not a member", t.send(t.filePath(), { Cookie: nobody.cookie }), 404],
      ["without sign-in", t.send(t.filePath()), 401],
      ["token without read", t.send(t.filePath(), t.bearer(writeOnly.token)), 403],
    ];
    for (const [name, res, status] of cases) expect((await res).status, name).toBe(status);
    expect(t.rows()).toEqual([]);
  });

  test("with the admin token: auth admin without a user", async () => {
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
  test("valid: row with the issuer (token prefix) and via presigned, for a rendition too", async () => {
    const t = await setup();
    const bot = t.agent("comfy-bot");
    const client = t.token(bot.id);
    const created = await t.downloadUrl(t.bearer(client.token));
    // Who fetches the URL does not matter: it counts for its issuer.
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
      targetRef: "moonbase/anchor@1",
      details: { number: 1, path: "numbers.txt" },
      count: 2,
    });
    expect(download?.tokenPrefix).toMatch(/^.{4,}$/);
    expect(client.token).toContain(download?.tokenPrefix);

    // A rendition: version 2 with an image whose thumbnail the job creates.
    const shaPng = await t.upload(png, "image/png");
    await t.api("POST", `/assets/${t.asset.id}/versions`, {
      files: [{ path: "image.png", sha256: shaPng, role: "main" }],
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
      targetRef: "moonbase/anchor@2",
      details: { number: 2, rendition: "thumb-256" },
      via: "presigned",
    });
  });

  test("no row for a wrong signature", async () => {
    const t = await setup();
    const { url } = await t.downloadUrl();
    const forged = new URL(url);
    forged.searchParams.set("sig", `${forged.searchParams.get("sig")?.slice(0, -1)}x`);
    expect((await t.send(local(forged.href))).status).toBe(403);
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toEqual([]);
  });

  test("no row for an expired URL", async () => {
    const t = await setup();
    const { url, expiresAt } = await t.downloadUrl();
    vi.setSystemTime(Date.parse(expiresAt));
    expect((await t.send(local(url))).status).toBe(403);
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toEqual([]);
  });

  test("no row for a revoked token of the issuer", async () => {
    const t = await setup();
    const bot = t.agent("comfy-bot");
    const client = t.token(bot.id);
    const { url } = await t.downloadUrl(t.bearer(client.token));
    await t.api("POST", `/agents/${bot.id}/tokens/${client.id}/revoke`);
    expect((await t.send(local(url))).status).toBe(403);
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toEqual([]);
  });

  test("no row for a disabled issuer (agent with token, human with session)", async () => {
    const t = await setup();
    const bot = t.agent("comfy-bot");
    const fromBot = await t.downloadUrl(t.bearer(t.token(bot.id).token));
    const vera = t.user("vera", { projects: { moonbase: "viewer" } });
    const fromVera = await t.downloadUrl({ Cookie: vera.cookie });
    await t.api("POST", `/agents/${bot.id}/disable`);
    t.db.$client.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").run(Date.now(), vera.id);
    expect((await t.send(local(fromBot.url))).status).toBe(403);
    expect((await t.send(local(fromVera.url))).status).toBe(403);
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toEqual([]);
  });

  test("no row for 304 and HEAD", async () => {
    const t = await setup();
    const { url } = await t.downloadUrl();
    const etag = `"${t.version.files[0]?.sha256}"`;
    expect((await t.send(local(url), { "If-None-Match": etag })).status).toBe(304);
    expect((await t.send(local(url), {}, "HEAD")).status).toBe(200);
    expect(t.rows().filter((r) => r.action === "file.downloaded")).toEqual([]);
  });
});

describe("POST /download-urls", () => {
  test("writes download_url.issued; many issuances in the window stay one row", async () => {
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
        targetRef: "moonbase/anchor@1",
        details: { number: 1, path: "numbers.txt" },
        count: 1,
      }),
    ]);
    expect(t.rows()[0]?.expiresAt?.getTime()).toBe(BASE + 90 * DAY);

    // Representative of 10,000: the number of rows stays constant, `count` counts every issuance.
    const ISSUED = 300;
    for (let i = 1; i < ISSUED; i++) await t.downloadUrl(t.bearer(client.token));
    expect(t.rows()).toHaveLength(1);
    expect(t.rows()[0]?.count).toBe(ISSUED);
  });

  test("an unknown asset, an unknown file or rendition writes nothing", async () => {
    const t = await setup();
    for (const body of [
      { assetId: newId(), version: 1, path: "numbers.txt" },
      { assetId: t.asset.id, version: 9, path: "numbers.txt" },
      { assetId: t.asset.id, version: 1, path: "missing.txt" },
      { assetId: t.asset.id, version: 1, rendition: "thumb-256" },
    ]) {
      const res = await t.api("POST", "/download-urls", body);
      expect(res.status, JSON.stringify(body)).toBe(404);
    }
    expect(t.rows()).toEqual([]);
  });
});

test("GET /blobs/{sha256} writes no row (named gap)", async () => {
  const t = await setup();
  const res = await t.send(`/api/v1/blobs/${t.version.files[0]?.sha256}`, t.admin);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(TEXT);
  expect(t.rows()).toEqual([]);
});

test("fail-open: without the table, file fetch, download URL and redemption keep serving, with warn and reqId", async () => {
  const log = capture();
  const t = await setup({ logger: log.logger });
  const { url } = await t.downloadUrl();
  t.db.$client.exec("ALTER TABLE audit_events RENAME TO audit_events_gone");

  const file = await t.send(t.filePath(), { ...t.admin, "X-Request-Id": "fetch-1" });
  expect(file.status).toBe(200);
  expect(await file.text()).toBe(TEXT);
  const presigned = await t.send(local(url), { "X-Request-Id": "fetch-2" });
  expect(presigned.status).toBe(200);
  expect(await presigned.text()).toBe(TEXT);
  const issued = await t.app.request("/api/v1/download-urls", {
    method: "POST",
    headers: { ...t.admin, "Content-Type": "application/json", "X-Request-Id": "fetch-3" },
    body: JSON.stringify({ assetId: t.asset.id, version: 1, path: "numbers.txt" }),
  });
  expect(issued.status).toBe(200);
  expect(((await issued.json()) as { url: string }).url).toMatch(/\/downloads\//);

  const warnings = log.lines().filter((l) => l.level === 40 && l.msg.includes("audit log"));
  expect(warnings.map((l) => [l.reqId, l.action])).toEqual([
    ["fetch-1", "file.downloaded"],
    ["fetch-2", "file.downloaded"],
    ["fetch-3", "download_url.issued"],
  ]);
});

test("a fetch is exactly one write: one more row or count plus 1", async () => {
  const t = await setup();
  const vera = t.user("vera", { projects: { moonbase: "viewer" } });
  const { url } = await t.downloadUrl({ Cookie: vera.cookie });
  const steps: [string, () => Promise<Response>, "row" | "count"][] = [
    ["first fetch", () => t.send(t.filePath(), { Cookie: vera.cookie }), "row"],
    ["second fetch", () => t.send(t.filePath(), { Cookie: vera.cookie }), "count"],
    ["Range", () => t.send(t.filePath(), { Cookie: vera.cookie, Range: "bytes=0-0" }), "count"],
    ["another file", () => t.send(t.filePath("texts/other.txt"), { Cookie: vera.cookie }), "row"],
    ["Download-URL", () => t.send(local(url)), "row"],
    ["download URL again", () => t.send(local(url)), "count"],
    [
      "issuing again",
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

// Measurement for planning (output only, no limit: on slow runners every write depends on `fsync`).
// Run: `KISTE_AUDIT_BENCH=1 npx vitest run apps/server/src/audit-downloads.test.ts -t measurement --silent=false`.
test.skipIf(!process.env.KISTE_AUDIT_BENCH)(
  "measurement: 2,000 new and 2,000 condensed rows on 100,000 rows",
  { timeout: 120_000 },
  async () => {
    vi.useRealTimers();
    const t = testApp();
    apps.push(t);
    const project = (await t.api("POST", "/projects", { name: "Measurement" })).body;
    const audit = (tokenId: string) =>
      ({ auth: "token", actorId: null, tokenId, via: "direct", requestId: null }) as const;
    const event = (i: number) =>
      ({
        action: "file.downloaded",
        projectId: project.id,
        target: { type: "version", id: `v${i}`, ref: `measurement/a@${i}` },
        details: { number: 1, path: `file-${i}.png` },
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
    time("new rows", (i) => recordAccess(t.db, audit("new"), event(200_000 + i)));
    time("condensations", () => recordAccess(t.db, audit("new"), event(200_000)));
  },
);
