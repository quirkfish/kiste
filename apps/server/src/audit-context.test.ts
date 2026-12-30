// The audit context of a request (ADR 0018): from actor and request ID, never with token, hash or handle.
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
import { publicUrlResolver } from "./public-url.ts";

const ADMIN_TOKEN = "admin-token-for-the-context";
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
  /** Who issued the presigned URL; on redemption they act, not the HTTP client. */
  let issuer: Issuer = { kind: "admin", userId: null, tokenId: null, sessionRef: null };

  const app = createRouter();
  app.use(requestId());
  app.use(
    authenticate({
      db,
      adminTokenHash: createHash("sha256").update(ADMIN_TOKEN).digest(),
      publicUrl: publicUrlResolver(ORIGIN),
      isPublic: (c) => c.req.path === "/redeem",
      isSetup: () => false,
    }),
  );
  app.get("/kontext", (c) => c.json(auditContext(c)));
  app.get("/issuer", (c) => {
    issuer = issuerOf(c.get("actor"));
    return c.body(null, 204);
  });
  app.get("/redeem", (c) => c.json(issuerContext(issuer, c.get("requestId"))));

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

  test("admin token: auth admin, no user", async () => {
    const { body } = await t.get("/kontext", asAdmin);
    expect(body).toEqual({
      auth: "admin",
      actorId: null,
      tokenId: null,
      via: "direct",
      requestId: expect.stringMatching(UUID),
    });
  });

  test("session: auth session with user", async () => {
    const { body } = await t.get("/kontext", asSession);
    expect(body).toMatchObject({
      auth: "session",
      actorId: t.userId,
      tokenId: null,
      via: "direct",
    });
  });

  test("API token: auth token with user and token ID, never token, hash or handle", async () => {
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
    // Compare values, not the text: random UUIDs sometimes contain "ada".
    expect(Object.values(body)).not.toContain("ada");
    expect(Object.keys(body).sort()).toEqual(["actorId", "auth", "requestId", "tokenId", "via"]);
  });

  test("request ID: a valid client header applies, an invalid one is replaced by a UUID", async () => {
    const valid = await t.get("/kontext", { ...asSession, "X-Request-Id": "cli_run-42=" });
    expect(valid.body.requestId).toBe("cli_run-42=");
    // "ä" is deliberately non-ASCII: request IDs allow visible ASCII only.
    for (const invalid of ["with spaces", "ä", "x".repeat(256)]) {
      const res = await t.get("/kontext", { ...asSession, "X-Request-Id": invalid });
      expect(res.body.requestId, invalid).toMatch(UUID);
    }
  });

  test("presigned URL: the issuer acts, not the client", async () => {
    // The token issues, redemption happens without sign-in or with the admin token.
    expect((await t.get("/issuer", asToken)).status).toBe(204);
    for (const headers of [{}, asAdmin]) {
      const { body } = await t.get("/redeem", { ...headers, "X-Request-Id": "abc" });
      expect(body).toEqual({
        auth: "token",
        actorId: t.userId,
        tokenId: t.tokenId,
        via: "presigned",
        requestId: "abc",
      });
    }
    expect((await t.get("/issuer", asSession)).status).toBe(204);
    expect((await t.get("/redeem")).body).toMatchObject({
      auth: "session",
      actorId: t.userId,
      tokenId: null,
      via: "presigned",
    });
    expect((await t.get("/issuer", asAdmin)).status).toBe(204);
    expect((await t.get("/redeem", asSession)).body).toMatchObject({
      auth: "admin",
      actorId: null,
      tokenId: null,
      via: "presigned",
    });
  });
});

describe("contexts without an HTTP actor", () => {
  test("issuerContext: an unknown kind is an error, never the admin token", () => {
    expect(() =>
      issuerContext({ kind: "guest", userId: null, tokenId: null, sessionRef: null }, null),
    ).toThrow();
    expect(() =>
      issuerContext({ kind: "toString", userId: null, tokenId: null, sessionRef: null }, null),
    ).toThrow();
  });

  test("accountLinkContext: the account of the link with a session", () => {
    expect(accountLinkContext("u1", "r1")).toEqual({
      auth: "session",
      actorId: "u1",
      tokenId: null,
      via: "account_link",
      requestId: "r1",
    });
  });

  test("systemContext: Kiste itself, request ID optional", () => {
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
