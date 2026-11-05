// Der Audit-Kontext eines Requests (ADR 0018): aus Akteur und Request-ID, nie mit Token, Hash oder Handle.
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId } from "@kiste/core";
import { createApiToken, createSession, openDb, schema } from "@kiste/core/db";
import { requestId } from "hono/request-id";
import { describe, expect, test } from "vitest";
import { accountLinkContext, auditContext, issuerContext, systemContext } from "./audit.ts";
import { authenticate, type Issuer, issuerOf } from "./auth.ts";
import { createRouter } from "./openapi.ts";

const ADMIN_TOKEN = "admin-token-fuer-den-kontext";
const ORIGIN = "http://localhost:3000";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function setup() {
  const db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-audit-context-")), "data"));
  const userId = newId();
  db.insert(schema.users)
    .values({ id: userId, handle: "ada", name: "Ada", kind: "human", isAdmin: false })
    .run();
  const session = createSession(db, userId);
  const { token, apiToken } = createApiToken(db, { userId, name: "ci", scopes: ["read"] });
  /** Wer die vorsignierte URL ausstellte; beim Einlösen handelt er, nicht der HTTP-Client. */
  let issuer: Issuer = { kind: "admin", userId: null, tokenId: null };

  const app = createRouter();
  app.use(requestId());
  app.use(
    authenticate({
      db,
      adminTokenHash: createHash("sha256").update(ADMIN_TOKEN).digest(),
      publicUrl: ORIGIN,
      isPublic: (c) => c.req.path === "/einloesen",
    }),
  );
  app.get("/kontext", (c) => c.json(auditContext(c)));
  app.get("/aussteller", (c) => {
    issuer = issuerOf(c.get("actor"));
    return c.body(null, 204);
  });
  app.get("/einloesen", (c) => c.json(issuerContext(issuer, c.get("requestId"))));

  const get = async (path: string, headers: Record<string, string> = {}) => {
    const res = await app.request(path, { headers });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : undefined };
  };
  return { get, userId, session, token, tokenId: apiToken.id };
}

describe("auditContext", () => {
  const t = setup();
  const asAdmin = { Authorization: `Bearer ${ADMIN_TOKEN}` };
  const asSession = { Cookie: `kiste_session=${t.session}` };
  const asToken = { Authorization: `Bearer ${t.token}` };

  test("Admin-Token: auth admin, kein Benutzer", async () => {
    const { body } = await t.get("/kontext", asAdmin);
    expect(body).toEqual({
      auth: "admin",
      actorId: null,
      tokenId: null,
      via: "direct",
      requestId: expect.stringMatching(UUID),
    });
  });

  test("Session: auth session mit Benutzer", async () => {
    const { body } = await t.get("/kontext", asSession);
    expect(body).toMatchObject({
      auth: "session",
      actorId: t.userId,
      tokenId: null,
      via: "direct",
    });
  });

  test("API-Token: auth token mit Benutzer und Token-ID, nie Token, Hash oder Handle", async () => {
    const { body, text } = await t.get("/kontext", asToken);
    expect(body).toMatchObject({
      auth: "token",
      actorId: t.userId,
      tokenId: t.tokenId,
      via: "direct",
    });
    expect(text).not.toContain(t.token);
    expect(text).not.toContain(createHash("sha256").update(t.token).digest("hex"));
    expect(text).not.toContain(createHash("sha256").update(t.token).digest("base64"));
    // Werte vergleichen, nicht den Text: Zufällige UUIDs enthalten manchmal "ada".
    expect(Object.values(body)).not.toContain("ada");
    expect(Object.keys(body).sort()).toEqual(["actorId", "auth", "requestId", "tokenId", "via"]);
  });

  test("Request-ID: ein gültiger Client-Header gilt, ein ungültiger wird durch eine UUID ersetzt", async () => {
    const valid = await t.get("/kontext", { ...asSession, "X-Request-Id": "cli_run-42=" });
    expect(valid.body.requestId).toBe("cli_run-42=");
    for (const invalid of ["mit leerzeichen", "ä", "x".repeat(256)]) {
      const res = await t.get("/kontext", { ...asSession, "X-Request-Id": invalid });
      expect(res.body.requestId, invalid).toMatch(UUID);
    }
  });

  test("vorsignierte URL: der Aussteller handelt, nicht der Client", async () => {
    // Das Token stellt aus, eingelöst wird ohne Anmeldung bzw. mit dem Admin-Token.
    expect((await t.get("/aussteller", asToken)).status).toBe(204);
    for (const headers of [{}, asAdmin]) {
      const { body } = await t.get("/einloesen", { ...headers, "X-Request-Id": "abc" });
      expect(body).toEqual({
        auth: "token",
        actorId: t.userId,
        tokenId: t.tokenId,
        via: "presigned",
        requestId: "abc",
      });
    }
    expect((await t.get("/aussteller", asSession)).status).toBe(204);
    expect((await t.get("/einloesen")).body).toMatchObject({
      auth: "session",
      actorId: t.userId,
      tokenId: null,
      via: "presigned",
    });
    expect((await t.get("/aussteller", asAdmin)).status).toBe(204);
    expect((await t.get("/einloesen", asSession)).body).toMatchObject({
      auth: "admin",
      actorId: null,
      tokenId: null,
      via: "presigned",
    });
  });
});

describe("Kontexte ohne HTTP-Akteur", () => {
  test("issuerContext: unbekannte Art ist ein Fehler, nie das Admin-Token", () => {
    expect(() => issuerContext({ kind: "guest", userId: null, tokenId: null }, null)).toThrow();
    expect(() => issuerContext({ kind: "toString", userId: null, tokenId: null }, null)).toThrow();
  });

  test("accountLinkContext: das Konto des Links mit Session", () => {
    expect(accountLinkContext("u1", "r1")).toEqual({
      auth: "session",
      actorId: "u1",
      tokenId: null,
      via: "account_link",
      requestId: "r1",
    });
  });

  test("systemContext: Kiste selbst, Request-ID optional", () => {
    expect(systemContext("r1")).toEqual({
      auth: "system",
      actorId: null,
      tokenId: null,
      via: "direct",
      requestId: "r1",
    });
    expect(systemContext()).toEqual({
      auth: "system",
      actorId: null,
      tokenId: null,
      via: "direct",
      requestId: null,
    });
  });
});
