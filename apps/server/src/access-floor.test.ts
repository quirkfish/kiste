// The mechanics of `floor` and `noToken` in `authorize` (ADR 0016), with its own table and synthetic routes: it works
// before the real table sets the fields on blobs, tus, members and guest links.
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
    robin: t.user("robin", { isAdmin: true }).id,
    nobody: t.user("nobody").id,
    viewer: human("vera", { [a.id]: "viewer" }),
    editorA: human("ed", { [a.id]: "editor" }),
    editorInB: human("ben", { [a.id]: "viewer", [b.id]: "editor" }),
    adminA: human("pia", { [a.id]: "project_admin" }),
  };
  const session = (id: string) => () => {
    const user = getActiveUser(t.db, id);
    if (!user) throw new Error(`user ${id} is missing`);
    return sessionActor(t.db, user);
  };
  const token = (token: string) => () => {
    const actor = bearerActor(t.db, hash, token);
    if (!actor) throw new Error("token invalid");
    return actor;
  };
  const actors: Record<string, () => Actor> = {
    adminToken: token(TEST_TOKEN),
    globalAdmin: session(ids.robin),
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
  // Like `authenticate`: sets the actor, but is not a route of the table.
  app.use(
    "*",
    apiMiddleware(async (c, next) => {
      const who = c.req.header("x-who") ?? "";
      const actor = actors[who];
      if (!actor) throw new Error(`actor ${who} is missing in the test`);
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

  // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
  const send = async (who: string, method: string, path: string): Promise<any> => {
    const res = await app.request(`/api/v1${path}`, { method, headers: { "x-who": who } });
    return { status: res.status, body: await res.json() };
  };
  return { a, b, send };
}

describe("floor rule (`floor`)", () => {
  for (const [method, path, rule] of [
    ["GET", "/floor-none", "none"],
    ["POST", "/floor-handler", "handler"],
  ] as const) {
    test(`rule ${rule}: whoever has the minimum role nowhere 403; whoever has it somewhere gets through`, async () => {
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

  test("a route without `floor` requires no role", async () => {
    const { send } = await seed();
    for (const who of ["nobody", "viewer", "viewerToken", "editorInB"]) {
      expect((await send(who, "GET", "/plain")).status, who).toBe(200);
    }
  });
});

describe("`noToken` on a route with a path rule", () => {
  test("every token 403 `token_not_allowed`, even before the scope", async () => {
    const { a, send } = await seed();
    for (const who of ["agentToken", "agentTokenA", "viewerToken", "adminAToken", "readToken"]) {
      const res = await send(who, "PATCH", `/projects/${a.slug}/x`);
      expect([res.status, res.body.error.code], who).toEqual([403, "token_not_allowed"]);
    }
  });

  test("sessions go through the path rule and minimum role, the admin token passes", async () => {
    const { a, send } = await seed();
    const unknown = await send("nobody", "PATCH", "/projects/does-not-exist/x");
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
