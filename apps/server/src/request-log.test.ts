// Request log: format, level, and error code with actor for rejected requests (ADR 0018).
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

/** Logger that captures everything: `raw` is the whole output, `lines()` the request lines. */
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
  /** The (only) request line since `mark()`. */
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

/** A small app with the request log and freely chosen responses. */
function miniApp(log: ReturnType<typeof capture>) {
  const app = new Hono<Env>();
  app.use(requestId());
  app.use(requestLog(log.logger));
  return app;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("format and level", () => {
  test("previous format; success on info, healthcheck on debug", async () => {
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

describe("sign-in", () => {
  const ADMIN = { handle: "robinxy", name: "Robin", password: "secret-enough-123" };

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

  test("wrong password and lock on warn with code, without password and handle", async () => {
    const { log, login } = await setUp();

    log.mark();
    expect((await login(ADMIN.handle, "wrong-pw-0")).status).toBe(401);
    const wrong = log.last();
    expect(wrong).toMatchObject({ level: LEVEL.warn, status: 401, code: "invalid_credentials" });
    expect(wrong).not.toHaveProperty("actor");

    // Unknown handle until the lock.
    for (let i = 0; i < 10; i++) {
      log.mark();
      expect((await login("nobodyxy", `rate-pw-${i}`)).status).toBe(401);
      expect(log.last()).toMatchObject({ level: LEVEL.warn, code: "invalid_credentials" });
    }
    log.mark();
    expect((await login("nobodyxy", "rate-pw-x")).status).toBe(429);
    expect(log.last()).toMatchObject({ level: LEVEL.warn, status: 429, code: "locked" });

    for (const secret of [ADMIN.handle, ADMIN.password, "nobodyxy", "wrong-pw", "rate-pw"]) {
      expect(log.out.raw).not.toContain(secret);
    }
  });
});

describe("actor", () => {
  test("403 with a token names auth token, user and token ID, never the token", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    const anna = t.user("anna", { projects: { [project.slug]: "editor" } });
    const token = t.token(anna.id, { scopes: ["read"] });

    log.mark();
    const res = await token.request("POST", "/assets", { project: project.id, name: "Anchor" });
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

  test("403 admin_required with a session names auth session and the user ID, not the handle", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    const bertaxy = t.user("bertaxy");

    log.mark();
    const res = await bertaxy.request("POST", "/projects", { name: "New" });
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

  test("admin token: auth admin without user and token ID", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    log.mark();
    expect((await t.api("GET", "/projects/does-not-exist")).status).toBe(404);
    const line = log.last();
    expect(line).toMatchObject({ level: LEVEL.info, code: "not_found", actor: { auth: "admin" } });
    expect(Object.keys(line.actor ?? {})).toEqual(["auth"]);
  });
});

describe("401", () => {
  test("warn with rejected credentials, info without credentials; never an actor", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    const me = (headers: Record<string, string>) => t.app.request("/api/v1/auth/me", { headers });

    const rejected: Record<string, string>[] = [
      { Authorization: "Bearer kiste_wrong-wrong-wrong" },
      { Cookie: "kiste_session=expired-or-wrong" },
    ];
    for (const headers of rejected) {
      log.mark();
      expect((await me(headers)).status).toBe(401);
      const line = log.last();
      expect(line).toMatchObject({ level: LEVEL.warn, status: 401, code: "unauthorized" });
      expect(line).not.toHaveProperty("actor");
    }
    expect(log.out.raw).not.toContain("wrong-wrong");
    expect(log.out.raw).not.toContain("expired-or-wrong");

    log.mark();
    expect((await me({})).status).toBe(401);
    const anonymous = log.last();
    expect(anonymous).toMatchObject({ level: LEVEL.info, status: 401, code: "unauthorized" });
    expect(anonymous).not.toHaveProperty("actor");
  });
});

describe("presigned URLs", () => {
  test("wrong signature, expired and used on warn; without signature, query and details", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    const asset = (await t.api("POST", "/assets", { project: project.id, name: "Anchor" })).body;
    const intent = async () => {
      const res = await t.api("POST", "/upload-intents", {
        target: { kind: "version", assetId: asset.id },
        path: "image.png",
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
    expect(log.out.raw).not.toContain("The URL has already been used");
  });
});

describe("suspicious, redaction and unreadable responses", () => {
  test("markSuspicious and link_invalid on warn, ordinary 404 on info", async () => {
    const log = capture();
    const app = miniApp(log);
    app.get("/marked", (c) => {
      markSuspicious(c, "x");
      return c.json(errorBody("not_found", "Not found"), 404);
    });
    app.get("/link", (c) => c.json(errorBody("link_invalid", "Link invalid"), 404));
    app.get("/plain", (c) => c.json(errorBody("not_found", "Not found"), 404));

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

  test("PATH_REDACTIONS redacts the token in the path", async () => {
    const log = capture();
    const app = miniApp(log);
    app.get("/secret/:token/file", (c) => c.text("ok"));
    const rule = { pattern: /^\/secret\/[^/]+/, replacement: "/secret/***" };
    PATH_REDACTIONS.push(rule);
    try {
      log.mark();
      expect((await app.request("/secret/GUEST-TOKEN-4711/file")).status).toBe(200);
      expect(log.last()).toMatchObject({ level: LEVEL.info, path: "/secret/***/file" });
      expect(log.out.raw).not.toContain("GUEST-TOKEN-4711");
    } finally {
      PATH_REDACTIONS.splice(PATH_REDACTIONS.indexOf(rule), 1);
    }
  });

  test("tus upload IDs are redacted (S-08)", async () => {
    const log = capture();
    const t = testApp({ logger: log.logger });
    const created = await t.app.request("/api/v1/uploads", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_TOKEN}`,
        "Tus-Resumable": "1.0.0",
        "Upload-Length": "1",
      },
    });
    const id = (created.headers.get("location") ?? "").split("/").at(-1) ?? "";
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    log.mark();
    await t.app.request(`/api/v1/uploads/${id}`, {
      method: "HEAD",
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Tus-Resumable": "1.0.0" },
    });
    expect(log.last()).toMatchObject({ method: "HEAD", path: "/api/v1/uploads/[redacted]" });
    expect(log.out.raw).not.toContain(id);
  });

  test("details with a secret never in the log; unreadable or empty response without code", async () => {
    const log = capture();
    const app = miniApp(log);
    const secret = "kiste_GEHEIMES-TOKEN-0815";
    app.post("/validate", (c) =>
      c.json(
        errorBody("validation_failed", `Invalid: ${secret}`, [
          { path: ["token"], received: secret },
        ]),
        400,
      ),
    );
    app.get("/broken", (c) => c.body("{not json", 400, { "Content-Type": "application/json" }));
    app.get("/empty", (c) => c.body(null, 400, { "Content-Type": "application/json" }));
    app.get("/text", (c) => c.text("Error", 400));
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
    // The response itself stays readable for the client.
    expect(await (await app.request("/broken")).text()).toBe("{not json");
    expect(log.out.raw).not.toContain("GEHEIMES-TOKEN");
    expect(log.out.raw).not.toContain("Invalid");
  });
});
