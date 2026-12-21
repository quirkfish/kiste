// Minimum roles per route (F-72, ADR 0016): every route of the scope table against every actor, checked against an
// oracle that does not use the table; plus the exceptions to the ladder (project administration, moving, moderation,
// creating projects), the handler places with the project in the body and the repetition with `Idempotency-Key`.
import { minRole, type ProjectRole, type TokenScope } from "@kiste/core";
import { getProject, owningProjectId, removeMember, schema } from "@kiste/core/db";
import { describe, expect, test } from "vitest";
import { pathObject } from "./access.ts";
import { HINTS } from "./mcp-tools.ts";
import { ROUTE_ACCESS } from "./scopes.ts";
import { requestFor, TEST_PUBLIC_URL, testApp } from "./testing.ts";

type Client = {
  // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
  request: (method: string, path: string, body?: unknown) => Promise<any>;
};
type App = ReturnType<typeof testApp>;

// ---------------------------------------------------------------- Oracle

/**
 * The oracle: minimum role from the scope as a literal (the role ladder is the scope ladder) and a small, deliberately
 * maintained list of deviations. It uses neither `minRole` nor the table's `role` field.
 */
const RANK = { viewer: 0, commenter: 1, editor: 2, project_admin: 3 } as const;
const SCOPE_ROLE = {
  read: "viewer",
  comment: "commenter",
  write: "editor",
  verdict: "editor",
} as const;
const EXCEPTIONS: Record<string, ProjectRole> = {
  "PATCH /api/v1/projects/:project": "project_admin",
  "POST /api/v1/projects/:project/archive": "project_admin",
  "POST /api/v1/projects/:project/unarchive": "project_admin",
  // Managing members, the list too.
  "GET /api/v1/projects/:project/members": "project_admin",
  "POST /api/v1/projects/:project/members": "project_admin",
  "PATCH /api/v1/projects/:project/members/:userId": "project_admin",
  "DELETE /api/v1/projects/:project/members/:userId": "project_admin",
  // The source; in the target editor suffices (handler).
  "POST /api/v1/assets/:id/move": "project_admin",
  // Deleting permanently ahead of time (ADR 0024).
  "DELETE /api/v1/assets/:id": "project_admin",
  // Unregistering a consumer (ADR 0026).
  "DELETE /api/v1/projects/:project/consumers/:consumer": "project_admin",
  // Deleting an archived project for good and its preview (ADR 0035).
  "DELETE /api/v1/projects/:project": "project_admin",
  "GET /api/v1/projects/:project/deletion-preview": "project_admin",
  // Storage usage of a project (ADR 0036).
  "GET /api/v1/projects/:project/storage": "project_admin",
  // Your own from commenter; whether someone else's works is decided by moderation in core.
  "PATCH /api/v1/comments/:id": "commenter",
  "DELETE /api/v1/comments/:id": "commenter",
  // The guest links of an asset: read-only, but only for those who may also create them (ADR 0019).
  "GET /api/v1/assets/:id/share-links": "editor",
};
const atLeast = (role: ProjectRole, required: ProjectRole) => RANK[role] >= RANK[required];
function oracle(key: string, scopes: readonly TokenScope[]): ProjectRole {
  return (
    EXCEPTIONS[key] ??
    scopes
      .map((scope) => SCOPE_ROLE[scope])
      .reduce<ProjectRole>((max, role) => (atLeast(role, max) ? role : max), "viewer")
  );
}

/**
 * Read-only means `GET` here. Deliberately maintained exceptions (read-only above viewer, not read-only below
 * commenter), each with a reason.
 */
const PLAUSIBLE_EXCEPTIONS: string[] = [
  // A POST that only issues a download URL: read-only, so viewer.
  "POST /api/v1/download-urls",
  // The member list names the others' role and deactivation: administration, so project admin.
  "GET /api/v1/projects/:project/members",
  // The guest links of an asset name public accesses: whoever may create them, so editor (ADR 0019).
  "GET /api/v1/assets/:id/share-links",
  // The "seen until" mark only writes one's own display state: any role from viewer (ADR 0025).
  "PUT /api/v1/projects/:project/seen",
  // What deleting a project would take along: only for whoever may delete it (ADR 0035).
  "GET /api/v1/projects/:project/deletion-preview",
  // A project's storage usage: administration (ADR 0036).
  "GET /api/v1/projects/:project/storage",
];

/** Routes with a project rule that never work with a token (`noToken`), maintained independently of the table. */
const NO_TOKEN_PATH = [
  "GET /api/v1/projects/:project/members",
  "POST /api/v1/projects/:project/members",
  "PATCH /api/v1/projects/:project/members/:userId",
  "DELETE /api/v1/projects/:project/members/:userId",
  // Guest links (ADR 0019): the list with the path rule, creating and revoking with the project from body or link row.
  "GET /api/v1/assets/:id/share-links",
  "POST /api/v1/share-links",
  "POST /api/v1/share-links/:id/revoke",
  // Trash (ADR 0024): agents only suggest.
  "POST /api/v1/assets/:id/trash",
  "POST /api/v1/assets/:id/restore",
  "DELETE /api/v1/assets/:id",
  // Cleaning up per state (ADR 0027): like the trash.
  "POST /api/v1/projects/:project/cast/trash",
  // Unregistering a consumer (ADR 0026): project admin when signed in.
  "DELETE /api/v1/projects/:project/consumers/:consumer",
  // "Seen until" mark (ADR 0025): personal display state, only when signed in.
  "PUT /api/v1/projects/:project/seen",
  // Deleting an archived project for good (ADR 0035): a human's decision.
  "GET /api/v1/projects/:project/deletion-preview",
  "DELETE /api/v1/projects/:project",
  // Storage usage of a project (ADR 0036).
  "GET /api/v1/projects/:project/storage",
];
/** Token actors of the matrix that are not the admin token; none is an agent token without project restriction. */
const TOKENS: readonly string[] = ["editorToken", "projectAdminToken", "agentToken"];

/**
 * Routes that, of the API tokens, only take those of agents without project restriction (`tokens:
 * "unrestricted-agent"`, ADR 0020), maintained independently of the table. They have no project and no floor rule: of
 * sessions and admin token, the route only lets global admins through (any other session 403 `admin_required`).
 */
const UNRESTRICTED_AGENT_ONLY = ["POST /api/v1/projects"];

/**
 * Routes without a project in the path that carry no floor rule, with a reason. `ANY_ACTOR`: permanently; the domain
 * logic determines what an actor sees, nobody is rejected.
 */
const ANY_ACTOR = ["GET /api/v1/users"];

/**
 * Who gets through a `no-token` route: `admin` (global admin via session and admin token; any other session 403
 * `admin_required`), `session` (any session, even without membership; the admin token 403 `forbidden`), `admin-token`
 * (only the admin token; any session 403 `forbidden`). If the check sits in the handler (`session`, `admin-token`),
 * i.e. after validation, the entry carries a minimally valid body.
 */
const NO_TOKEN_WHO: Record<string, { who: "admin" | "session" | "admin-token"; body?: unknown }> = {
  "POST /api/v1/setup": {
    who: "admin-token",
    body: { handle: "first", name: "First", password: "a-long-password-123" },
  },
  "POST /api/v1/auth/password": {
    who: "session",
    body: { currentPassword: "wrong", newPassword: "a-long-password-123" },
  },
  "GET /api/v1/tokens": { who: "session" },
  "POST /api/v1/tokens": { who: "session", body: { name: "Laptop", scopes: ["read"] } },
  "POST /api/v1/tokens/:id/revoke": { who: "session" },
  "GET /api/v1/agents": { who: "admin" },
  "POST /api/v1/agents": { who: "admin" },
  "PATCH /api/v1/agents/:id": { who: "admin" },
  "POST /api/v1/agents/:id/disable": { who: "admin" },
  "POST /api/v1/agents/:id/enable": { who: "admin" },
  "GET /api/v1/agents/:id/tokens": { who: "admin" },
  "POST /api/v1/agents/:id/tokens": { who: "admin" },
  "POST /api/v1/agents/:id/tokens/:tokenId/revoke": { who: "admin" },
  "GET /api/v1/audit": { who: "admin" },
  "GET /api/v1/storage": { who: "admin" },
  "GET /api/v1/accounts": { who: "admin" },
  "PATCH /api/v1/accounts/:id": { who: "admin" },
  "POST /api/v1/accounts/:id/disable": { who: "admin" },
  "POST /api/v1/accounts/:id/enable": { who: "admin" },
  "POST /api/v1/accounts/:id/password-reset": { who: "admin" },
  "PATCH /api/v1/auth/me": { who: "session", body: { name: "New name" } },
  "GET /api/v1/invitations": { who: "admin" },
  "POST /api/v1/invitations": { who: "admin" },
  "POST /api/v1/invitations/:id/revoke": { who: "admin" },
};

const entries = [...ROUTE_ACCESS].flatMap(([key, access]) =>
  typeof access === "object" ? [{ key, access }] : [],
);
const noTokenRoutes = [...ROUTE_ACCESS].filter(([, a]) => a === "no-token").map(([key]) => key);
const isReading = (key: string) => key.startsWith("GET ");

describe("table and oracle", () => {
  test("every row of the table has the oracle's minimum role", () => {
    const differ = entries
      .map(({ key, access }) => ({
        key,
        table: access.role ?? minRole(access.scopes),
        oracle: oracle(key, access.scopes),
      }))
      .filter((row) => row.table !== row.oracle);
    expect(
      differ,
      "Entry in ROUTE_ACCESS set wrongly or EXCEPTIONS in access-roles.test.ts not updated",
    ).toEqual([]);
    // Every deviation of the oracle exists as a route.
    for (const key of Object.keys(EXCEPTIONS)) expect(ROUTE_ACCESS.has(key), key).toBe(true);
  });

  test("plausible: no non-read entry below commenter, no read entry above viewer", () => {
    const odd = entries
      .filter(({ key, access }) => {
        const role = access.role ?? minRole(access.scopes);
        return isReading(key) ? role !== "viewer" : !atLeast(role, "commenter");
      })
      .map(({ key }) => key);
    expect(odd.sort()).toEqual([...PLAUSIBLE_EXCEPTIONS].sort());
  });

  test("routes without a project: each is in ANY_ACTOR or carries `floor`, and vice versa", () => {
    const none = entries.filter(({ access }) => access.project === "none");
    const unlisted = none
      .filter(
        ({ key, access }) =>
          !access.floor && !ANY_ACTOR.includes(key) && !UNRESTRICTED_AGENT_ONLY.includes(key),
      )
      .map(({ key }) => key);
    expect(
      unlisted,
      "New route with project rule `none`: set `floor: true` or add it with a reason to ANY_ACTOR (access-roles.test.ts)",
    ).toEqual([]);
    for (const key of UNRESTRICTED_AGENT_ONLY) {
      const access = ROUTE_ACCESS.get(key);
      expect(typeof access === "object" && access.project === "none" && !access.floor, key).toBe(
        true,
      );
    }
    for (const key of ANY_ACTOR) {
      const access = ROUTE_ACCESS.get(key);
      expect(typeof access === "object" && access.project === "none" && !access.floor, key).toBe(
        true,
      );
    }
    // The floor rule is carried by the routes with the project in the body or in the link row and by the files and
    // uploads without a project.
    expect(
      entries
        .filter(({ access }) => access.floor)
        .map(({ key }) => key)
        .sort(),
    ).toEqual(
      [
        "POST /api/v1/assets",
        "POST /api/v1/upload-intents",
        "POST /api/v1/share-links",
        "POST /api/v1/share-links/:id/revoke",
        "GET /api/v1/blobs/:sha256",
        "PUT /api/v1/blobs",
        "ALL /api/v1/uploads",
        "ALL /api/v1/uploads/*",
      ].sort(),
    );
  });

  test("`tokens: unrestricted-agent` is exactly on the routes in UNRESTRICTED_AGENT_ONLY", () => {
    expect(
      entries
        .filter(({ access }) => access.tokens === "unrestricted-agent")
        .map(({ key }) => key)
        .sort(),
      "New route with `tokens`: add it to UNRESTRICTED_AGENT_ONLY (access-roles.test.ts)",
    ).toEqual([...UNRESTRICTED_AGENT_ONLY].sort());
  });

  test("`noToken` is exactly on the routes in NO_TOKEN_PATH", () => {
    expect(
      entries
        .filter(({ access }) => access.noToken)
        .map(({ key }) => key)
        .sort(),
      "New route with `noToken`: add it to NO_TOKEN_PATH (access-roles.test.ts)",
    ).toEqual([...NO_TOKEN_PATH].sort());
  });

  test("every `no-token` route is in NO_TOKEN_WHO and vice versa", () => {
    expect(
      noTokenRoutes.filter((key) => !(key in NO_TOKEN_WHO)),
      "New `no-token` route: add it to NO_TOKEN_WHO (access-roles.test.ts) with `admin`, `session` or `admin-token`, with a minimally valid body if the check is in the handler",
    ).toEqual([]);
    expect(Object.keys(NO_TOKEN_WHO).filter((key) => !noTokenRoutes.includes(key))).toEqual([]);
  });
});

// ---------------------------------------------------------------- Actors

const ACTORS = [
  "none",
  "viewer",
  "commenter",
  "editor",
  "projectAdmin",
  "adminB",
  "globalAdmin",
  "adminToken",
  "editorToken",
  "projectAdminToken",
  "agentToken",
] as const;
type ActorName = (typeof ACTORS)[number];

/**
 * What an actor is in A (the expectation, without the table): invisible, everything, or an effective role including
 * the role before a token's ceiling. A token acts at most as editor.
 */
const IN_A: Record<ActorName, "invisible" | "all" | { role: ProjectRole; uncapped: ProjectRole }> =
  {
    none: "invisible",
    viewer: { role: "viewer", uncapped: "viewer" },
    commenter: { role: "commenter", uncapped: "commenter" },
    editor: { role: "editor", uncapped: "editor" },
    projectAdmin: { role: "project_admin", uncapped: "project_admin" },
    adminB: "invisible",
    globalAdmin: "all",
    adminToken: "all",
    editorToken: { role: "editor", uncapped: "editor" },
    projectAdminToken: { role: "editor", uncapped: "project_admin" },
    agentToken: { role: "editor", uncapped: "editor" },
  };
/**
 * The best role of an actor across all projects (floor rule, not per project): none, everything, or the effective
 * role including the one before a token's ceiling. `adminB` is only something in B.
 */
const ANYWHERE: Record<ActorName, "none" | "all" | { role: ProjectRole; uncapped: ProjectRole }> = {
  none: "none",
  viewer: { role: "viewer", uncapped: "viewer" },
  commenter: { role: "commenter", uncapped: "commenter" },
  editor: { role: "editor", uncapped: "editor" },
  projectAdmin: { role: "project_admin", uncapped: "project_admin" },
  adminB: { role: "project_admin", uncapped: "project_admin" },
  globalAdmin: "all",
  adminToken: "all",
  editorToken: { role: "editor", uncapped: "editor" },
  projectAdminToken: { role: "editor", uncapped: "project_admin" },
  agentToken: { role: "editor", uncapped: "editor" },
};

const DENIED = [
  "insufficient_scope",
  "token_not_allowed",
  "insufficient_role",
  "route_not_registered",
];

async function seed() {
  const t = testApp();
  const a = (await t.api("POST", "/projects", { name: "A" })).body;
  const b = (await t.api("POST", "/projects", { name: "B" })).body;
  const sha = await t.upload("hello", "text/plain");
  const files = [{ path: "a.txt", sha256: sha, role: "main" }];
  const humans = {
    none: t.user("nora"),
    viewer: t.user("vera", { projects: { [a.id]: "viewer" } }),
    commenter: t.user("conny", { projects: { [a.id]: "commenter" } }),
    editor: t.user("ed", { projects: { [a.id]: "editor" } }),
    projectAdmin: t.user("pia", { projects: { [a.id]: "project_admin" } }),
    adminB: t.user("bea", { projects: { [b.id]: "project_admin" } }),
    globalAdmin: t.user("robin", { isAdmin: true }),
  };
  const bot = t.agent("comfy-bot");
  const actors: Record<ActorName, Client> = {
    ...humans,
    adminToken: { request: t.api },
    editorToken: t.token(humans.editor.id),
    projectAdminToken: t.token(humans.projectAdmin.id),
    agentToken: t.token(bot.id, { projects: [a.id] }),
  };
  let n = 0;
  /** New objects in A; a comment by `author` if they may comment, otherwise by the admin token. */
  async function objects(author: Client = actors.adminToken) {
    n++;
    const asset = (
      await t.api("POST", "/assets", { project: a.slug, name: `Asset ${n}`, version: { files } })
    ).body;
    const set = (await t.api("POST", `/projects/${a.slug}/candidate-sets`, { name: `Run ${n}` }))
      .body;
    await t.api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: [{ files }] });
    const comment = (
      await author.request("POST", `/assets/${asset.id}/comments`, { body: `Hello ${n}` })
    ).body;
    if (!comment?.id) throw new Error(`comment not created: ${JSON.stringify(comment)}`);
    return {
      project: a.slug,
      asset: asset.id,
      candidate_set: set.id,
      comment: comment.id,
    } as Record<string, string>;
  }
  return { ...t, a, b, files, humans, actors, objects };
}

/** All tables except those every request touches (sessions extend themselves, tokens record their last use). */
function snapshot(t: App) {
  const tables = t.db.$client
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('sessions', 'api_tokens') ORDER BY name",
    )
    .all() as { name: string }[];
  return JSON.stringify(
    tables.map(({ name }) => [name, t.db.$client.prepare(`SELECT * FROM "${name}"`).all()]),
  );
}

// ---------------------------------------------------------------- Matrix

describe("matrix: route times actor", () => {
  const pathRoutes = entries.filter(({ access }) => access.project === "path");

  test.each(pathRoutes.map(({ key }) => [key]))("%s", async (key) => {
    const access = ROUTE_ACCESS.get(key);
    if (typeof access !== "object") throw new Error(key);
    const required = oracle(key, access.scopes);
    const { kind, notFound } = pathObject(key.split(" ")[1] ?? "");
    const s = await seed();
    const shared = await s.objects();
    const passed: Partial<Record<ActorName, boolean>> = {};

    for (const name of ACTORS) {
      const expected = IN_A[name];
      const client = s.actors[name];
      const label = `${key} as ${name}`;
      if (expected === "invisible") {
        // The same response as for an unknown object.
        const probe = requestFor(key, shared[kind]);
        const unknown = requestFor(key, "does-not-exist");
        const res = await client.request(probe.method, probe.path, probe.body);
        const other = await client.request(unknown.method, unknown.path, unknown.body);
        expect([res.status, res.body], label).toEqual([404, other.body]);
        expect(res.body.error.message, label).toBe(notFound);
        passed[name] = false;
        continue;
      }
      if (NO_TOKEN_PATH.includes(key) && TOKENS.includes(name)) {
        // Never with a token: 403 before scope and role, without a side effect.
        const probe = requestFor(key, shared[kind]);
        const before = snapshot(s);
        const res = await client.request(probe.method, probe.path, probe.body);
        expect([res.status, res.body?.error?.code], label).toEqual([403, "token_not_allowed"]);
        expect(snapshot(s), `${label}: side effect despite 403`).toBe(before);
        passed[name] = false;
        continue;
      }
      if (expected !== "all" && !atLeast(expected.role, required)) {
        // Below the minimum role: 403 without a side effect, with the required role (and a token's ceiling).
        const probe = requestFor(key, shared[kind]);
        const before = snapshot(s);
        const res = await client.request(probe.method, probe.path, probe.body);
        expect([res.status, res.body?.error?.code], label).toEqual([403, "insufficient_role"]);
        expect(res.body.error.details, label).toEqual({
          required,
          role: expected.role,
          ...(atLeast(expected.uncapped, required) ? { limitedBy: "token" } : {}),
        });
        expect(snapshot(s), `${label}: side effect despite 403`).toBe(before);
        passed[name] = false;
        continue;
      }
      // Minimum role or more: no rejection, with own objects (an own comment where they may comment).
      const author = expected === "all" || atLeast(expected.role, "commenter") ? client : undefined;
      const own = await s.objects(author);
      const probe = requestFor(key, own[kind]);
      const res = await client.request(probe.method, probe.path, probe.body);
      expect(DENIED, `${label}: ${JSON.stringify(res.body)}`).not.toContain(res.body?.error?.code);
      expect(res.body?.error?.message, label).not.toBe(notFound);
      passed[name] = true;
    }

    // Monotony: if one role passes, all higher ones pass.
    const ladder = (["viewer", "commenter", "editor", "projectAdmin"] as const).map(
      (name) => passed[name],
    );
    expect(ladder.indexOf(true) === -1 || ladder.slice(ladder.indexOf(true)).every(Boolean)).toBe(
      true,
    );
    // A token with all scopes behaves like the session of the same role up to editor, above not; on `noToken`
    // routes it never gets through.
    const tokenPasses = NO_TOKEN_PATH.includes(key) ? false : passed.editor;
    expect(passed.editorToken).toBe(tokenPasses);
    expect(passed.projectAdminToken).toBe(tokenPasses);
  });

  test("routes without a project in the path: the floor rule where it is; otherwise nobody is rejected", async () => {
    const s = await seed();
    const others = entries.filter(({ access }) => access.project !== "path");
    for (const { key, access } of others) {
      const required = oracle(key, access.scopes);
      const probe = requestFor(key);
      for (const name of ACTORS) {
        const res = await s.actors[name].request(probe.method, probe.path, probe.body);
        const code = res.body?.error?.code;
        const label = `${key} as ${name}`;
        const best = ANYWHERE[name];
        const below = best === "none" || (best !== "all" && !atLeast(best.role, required));
        if (NO_TOKEN_PATH.includes(key) && TOKENS.includes(name)) {
          // Never with a token: 403 before scope and floor rule (guest links, ADR 0019).
          expect([res.status, code], label).toEqual([403, "token_not_allowed"]);
        } else if (UNRESTRICTED_AGENT_ONLY.includes(key)) {
          // No token of the matrix reaches all projects: 403 before the scope. Of the sessions only global admins.
          const want = TOKENS.includes(name)
            ? "token_not_allowed"
            : name === "globalAdmin" || name === "adminToken"
              ? "passes"
              : "admin_required";
          expect(res.status === 403 ? code : "passes", label).toBe(want);
        } else if (access.floor && below) {
          expect([res.status, code], label).toEqual([403, "insufficient_role"]);
          expect(res.body.error.details, label).toEqual({
            required,
            role: best === "none" ? null : best.role,
            ...(best !== "none" && atLeast(best.uncapped, required) ? { limitedBy: "token" } : {}),
          });
        } else {
          expect(DENIED, `${label}: ${JSON.stringify(res.body)}`).not.toContain(code);
        }
      }
    }
  });

  test("no-token routes: who gets through, according to NO_TOKEN_WHO; no token gets through", async () => {
    const s = await seed();
    const robinToken = s.token(s.humans.globalAdmin.id);
    for (const key of noTokenRoutes) {
      const { who, body } = NO_TOKEN_WHO[key] ?? { who: "admin" };
      const probe = requestFor(key);
      const send = (client: Client) =>
        client.request(probe.method, probe.path, probe.method === "GET" ? undefined : (body ?? {}));
      const code = async (client: Client) => {
        const res = await send(client);
        return res.status === 403 ? res.body.error.code : "passes";
      };
      for (const token of [
        s.actors.editorToken,
        s.actors.projectAdminToken,
        s.actors.agentToken,
        robinToken,
      ]) {
        expect(await code(token), `${key} with a token`).toBe("token_not_allowed");
      }
      const expected: Record<string, string> = {
        viewer: who === "admin" ? "admin_required" : who === "admin-token" ? "forbidden" : "passes",
        projectAdmin:
          who === "admin" ? "admin_required" : who === "admin-token" ? "forbidden" : "passes",
        globalAdmin: who === "admin-token" ? "forbidden" : "passes",
        adminToken: who === "session" ? "forbidden" : "passes",
      };
      for (const [name, want] of Object.entries(expected)) {
        expect(await code(s.actors[name as ActorName]), `${key} as ${name}`).toBe(want);
      }
    }
  });
});

// ---------------------------------------------------------------- Exceptions to the ladder

/** A request with `Idempotency-Key`, as a session (cookie) or with a bearer token; also returns the headers. */
async function keyed(
  t: App,
  who: { cookie: string } | { token: string },
  method: string,
  path: string,
  body: unknown,
  key: string,
) {
  const auth: Record<string, string> =
    "cookie" in who
      ? { Cookie: who.cookie, Origin: TEST_PUBLIC_URL }
      : { Authorization: `Bearer ${who.token}` };
  const res = await t.app.request(`/api/v1${path}`, {
    method,
    headers: { ...auth, "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
    body: (await res.json()) as any,
    replayed: res.headers.get("idempotent-replayed"),
  };
}

const count = (t: App, table: string) =>
  (t.db.$client.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n;

describe("decisions from editor", () => {
  test("status, decision on a set and keeping: editor and higher yes, commenter 403, agent only draft and review", async () => {
    const s = await seed();
    const decide = async (client: Client) => {
      const own = await s.objects();
      // Keeping works on every candidate except the pick (ADR 0020): number 1 becomes the pick, number 2 is kept.
      const candidate = (
        await s.api("POST", `/candidate-sets/${own.candidate_set}/candidates`, {
          candidates: [{ files: s.files }],
        })
      ).body.items[0];
      const results = [];
      for (const status of ["draft", "review", "approved", "rejected"]) {
        results.push(
          await client.request("POST", `/assets/${own.asset}/versions/1/status`, { status }),
        );
      }
      const set = `/candidate-sets/${own.candidate_set}`;
      results.push(
        await client.request("PUT", `${set}/decision`, {
          kind: "picked",
          number: 1,
          makeCurrent: true,
        }),
      );
      results.push(await client.request("PUT", `${set}/decision`, { kind: "none" }));
      results.push(
        await client.request("POST", `${set}/promote`, {
          ids: [candidate.id],
          target: { kind: "new-asset", name: `Kept ${Math.random()}` },
        }),
      );
      return results.map((r) => [r.status, r.body?.error?.code ?? null]);
    };
    const allowed = [
      [200, null],
      [200, null],
      [200, null],
      [200, null],
      [200, null],
      [200, null],
      [201, null],
    ];
    for (const name of ["editor", "projectAdmin", "globalAdmin"] as const) {
      expect(await decide(s.actors[name]), name).toEqual(allowed);
    }
    expect(await decide(s.actors.commenter)).toEqual(allowed.map(() => [403, "insufficient_role"]));
    const agent = await decide(s.actors.agentToken);
    expect(agent.slice(0, 6)).toEqual([
      [200, null],
      [200, null],
      [403, "agent_status_forbidden"],
      [403, "agent_status_forbidden"],
      // Agents never decide on a set (ADR 0020); they set their favorite.
      [403, "agent_decision_forbidden"],
      [403, "agent_decision_forbidden"],
    ]);
  });
});

describe("changing, archiving, creating projects", () => {
  test("change, archive, restore: from project admin via session or admin token, never via token", async () => {
    const s = await seed();
    const calls = (slug: string) =>
      [
        ["PATCH", `/projects/${slug}`, { name: "A new" }],
        ["POST", `/projects/${slug}/archive`, undefined],
        ["POST", `/projects/${slug}/unarchive`, undefined],
      ] as const;
    for (const [method, path, body] of calls(s.a.slug)) {
      const editor = await s.actors.editor.request(method, path, body);
      expect([editor.status, editor.body.error.code], path).toEqual([403, "insufficient_role"]);
      const foreign = await s.actors.adminB.request(method, path, body);
      expect([foreign.status, foreign.body.error.code], path).toEqual([404, "not_found"]);
      for (const name of ["projectAdmin", "globalAdmin", "adminToken"] as const) {
        expect((await s.actors[name].request(method, path, body)).status, `${path} ${name}`).toBe(
          200,
        );
      }
      for (const token of [s.actors.projectAdminToken, s.token(s.humans.globalAdmin.id)]) {
        const res = await token.request(method, path, body);
        expect([res.status, res.body.error.code], path).toEqual([403, "insufficient_role"]);
        expect(res.body.error.details.limitedBy).toBe("token");
      }
    }
  });

  test("slug: project admins change name and description, only global admins the slug", async () => {
    const s = await seed();
    const pia = s.actors.projectAdmin;
    const named = await pia.request("PATCH", `/projects/${s.a.slug}`, {
      name: "New",
      description: "D",
    });
    expect([named.status, named.body.name, named.body.description]).toEqual([200, "New", "D"]);
    const slugged = await pia.request("PATCH", `/projects/${s.a.slug}`, {
      name: "X",
      slug: "anders",
    });
    expect([slugged.status, slugged.body.error.code]).toEqual([403, "admin_required"]);
    expect((await s.api("GET", `/projects/${s.a.id}`)).body).toMatchObject({
      slug: "a",
      name: "New",
    });
    // The same slug as before is a no-op: a form may send the object back.
    const same = await pia.request("PATCH", `/projects/${s.a.slug}`, { name: "New 2", slug: "a" });
    expect([same.status, same.body.slug, same.body.name]).toEqual([200, "a", "New 2"]);
    expect(
      (await s.actors.globalAdmin.request("PATCH", "/projects/a", { slug: "a2" })).body.slug,
    ).toBe("a2");
    expect((await s.api("PATCH", "/projects/a2", { slug: "a3" })).body.slug).toBe("a3");
  });

  test("a slug equal to the ID of a project is taken; an ID wins over a slug", async () => {
    const s = await seed();
    const created = await s.api("POST", "/projects", { name: "X", slug: s.b.id });
    expect([created.status, created.body.error.code]).toEqual([409, "conflict"]);
    const patched = await s.api("PATCH", `/projects/${s.a.slug}`, { slug: s.b.id });
    expect([patched.status, patched.body.error.code]).toEqual([409, "conflict"]);
    // Possible in the past: a project whose slug is the ID of A (inserted directly). A wins everywhere.
    s.db.insert(schema.projects).values({ id: "c-id", slug: s.a.id, name: "C" }).run();
    expect(getProject(s.db, s.a.id).id).toBe(s.a.id);
    expect(owningProjectId(s.db, "project", s.a.id)).toBe(s.a.id);
    // Whoever is only in C hits the same project with the ID of A in `authorize` and in the handler: A, so invisible.
    const cara = s.user("cara", { projects: { "c-id": "project_admin" } });
    const unknown = await cara.request("PATCH", "/projects/does-not-exist", { name: "Y" });
    const res = await cara.request("PATCH", `/projects/${s.a.id}`, { name: "Y" });
    expect([res.status, res.body]).toEqual([404, unknown.body]);
    expect((await s.api("GET", `/projects/${s.a.id}`)).body.name).toBe("A");
  });

  test("POST /projects: global admins and agent tokens without project restriction, no other token (ADR 0020)", async () => {
    const s = await seed();
    for (const name of ["viewer", "projectAdmin", "adminB"] as const) {
      const res = await s.actors[name].request("POST", "/projects", { name: "New" });
      expect([res.status, res.body.error.code], name).toEqual([403, "admin_required"]);
    }
    for (const token of [
      s.actors.editorToken,
      s.actors.projectAdminToken,
      s.actors.agentToken,
      s.token(s.humans.globalAdmin.id),
    ]) {
      const res = await token.request("POST", "/projects", { name: "New" });
      expect([res.status, res.body.error.code]).toEqual([403, "token_not_allowed"]);
    }
    expect(count(s, "projects")).toBe(2);
    const bot = s.agent("unrestricted");
    const byAgent = await s.token(bot.id).request("POST", "/projects", { name: "By the agent" });
    expect([byAgent.status, byAgent.body.role]).toEqual([201, "editor"]);
    expect((await s.actors.globalAdmin.request("POST", "/projects", { name: "New" })).status).toBe(
      201,
    );
    expect((await s.api("POST", "/projects", { name: "New" })).status).toBe(201);
    expect(count(s, "projects")).toBe(5);
  });
});

describe("moving", () => {
  test("project admin of the source and editor in the target; otherwise 403 or 404, and the asset stays", async () => {
    const s = await seed();
    const own = await s.objects();
    const move = (client: Client, project: string) =>
      client.request("POST", `/assets/${own.asset}/move`, { project });
    const where = async () => (await s.api("GET", `/assets/${own.asset}`)).body.projectId;

    // Editor in the source, even if they are editor in the target.
    s.join(s.humans.editor.id, s.b.id, "editor");
    expect((await move(s.actors.editor, s.b.slug)).body.error.code).toBe("insufficient_role");
    // Project admin of the source with too small a role in the target.
    for (const role of ["viewer", "commenter"] as const) {
      s.join(s.humans.projectAdmin.id, s.b.id, role);
      const res = await move(s.actors.projectAdmin, s.b.slug);
      expect([res.status, res.body.error.code], role).toEqual([403, "insufficient_role"]);
    }
    // Target without a role or unknown: the same 404 response.
    removeMember(s.db, s.b.id, s.humans.projectAdmin.id);
    const invisible = await move(s.actors.projectAdmin, s.b.slug);
    const unknown = await move(s.actors.projectAdmin, "does-not-exist");
    expect([invisible.status, invisible.body]).toEqual([
      404,
      { error: { code: "not_found", message: "Project not found" } },
    ]);
    expect(unknown.body).toEqual(invisible.body);
    // A token never, not even a project admin's.
    s.join(s.humans.projectAdmin.id, s.b.id, "editor");
    expect((await move(s.actors.projectAdminToken, s.b.slug)).status).toBe(403);
    expect(await where()).toBe(s.a.id);

    expect((await move(s.actors.projectAdmin, s.b.slug)).status).toBe(200);
    expect(await where()).toBe(s.b.id);
    expect((await move(s.actors.globalAdmin, s.a.slug)).status).toBe(200);
    expect(await where()).toBe(s.a.id);
  });
});

describe("handler places with the project in the body", () => {
  test("POST /assets: from editor; someone else's like unknown; floor rule before validation", async () => {
    const s = await seed();
    const create = (client: Client, project: string) =>
      client.request("POST", "/assets", { project, name: "New" });
    // Viewer and commenter in A who are editors in B: the floor rule lets them through, A does not.
    for (const name of ["viewer", "commenter"] as const) {
      s.join(s.humans[name].id, s.b.id, "editor");
      const res = await create(s.actors[name], s.a.slug);
      expect([res.status, res.body.error.code], name).toEqual([403, "insufficient_role"]);
      expect(res.body.error.details).toEqual({ required: "editor", role: name });
      // Invalid body: 400 for every role.
      expect((await s.actors[name].request("POST", "/assets", {})).status, name).toBe(400);
    }
    expect((await create(s.actors.editor, s.a.slug)).status).toBe(201);
    const foreign = await create(s.actors.editor, s.b.slug);
    const unknown = await create(s.actors.editor, "does-not-exist");
    expect([foreign.status, foreign.body]).toEqual([404, unknown.body]);
    // Editor nowhere: 403 even with an invalid body.
    const nobody = s.user("nils", { projects: { [s.a.id]: "commenter" } });
    for (const body of [{}, { project: s.a.slug, name: "X" }]) {
      const res = await nobody.request("POST", "/assets", body);
      expect([res.status, res.body.error.code]).toEqual([403, "insufficient_role"]);
    }
  });

  test("POST /upload-intents for all three targets: from editor, otherwise no intent; invisible like unknown", async () => {
    const s = await seed();
    const own = await s.objects();
    const c = (await s.api("POST", "/projects", { name: "C" })).body;
    const hidden = (await s.api("POST", "/assets", { project: c.slug, name: "Hidden" })).body;
    const hiddenSet = (await s.api("POST", `/projects/${c.slug}/candidate-sets`, { name: "L" }))
      .body;
    const targets = [
      {
        own: { kind: "asset", project: s.a.slug, name: "New" },
        hidden: { kind: "asset", project: c.slug, name: "New" },
        unknown: { kind: "asset", project: "does-not-exist", name: "New" },
      },
      {
        own: { kind: "version", assetId: own.asset },
        hidden: { kind: "version", assetId: hidden.id },
        unknown: { kind: "version", assetId: "does-not-exist" },
      },
      {
        own: { kind: "candidate", setId: own.candidate_set },
        hidden: { kind: "candidate", setId: hiddenSet.id },
        unknown: { kind: "candidate", setId: "does-not-exist" },
      },
    ];
    const intent = (client: Client, target: unknown) =>
      client.request("POST", "/upload-intents", { target, path: "b.txt" });
    for (const name of ["viewer", "commenter"] as const)
      s.join(s.humans[name].id, s.b.id, "editor");
    for (const target of targets) {
      for (const name of ["viewer", "commenter"] as const) {
        const res = await intent(s.actors[name], target.own);
        expect([res.status, res.body.error.code], `${target.own.kind} ${name}`).toEqual([
          403,
          "insufficient_role",
        ]);
      }
      expect(count(s, "upload_intents"), target.own.kind).toBe(0);
      const invisible = await intent(s.actors.editor, target.hidden);
      const unknown = await intent(s.actors.editor, target.unknown);
      expect([invisible.status, invisible.body], target.own.kind).toEqual([404, unknown.body]);
    }
    for (const target of targets) {
      expect((await intent(s.actors.editor, target.own)).status, target.own.kind).toBe(201);
    }
    expect(count(s, "upload_intents")).toBe(3);
  });

  test("role as the second axis: viewer, commenter, editor at every handler place", async () => {
    const s = await seed();
    const own = await s.objects();
    // All three are editors in B (floor rule met) and project admin of the source there when moving.
    const probes: [
      string,
      (o: Record<string, string>) => [string, string, unknown],
      ProjectRole,
    ][] = [
      ["POST /assets", () => ["POST", "/assets", { project: s.a.slug, name: "New" }], "editor"],
      [
        "Absicht asset",
        () => [
          "POST",
          "/upload-intents",
          { target: { kind: "asset", project: s.a.slug, name: "N" }, path: "b.txt" },
        ],
        "editor",
      ],
      [
        "Absicht version",
        (o) => [
          "POST",
          "/upload-intents",
          { target: { kind: "version", assetId: o.asset }, path: "b.txt" },
        ],
        "editor",
      ],
      [
        "Absicht candidate",
        (o) => [
          "POST",
          "/upload-intents",
          { target: { kind: "candidate", setId: o.candidate_set }, path: "b.txt" },
        ],
        "editor",
      ],
      [
        "move into target A",
        (o) => ["POST", `/assets/${o.moveable}/move`, { project: s.a.slug }],
        "editor",
      ],
      [
        "POST /download-urls",
        (o) => ["POST", "/download-urls", { assetId: o.asset, version: 1, path: "a.txt" }],
        "viewer",
      ],
    ];
    for (const role of ["viewer", "commenter", "editor"] as const) {
      const human = s.user(`h-${role}`, {
        projects: { [s.a.id]: role, [s.b.id]: "project_admin" },
      });
      for (const [label, build, required] of probes) {
        const moveable = (
          await s.api("POST", "/assets", { project: s.b.slug, name: `M ${role} ${label}` })
        ).body.id;
        const res = await human.request(...build({ ...own, moveable }));
        if (atLeast(role, required)) {
          expect(res.status, `${label} as ${role}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
        } else {
          expect([res.status, res.body.error.code], `${label} as ${role}`).toEqual([
            403,
            "insufficient_role",
          ]);
        }
      }
    }
  });
});

describe("repeating with Idempotency-Key checks the role anew", () => {
  test("path route: role lowered 403, membership withdrawn 404", async () => {
    const s = await seed();
    const own = await s.objects();
    const ed = s.humans.editor;
    const send = () =>
      keyed(s, ed, "POST", `/assets/${own.asset}/versions`, { files: s.files }, "k-version");
    expect((await send()).status).toBe(201);
    expect((await send()).replayed).toBe("true");
    s.join(ed.id, s.a.id, "commenter");
    const lowered = await send();
    expect([lowered.status, lowered.body.error.code]).toEqual([403, "insufficient_role"]);
    removeMember(s.db, s.a.id, ed.id);
    expect((await send()).status).toBe(404);
  });

  test("handler routes, editor nowhere anymore: 403 before the stored response", async () => {
    const s = await seed();
    const own = await s.objects();
    const ed = s.humans.editor;
    const asset = () => keyed(s, ed, "POST", "/assets", { project: s.a.slug, name: "New" }, "k-a");
    const intent = () =>
      keyed(
        s,
        ed,
        "POST",
        "/upload-intents",
        { target: { kind: "version", assetId: own.asset }, path: "b.txt" },
        "k-i",
      );
    expect((await asset()).status).toBe(201);
    expect((await intent()).status).toBe(201);
    s.join(ed.id, s.a.id, "viewer");
    for (const res of [await asset(), await intent()]) {
      expect([res.status, res.body.error.code, res.replayed]).toEqual([
        403,
        "insufficient_role",
        null,
      ]);
    }
  });

  test("role lost only in this project: 404 or 403 instead of the stored response, with the role back the response", async () => {
    const s = await seed();
    const ed = s.humans.editor;
    s.join(ed.id, s.b.id, "editor");
    const c = (await s.api("POST", "/projects", { name: "C" })).body;
    const own = await s.objects();
    const moved = await s.objects();
    const sends = {
      asset: () => keyed(s, ed, "POST", "/assets", { project: s.a.slug, name: "New" }, "k-asset"),
      version: () =>
        keyed(
          s,
          ed,
          "POST",
          "/upload-intents",
          { target: { kind: "version", assetId: own.asset }, path: "b.txt" },
          "k-version",
        ),
      candidate: () =>
        keyed(
          s,
          ed,
          "POST",
          "/upload-intents",
          { target: { kind: "candidate", setId: own.candidate_set }, path: "b.txt" },
          "k-candidate",
        ),
      moved: () =>
        keyed(
          s,
          ed,
          "POST",
          "/upload-intents",
          { target: { kind: "version", assetId: moved.asset }, path: "b.txt" },
          "k-moved",
        ),
    };
    for (const [name, send] of Object.entries(sends)) expect((await send()).status, name).toBe(201);
    const totals = () => [count(s, "assets"), count(s, "upload_intents")];
    const before = totals();

    // The asset moves into a project without a role: the intent there no longer repeats.
    await s.api("POST", `/assets/${moved.asset}/move`, { project: c.slug });
    const gone = await sends.moved();
    expect([gone.status, gone.body.error.code]).toEqual([404, "not_found"]);

    s.join(ed.id, s.a.id, "commenter");
    for (const name of ["asset", "version", "candidate"] as const) {
      const res = await sends[name]();
      expect([res.status, res.body.error.code, res.replayed], `${name} with commenter`).toEqual([
        403,
        "insufficient_role",
        null,
      ]);
    }
    removeMember(s.db, s.a.id, ed.id);
    for (const name of ["asset", "version", "candidate"] as const) {
      const res = await sends[name]();
      expect([res.status, res.body.error.code], `${name} without membership`).toEqual([
        404,
        "not_found",
      ]);
    }
    expect(totals()).toEqual(before);

    s.join(ed.id, s.a.id, "editor");
    for (const name of ["asset", "version", "candidate"] as const) {
      const res = await sends[name]();
      expect([res.status, res.replayed], name).toEqual([201, "true"]);
    }
    expect(totals()).toEqual(before);
  });
});

describe("moderation per project", () => {
  async function thread() {
    const s = await seed();
    const own = await s.objects();
    const comment = async (client: Client, body: string, parentId?: string) =>
      (await client.request("POST", `/assets/${own.asset}/comments`, { body, parentId })).body;
    return { ...s, own, comment };
  }

  test("a project admin moderates in their own project; editors, other projects' admins and tokens do not", async () => {
    const s = await thread();
    const foreign = await s.comment(s.actors.commenter, "Von Conny");
    const path = `/comments/${foreign.id}`;
    // Editor: someone else's is someone else's.
    expect((await s.actors.editor.request("PATCH", path, { body: "X" })).body.error.code).toBe(
      "forbidden",
    );
    expect((await s.actors.editor.request("DELETE", path)).body.error.code).toBe("forbidden");
    // Project admin only in B: invisible.
    expect((await s.actors.adminB.request("DELETE", path)).status).toBe(404);
    // A project admin's token never moderates.
    expect(
      (await s.actors.projectAdminToken.request("PATCH", path, { body: "X" })).body.error.code,
    ).toBe("forbidden");
    // Whoever is project admin in B and editor in A does not moderate in A.
    const mixed = s.user("mia", { projects: { [s.a.id]: "editor", [s.b.id]: "project_admin" } });
    expect((await mixed.request("DELETE", path)).body.error.code).toBe("forbidden");

    expect((await s.actors.projectAdmin.request("PATCH", path, { body: "Moderated" })).status).toBe(
      200,
    );
    expect((await s.actors.projectAdmin.request("DELETE", path)).status).toBe(204);
    for (const name of ["globalAdmin", "adminToken"] as const) {
      const other = await s.comment(s.actors.commenter, `For ${name}`);
      expect(
        (await s.actors[name].request("PATCH", `/comments/${other.id}`, { body: "M" })).status,
      ).toBe(200);
      expect((await s.actors[name].request("DELETE", `/comments/${other.id}`)).status, name).toBe(
        204,
      );
    }
  });

  test("a root with replies by others is deleted only by a moderator", async () => {
    const s = await thread();
    const root = await s.comment(s.actors.editor, "Root");
    await s.comment(s.actors.commenter, "Reply", root.id);
    const denied = await s.actors.editor.request("DELETE", `/comments/${root.id}`);
    expect([denied.status, denied.body.error.code]).toEqual([409, "conflict"]);
    expect((await s.actors.projectAdmin.request("DELETE", `/comments/${root.id}`)).status).toBe(
      204,
    );
  });

  test("own comment after losing the commenter role: readable but no longer changeable; any commenter may resolve", async () => {
    const s = await thread();
    const mine = await s.comment(s.actors.commenter, "Mine");
    s.join(s.humans.commenter.id, s.a.id, "viewer");
    expect((await s.actors.commenter.request("GET", `/comments/${mine.id}`)).status).toBe(200);
    for (const [method, body] of [
      ["PATCH", { body: "X" }],
      ["DELETE", undefined],
    ] as const) {
      const res = await s.actors.commenter.request(method, `/comments/${mine.id}`, body);
      expect([res.status, res.body.error.code], method).toEqual([403, "insufficient_role"]);
    }
    // Resolving and reopening: any commenter on any thread (F-51).
    const other = s.user("kim", { projects: { [s.a.id]: "commenter" } });
    expect((await s.actors.editor.request("POST", `/comments/${mine.id}/resolve`, {})).status).toBe(
      200,
    );
    expect((await other.request("POST", `/comments/${mine.id}/reopen`, {})).status).toBe(200);
  });
});

describe("error texts", () => {
  test("the OpenAPI description names insufficient_role and the invisible, the MCP hints the new cases", async () => {
    const { api } = testApp();
    const doc = JSON.stringify((await api("GET", "/openapi.json")).body);
    expect(doc).toContain("insufficient_role");
    expect(doc).toContain("in a project the actor may not see");
    expect(HINTS.insufficient_role).toContain("required");
    // Creating projects works with an agent token for all projects (ADR 0020); the hint says with which one.
    expect(HINTS.token_not_allowed).toContain("create_project");
    expect(HINTS.token_not_allowed).toContain("agent token without a project list");
    expect(HINTS.slug_taken).toContain("error.details.project");
  });
});
