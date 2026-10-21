import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { openDb } from "@kiste/core/db";
import { createLocalBlobStore } from "@kiste/core/storage";
import { Hono } from "hono";
import { pino } from "pino";
import { describe, expect, test } from "vitest";
import { createApp } from "./app.ts";
import { type AuthVariables, adminTokenHash, authenticate } from "./auth.ts";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "./testing.ts";

const TOKEN = "geheimes-admin-token-123";
const freshDir = () => join(mkdtempSync(join(tmpdir(), "kiste-auth-")), "data");
const freshDb = () => openDb(freshDir());
const storage = () => {
  const dir = freshDir();
  return { blobs: createLocalBlobStore(join(dir, "blobs")), uploadDir: join(dir, "uploads") };
};

describe("adminTokenHash", () => {
  test("erzeugt ohne Konfiguration einmalig ein Token und speichert nur den Hash", () => {
    const db = freshDb();
    const first = adminTokenHash(db);
    const second = adminTokenHash(db);
    expect(first.generated).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second.generated).toBeUndefined();
    expect(second.hash).toEqual(first.hash);
    const stored = JSON.stringify(db.$client.prepare("select * from settings").all());
    expect(stored).not.toContain(first.generated);
  });

  test("KISTE_ADMIN_TOKEN hat Vorrang", () => {
    const db = freshDb();
    const generated = adminTokenHash(db);
    const configured = adminTokenHash(db, TOKEN);
    expect(configured.generated).toBeUndefined();
    expect(configured.hash).not.toEqual(generated.hash);
  });
});

describe("authenticate mit Bearer-Token", () => {
  const db = freshDb();
  const { hash } = adminTokenHash(db, TOKEN);
  const app = new Hono<{ Variables: AuthVariables }>()
    .use(
      authenticate({
        db,
        adminTokenHash: hash,
        publicUrl: "http://localhost:3000",
        isPublic: () => false,
      }),
    )
    .get("/wer", (c) => c.json(c.get("actor")));

  test.each([
    ["ohne Header", {}],
    ["falsches Token", { Authorization: "Bearer falsch" }],
    ["falsches Schema", { Authorization: `Basic ${TOKEN}` }],
  ])("%s → 401 im Fehlerformat", async (_, headers) => {
    const res = await app.request("/wer", { headers });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
    expect(await res.json()).toEqual({
      error: { code: "unauthorized", message: "Nicht angemeldet oder Token ungültig" },
    });
  });

  test("richtiges Token setzt den Actor", async () => {
    const res = await app.request("/wer", { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      kind: "admin",
      user: null,
      isAdmin: true,
      scopes: ["read", "write", "comment"],
      projectIds: null,
      roles: null,
      fixedRole: "project_admin",
      ceiling: null,
    });
  });
});

describe("App", () => {
  test("Health und OpenAPI ohne Token, Rest nur mit; Token nie im Log", async () => {
    let log = "";
    const sink = new Writable({
      write(chunk, _encoding, done) {
        log += chunk;
        done();
      },
    });
    const db = freshDb();
    const { hash } = adminTokenHash(db, TOKEN);
    const app = createApp({
      logger: pino({ level: "trace" }, sink),
      db,
      adminTokenHash: hash,
      publicUrl: "http://localhost:3000",
      ...storage(),
    });

    expect((await app.request("/api/v1/health")).status).toBe(200);
    expect((await app.request("/api/v1/openapi.json")).status).toBe(200);
    expect((await app.request("/api/v1/irgendwas")).status).toBe(401);
    const authorized = await app.request("/api/v1/irgendwas?x=1", {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(authorized.status).toBe(404);

    expect(log).toContain("/api/v1/irgendwas");
    expect(log).not.toContain(TOKEN);
  });

  test("OpenAPI beschreibt Bearer- und Cookie-Auth, Health ist ausgenommen", async () => {
    const db = freshDb();
    const { hash } = adminTokenHash(db, TOKEN);
    const app = createApp({
      logger: pino({ level: "silent" }),
      db,
      adminTokenHash: hash,
      publicUrl: "http://localhost:3000",
      ...storage(),
    });
    const doc = (await (await app.request("/api/v1/openapi.json")).json()) as {
      security: unknown;
      components: { securitySchemes: Record<string, unknown> };
      paths: Record<string, { get: { security?: unknown } }>;
    };
    expect(doc.security).toEqual([{ bearerAuth: [] }, { cookieAuth: [] }]);
    expect(doc.components.securitySchemes.bearerAuth).toEqual({ type: "http", scheme: "bearer" });
    expect(doc.components.securitySchemes.cookieAuth).toEqual({
      type: "apiKey",
      in: "cookie",
      name: "kiste_session",
    });
    expect(doc.paths["/health"]?.get.security).toEqual([]);
  });
});

describe("Bearer schlägt Cookie", () => {
  /** Ein Request mit Cookie (und eigenem Origin) und dem `Authorization`-Header `authorization`. */
  async function setup() {
    const t = testApp();
    const own = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const foreign = (await t.api("POST", "/projects", { name: "Geheim" })).body;
    const admin = t.user("rainer", { isAdmin: true });
    const bot = t.agent("comfy-bot");
    const request = async (authorization: string, method: string, path: string, body?: unknown) => {
      const res = await t.app.request(`/api/v1${path}`, {
        method,
        headers: {
          Authorization: authorization,
          Cookie: admin.cookie,
          Origin: TEST_PUBLIC_URL,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = (await res.json()) as {
        auth?: string;
        user?: { handle: string } | null;
        error?: { code: string };
      };
      return { status: res.status, body: json };
    };
    return { ...t, own, foreign, admin, bot, request };
  }

  test("ein gültiges Token zählt allein: seine Scopes und Projekte, nicht die Admin-Session daneben", async () => {
    const { request, token, bot, own, foreign } = await setup();
    const { token: secret } = token(bot.id, { scopes: ["read"], projects: [own.id] });
    const bearer = `Bearer ${secret}`;
    const me = await request(bearer, "GET", "/auth/me");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ auth: "token", user: { handle: "comfy-bot" } });
    expect((await request(bearer, "GET", `/projects/${foreign.slug}`)).status).toBe(404);
    const write = await request(bearer, "POST", "/assets", { project: own.slug, name: "X" });
    expect([write.status, write.body.error?.code]).toEqual([403, "insufficient_scope"]);
    const manage = await request(bearer, "GET", "/tokens");
    expect([manage.status, manage.body.error?.code]).toEqual([403, "token_not_allowed"]);
    // Das Admin-Token ist ebenfalls Bearer: kein Benutzer, auch wenn die Session einen hat.
    expect((await request(`Bearer ${TEST_TOKEN}`, "GET", "/auth/me")).body).toMatchObject({
      auth: "admin",
      user: null,
    });
  });

  test("ein ungültiger Authorization-Header → 401, auch mit gültigem Cookie: Die Session springt nicht ein", async () => {
    const { request, token, bot, admin, api } = await setup();
    const revoked = token(bot.id);
    await api("POST", `/agents/${bot.id}/tokens/${revoked.id}/revoke`);
    for (const authorization of [
      "Bearer kiste_gibt-es-nicht",
      `Bearer ${revoked.token}`,
      "Bearer ",
      "Bearer",
      `Basic ${Buffer.from("rainer:geheim").toString("base64")}`,
    ]) {
      for (const [method, path, body] of [
        ["GET", "/auth/me", undefined],
        ["GET", "/projects", undefined],
        ["POST", "/projects", { name: "Neu" }],
      ] as const) {
        const res = await request(authorization, method, path, body);
        expect([res.status, res.body.error?.code], `${authorization} ${method} ${path}`).toEqual([
          401,
          "unauthorized",
        ]);
      }
    }
    // Ohne den Header gilt die Session.
    expect((await admin.request("GET", "/auth/me")).body).toMatchObject({ auth: "session" });
    expect((await api("GET", "/projects")).body.items).toHaveLength(2);
  });
});
