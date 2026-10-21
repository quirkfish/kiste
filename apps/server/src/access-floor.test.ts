// Die Mechanik von `floor` und `noToken` in `authorize` (ADR 0016, #177), mit einer eigenen Tabelle und synthetischen
// Routen: Sie wirkt, bevor die echte Tabelle die Felder an Blobs, tus (#178), Mitglieder (#186) und Gast-Links (#212)
// setzt.
import { createHash } from "node:crypto";
import { DomainError } from "@kiste/core";
import { getActiveUser } from "@kiste/core/db";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { apiMiddleware, authorize } from "./access.ts";
import { type Actor, type AuthVariables, bearerActor, sessionActor } from "./auth.ts";
import { ApiError, errorBody } from "./errors.ts";
import type { RouteAccess } from "./scopes.ts";
import { TEST_TOKEN, testApp } from "./testing.ts";

const TABLE: ReadonlyMap<string, RouteAccess> = new Map<string, RouteAccess>([
  ["GET /api/v1/floor-none", { scopes: ["write"], project: "none", floor: true }],
  ["POST /api/v1/floor-handler", { scopes: ["write"], project: "handler", floor: true }],
  ["GET /api/v1/plain", { scopes: ["write"], project: "none" }],
  ["PATCH /api/v1/projects/:project/x", { scopes: ["write"], project: "path", noToken: true }],
]);

async function seed() {
  const t = testApp();
  const hash = createHash("sha256").update(TEST_TOKEN).digest();
  const a = (await t.api("POST", "/projects", { name: "A" })).body;
  const b = (await t.api("POST", "/projects", { name: "B" })).body;
  const bot = t.agent("comfy-bot");
  const human = (handle: string, projects: Record<string, "viewer" | "editor" | "project_admin">) =>
    t.user(handle, { projects }).id;
  const ids = {
    rainer: t.user("rainer", { isAdmin: true }).id,
    nobody: t.user("nobody").id,
    viewer: human("vera", { [a.id]: "viewer" }),
    editorA: human("ed", { [a.id]: "editor" }),
    editorInB: human("ben", { [a.id]: "viewer", [b.id]: "editor" }),
    adminA: human("pia", { [a.id]: "project_admin" }),
  };
  const session = (id: string) => () => {
    const user = getActiveUser(t.db, id);
    if (!user) throw new Error(`Benutzer ${id} fehlt`);
    return sessionActor(t.db, user);
  };
  const token = (token: string) => () => {
    const actor = bearerActor(t.db, hash, token);
    if (!actor) throw new Error("Token ungültig");
    return actor;
  };
  const actors: Record<string, () => Actor> = {
    adminToken: token(TEST_TOKEN),
    globalAdmin: session(ids.rainer),
    agentToken: token(t.token(bot.id).token),
    agentTokenA: token(t.token(bot.id, { projects: [a.id] }).token),
    nobody: session(ids.nobody),
    viewer: session(ids.viewer),
    viewerToken: token(t.token(ids.viewer).token),
    editorA: session(ids.editorA),
    editorInB: session(ids.editorInB),
    adminA: session(ids.adminA),
    adminAToken: token(t.token(ids.adminA).token),
    readToken: token(t.token(ids.editorA, { scopes: ["read"] }).token),
  };

  const app = new Hono<{ Variables: AuthVariables }>();
  // Wie `authenticate`: setzt den Akteur, ist aber keine Route der Tabelle.
  app.use(
    "*",
    apiMiddleware(async (c, next) => {
      const who = c.req.header("x-who") ?? "";
      const actor = actors[who];
      if (!actor) throw new Error(`Akteur ${who} fehlt im Test`);
      c.set("actor", actor());
      await next();
    }),
  );
  app.use("*", authorize(t.db, TABLE));
  for (const [key] of TABLE) {
    const [method = "", path = ""] = key.split(" ");
    app.on(method, path, (c) => c.json({ ok: true, projectId: c.get("projectId") ?? null }));
  }
  app.onError((err, c) => {
    if (err instanceof DomainError && err.code === "not_found") {
      return c.json(errorBody("not_found", err.message), 404);
    }
    if (err instanceof ApiError)
      return c.json(errorBody(err.code, err.message, err.details), err.status);
    throw err;
  });

  // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
  const send = async (who: string, method: string, path: string): Promise<any> => {
    const res = await app.request(`/api/v1${path}`, { method, headers: { "x-who": who } });
    return { status: res.status, body: await res.json() };
  };
  return { a, b, send };
}

describe("Boden-Regel (`floor`)", () => {
  for (const [method, path, rule] of [
    ["GET", "/floor-none", "none"],
    ["POST", "/floor-handler", "handler"],
  ] as const) {
    test(`Regel ${rule}: wer nirgends die Mindestrolle hat, 403; wer sie irgendwo hat, kommt durch`, async () => {
      const { send } = await seed();
      for (const who of ["nobody", "viewer", "viewerToken"]) {
        const res = await send(who, method, path);
        expect([res.status, res.body.error.code], who).toEqual([403, "insufficient_role"]);
        expect(res.body.error.details, who).toMatchObject({ required: "editor" });
      }
      for (const who of [
        "adminToken",
        "globalAdmin",
        "agentToken",
        "agentTokenA",
        "editorA",
        "editorInB",
      ]) {
        const res = await send(who, method, path);
        expect([res.status, res.body], who).toEqual([200, { ok: true, projectId: null }]);
      }
    });
  }

  test("eine Route ohne `floor` verlangt keine Rolle", async () => {
    const { send } = await seed();
    for (const who of ["nobody", "viewer", "viewerToken", "editorInB"]) {
      expect((await send(who, "GET", "/plain")).status, who).toBe(200);
    }
  });
});

describe("`noToken` an einer Route mit Pfadregel", () => {
  test("jedes Token 403 `token_not_allowed`, noch vor dem Scope", async () => {
    const { a, send } = await seed();
    for (const who of ["agentToken", "agentTokenA", "viewerToken", "adminAToken", "readToken"]) {
      const res = await send(who, "PATCH", `/projects/${a.slug}/x`);
      expect([res.status, res.body.error.code], who).toEqual([403, "token_not_allowed"]);
    }
  });

  test("Sessions durchlaufen Pfadregel und Mindestrolle, das Admin-Token geht durch", async () => {
    const { a, send } = await seed();
    const unknown = await send("nobody", "PATCH", "/projects/gibts-nicht/x");
    const invisible = await send("nobody", "PATCH", `/projects/${a.slug}/x`);
    expect([invisible.status, invisible.body]).toEqual([404, unknown.body]);
    expect(unknown.status).toBe(404);
    for (const who of ["viewer", "editorInB"]) {
      const res = await send(who, "PATCH", `/projects/${a.slug}/x`);
      expect([res.status, res.body.error.code], who).toEqual([403, "insufficient_role"]);
    }
    for (const who of ["editorA", "adminA"]) {
      const res = await send(who, "PATCH", `/projects/${a.slug}/x`);
      expect([res.status, res.body], who).toEqual([200, { ok: true, projectId: a.id }]);
    }
    for (const who of ["globalAdmin", "adminToken"]) {
      expect((await send(who, "PATCH", `/projects/${a.slug}/x`)).status, who).toBe(200);
    }
  });
});
