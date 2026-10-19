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
        publicRoutes: new Set(),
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
