// Request-Log: Format, Stufe und Fehlercode samt Akteur bei abgewiesenen Anfragen (ADR 0018, #211).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Writable } from "node:stream";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { pino } from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import { errorBody } from "./errors.ts";
import type { Env } from "./openapi.ts";
import { markSuspicious, PATH_REDACTIONS, requestLog } from "./request-log.ts";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "./testing.ts";

const png = readFileSync(
  new URL("../../../packages/core/test/fixtures/comfyui.png", import.meta.url),
);
const LEVEL = { debug: 20, info: 30, warn: 40 } as const;

type Line = {
  level: number;
  msg: string;
  reqId?: string;
  method?: string;
  path?: string;
  status?: number;
  ms?: number;
  code?: string;
  reason?: string;
  actor?: { auth: string; userId?: string; tokenId?: string };
};

/** Logger, der alles auffängt: `raw` ist die gesamte Ausgabe, `lines()` die Request-Zeilen. */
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
      .map((l) => JSON.parse(l) as Line)
      .filter((l) => l.msg === "request");
  /** Die (einzige) Request-Zeile seit `mark()`. */
  let seen = 0;
  const mark = () => {
    seen = lines().length;
  };
  const last = () => {
    const fresh = lines().slice(seen);
    expect(fresh).toHaveLength(1);
    return fresh[0] as Line;
  };
  return { logger: pino({ level: "trace" }, sink), out, lines, mark, last };
}

/** Eine kleine App mit dem Request-Log und frei wählbaren Antworten. */
function miniApp(log: ReturnType<typeof capture>) {
  const app = new Hono<Env>();
  app.use(requestId());
  app.use(requestLog(log.logger));
  return app;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Format und Stufe", () => {
  test("bisheriges Format; Erfolg auf info, Healthcheck auf debug", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });

    log.mark();
    expect((await t.api("GET", "/projects?archived=all")).status).toBe(200);
    const ok = log.last();
    expect(ok).toMatchObject({
      level: LEVEL.info,
      method: "GET",
      path: "/api/v1/projects",
      status: 200,
    });
    expect(typeof ok.reqId).toBe("string");
    expect(typeof ok.ms).toBe("number");
    expect(ok).not.toHaveProperty("code");
    expect(ok).not.toHaveProperty("actor");
    expect(log.out.raw).not.toContain("archived=");

    log.mark();
    expect((await t.app.request("/api/v1/health")).status).toBe(200);
    expect(log.last()).toMatchObject({ level: LEVEL.debug, path: "/api/v1/health", status: 200 });
  });
});

describe("Anmeldung", () => {
  const ADMIN = { handle: "rainerxy", name: "Rainer", password: "geheim-genug-123" };

  async function setUp() {
    const log = capture();
    const t = testApp({ logger: log.logger });
    const setup = await t.app.request("/api/v1/setup", {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(ADMIN),
    });
    expect(setup.status).toBe(201);
    const login = (handle: string, password: string) =>
      t.app.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: TEST_PUBLIC_URL },
        body: JSON.stringify({ handle, password }),
      });
    return { log, login };
  }

  test("falsches Passwort und Sperre auf warn mit code, ohne Passwort und Handle", async () => {
    const { log, login } = await setUp();

    log.mark();
    expect((await login(ADMIN.handle, "falsches-pw-0")).status).toBe(401);
    const wrong = log.last();
    expect(wrong).toMatchObject({ level: LEVEL.warn, status: 401, code: "invalid_credentials" });
    expect(wrong).not.toHaveProperty("actor");

    // Unbekannter Handle bis zur Sperre.
    for (let i = 0; i < 10; i++) {
      log.mark();
      expect((await login("niemandxy", `rate-pw-${i}`)).status).toBe(401);
      expect(log.last()).toMatchObject({ level: LEVEL.warn, code: "invalid_credentials" });
    }
    log.mark();
    expect((await login("niemandxy", "rate-pw-x")).status).toBe(429);
    expect(log.last()).toMatchObject({ level: LEVEL.warn, status: 429, code: "locked" });

    for (const secret of [ADMIN.handle, ADMIN.password, "niemandxy", "falsches-pw", "rate-pw"]) {
      expect(log.out.raw).not.toContain(secret);
    }
  });
});

describe("Akteur", () => {
  test("403 mit Token nennt auth token, Benutzer- und Token-ID, nie das Token", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const anna = t.user("anna", { projects: { [project.slug]: "editor" } });
    const token = t.token(anna.id, { scopes: ["read"] });

    log.mark();
    const res = await token.request("POST", "/assets", { project: project.id, name: "Anker" });
    expect([res.status, res.body.error.code]).toEqual([403, "insufficient_scope"]);
    expect(log.last()).toMatchObject({
      level: LEVEL.warn,
      status: 403,
      code: "insufficient_scope",
      actor: { auth: "token", userId: anna.id, tokenId: token.id },
    });

    const secret = token.token;
    const digest = createHash("sha256").update(secret).digest();
    for (const forbidden of [
      secret,
      secret.slice(6),
      secret.slice(6, 14),
      digest.toString("hex"),
      digest.toString("base64"),
      digest.toString("base64url"),
    ]) {
      expect(log.out.raw).not.toContain(forbidden);
    }
  });

  test("403 admin_required mit Session nennt auth session und die Benutzer-ID, nicht den Handle", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    const bertaxy = t.user("bertaxy");

    log.mark();
    const res = await bertaxy.request("POST", "/projects", { name: "Neu" });
    expect([res.status, res.body.error.code]).toEqual([403, "admin_required"]);
    const line = log.last();
    expect(line).toMatchObject({
      level: LEVEL.warn,
      code: "admin_required",
      actor: { auth: "session", userId: bertaxy.id },
    });
    expect(line.actor).not.toHaveProperty("tokenId");
    expect(log.out.raw).not.toContain("bertaxy");
    expect(log.out.raw).not.toContain(bertaxy.cookie.split("=")[1]);
  });

  test("Admin-Token: auth admin ohne Benutzer- und Token-ID", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    log.mark();
    expect((await t.api("GET", "/projects/gibts-nicht")).status).toBe(404);
    const line = log.last();
    expect(line).toMatchObject({ level: LEVEL.info, code: "not_found", actor: { auth: "admin" } });
    expect(Object.keys(line.actor ?? {})).toEqual(["auth"]);
  });
});

describe("401", () => {
  test("mit abgelehnten Anmeldedaten warn, ohne Anmeldedaten info; nie ein Akteur", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    const me = (headers: Record<string, string>) => t.app.request("/api/v1/auth/me", { headers });

    const rejected: Record<string, string>[] = [
      { Authorization: "Bearer kiste_falsch-falsch-falsch" },
      { Cookie: "kiste_session=abgelaufen-oder-falsch" },
    ];
    for (const headers of rejected) {
      log.mark();
      expect((await me(headers)).status).toBe(401);
      const line = log.last();
      expect(line).toMatchObject({ level: LEVEL.warn, status: 401, code: "unauthorized" });
      expect(line).not.toHaveProperty("actor");
    }
    expect(log.out.raw).not.toContain("falsch-falsch");
    expect(log.out.raw).not.toContain("abgelaufen-oder-falsch");

    log.mark();
    expect((await me({})).status).toBe(401);
    const anonymous = log.last();
    expect(anonymous).toMatchObject({ level: LEVEL.info, status: 401, code: "unauthorized" });
    expect(anonymous).not.toHaveProperty("actor");
  });
});

describe("vorsignierte URLs", () => {
  test("falsche Signatur, abgelaufen und benutzt auf warn; ohne Signatur, Query und details", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const asset = (await t.api("POST", "/assets", { project: project.id, name: "Anker" })).body;
    const intent = async () => {
      const res = await t.api("POST", "/upload-intents", {
        target: { kind: "version", assetId: asset.id },
        path: "bild.png",
      });
      expect(res.status).toBe(201);
      return res.body as { url: string; expiresAt: string };
    };
    const put = (url: string) => {
      const { pathname, search } = new URL(url);
      return t.app.request(pathname + search, { method: "PUT", body: png });
    };
    const withSig = (url: string, sig: string) => {
      const u = new URL(url);
      u.searchParams.set("sig", sig);
      return u.href;
    };
    const sigs: string[] = [];

    const used = await intent();
    sigs.push(new URL(used.url).searchParams.get("sig") ?? "");
    expect((await put(used.url)).status).toBe(201);
    log.mark();
    const again = await put(used.url);
    const usedBody = (await again.json()) as {
      error: { code: string; details: { versionId: string } };
    };
    expect([again.status, usedBody.error.code]).toEqual([403, "url_used"]);
    expect(usedBody.error.details.versionId).toBeTruthy();
    const usedLine = log.last();
    expect(usedLine).toMatchObject({ level: LEVEL.warn, status: 403, code: "url_used" });
    expect(usedLine.path).toBe(new URL(used.url).pathname);
    expect(log.out.raw).not.toContain(usedBody.error.details.versionId);

    const forged = await intent();
    const sig = new URL(forged.url).searchParams.get("sig") ?? "";
    sigs.push(sig);
    log.mark();
    expect((await put(withSig(forged.url, `${sig.slice(0, -1)}x`))).status).toBe(403);
    expect(log.last()).toMatchObject({ level: LEVEL.warn, code: "invalid_signature" });

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(forged.expiresAt));
    log.mark();
    expect((await put(forged.url)).status).toBe(403);
    expect(log.last()).toMatchObject({ level: LEVEL.warn, code: "url_expired" });

    for (const s of sigs) {
      expect(log.out.raw).not.toContain(s);
      expect(log.out.raw).not.toContain(s.slice(0, -1));
    }
    expect(log.out.raw).not.toContain("sig=");
    expect(log.out.raw).not.toContain("?");
    expect(log.out.raw).not.toContain("details");
    expect(log.out.raw).not.toContain("Die URL wurde schon benutzt");
  });
});

describe("verdächtig, Schwärzung und unlesbare Antworten", () => {
  test("markSuspicious und link_invalid auf warn, gewöhnliches 404 auf info", async () => {
    const log = capture();
    const app = miniApp(log);
    app.get("/marked", (c) => {
      markSuspicious(c, "x");
      return c.json(errorBody("not_found", "Nicht gefunden"), 404);
    });
    app.get("/link", (c) => c.json(errorBody("link_invalid", "Link ungültig"), 404));
    app.get("/plain", (c) => c.json(errorBody("not_found", "Nicht gefunden"), 404));

    log.mark();
    await app.request("/marked");
    expect(log.last()).toMatchObject({
      level: LEVEL.warn,
      status: 404,
      code: "not_found",
      reason: "x",
    });
    log.mark();
    await app.request("/link");
    expect(log.last()).toMatchObject({ level: LEVEL.warn, code: "link_invalid" });
    log.mark();
    await app.request("/plain");
    const plain = log.last();
    expect(plain).toMatchObject({ level: LEVEL.info, code: "not_found" });
    expect(plain).not.toHaveProperty("reason");
  });

  test("PATH_REDACTIONS schwärzt das Token im Pfad", async () => {
    const log = capture();
    const app = miniApp(log);
    app.get("/geheim/:token/datei", (c) => c.text("ok"));
    const rule = { pattern: /^\/geheim\/[^/]+/, replacement: "/geheim/***" };
    PATH_REDACTIONS.push(rule);
    try {
      log.mark();
      expect((await app.request("/geheim/GAST-TOKEN-4711/datei")).status).toBe(200);
      expect(log.last()).toMatchObject({ level: LEVEL.info, path: "/geheim/***/datei" });
      expect(log.out.raw).not.toContain("GAST-TOKEN-4711");
    } finally {
      PATH_REDACTIONS.splice(PATH_REDACTIONS.indexOf(rule), 1);
    }
  });

  test("details mit Geheimnis nie im Log; unlesbare oder leere Antwort ohne code", async () => {
    const log = capture();
    const app = miniApp(log);
    const secret = "kiste_GEHEIMES-TOKEN-0815";
    app.post("/validate", (c) =>
      c.json(
        errorBody("validation_failed", `Ungültig: ${secret}`, [
          { path: ["token"], received: secret },
        ]),
        400,
      ),
    );
    app.get("/broken", (c) => c.body("{kein json", 400, { "Content-Type": "application/json" }));
    app.get("/empty", (c) => c.body(null, 400, { "Content-Type": "application/json" }));
    app.get("/text", (c) => c.text("Fehler", 400));
    app.get("/odd", (c) => c.json({ error: { code: `${secret} <b>` } }, 400));

    log.mark();
    expect((await app.request("/validate", { method: "POST" })).status).toBe(400);
    const validation = log.last();
    expect(validation).toMatchObject({ level: LEVEL.info, code: "validation_failed" });

    for (const path of ["/broken", "/empty", "/text", "/odd"]) {
      log.mark();
      const res = await app.request(path);
      expect(res.status).toBe(400);
      const line = log.last();
      expect(line).toMatchObject({ level: LEVEL.info, status: 400 });
      expect(line).not.toHaveProperty("code");
    }
    // Die Antwort selbst bleibt für den Client lesbar.
    expect(await (await app.request("/broken")).text()).toBe("{kein json");
    expect(log.out.raw).not.toContain("GEHEIMES-TOKEN");
    expect(log.out.raw).not.toContain("Ungültig");
  });
});
