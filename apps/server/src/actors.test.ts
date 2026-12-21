// Actor, role and permission per request (ADR 0016): building the actor for every kind, `roleOf`, `can`, `canAnywhere`
// and `assertRole`, plus the role ladder and role changes via real requests.
import { createHash } from "node:crypto";
import {
  AGENT_TOKEN_SCOPES,
  PROJECT_ROLES,
  type ProjectRole,
  TOKEN_SCOPES,
  type TokenScope,
} from "@kiste/core";
import { createProject, getUser, removeMember, verifyApiToken } from "@kiste/core/db";
import { describe, expect, test } from "vitest";
import { assertRole, can, canAnywhere, roleOf } from "./access.ts";
import { type Actor, bearerActor, sessionActor, tokenActor, tokenReach } from "./auth.ts";
import { TEST_TOKEN, testApp } from "./testing.ts";

describe("tokenReach: token projects intersected with the human's visibility", () => {
  test.each([
    // stored, visibility, result
    [[], null, null],
    [[], ["a", "b"], ["a", "b"]],
    [[], [], []],
    [["a"], null, ["a"]],
    [["a"], ["a", "b"], ["a"]],
    [["a", "c"], ["a", "b"], ["a"]],
    // Token on A, human only in B: nothing, never "all".
    [["a"], ["b"], []],
    [["a"], [], []],
  ] as [string[], string[] | null, string[] | null][])(
    "stored %j, visibility %j → %j",
    (stored, visibility, expected) => {
      const result = tokenReach(stored, visibility);
      expect(result).toEqual(expected);
      if (expected !== null) expect(result).not.toBeNull();
    },
  );
});

/** Two projects A and B (a third C without members) and helpers to build actors as in the request. */
async function setup() {
  const t = testApp();
  const a = (await t.api("POST", "/projects", { name: "A" })).body;
  const b = (await t.api("POST", "/projects", { name: "B" })).body;
  const c = (await t.api("POST", "/projects", { name: "C" })).body;
  const session = (id: string) => sessionActor(t.db, getUser(t.db, id));
  const tokenOf = (id: string, options: { scopes?: TokenScope[]; projects?: string[] } = {}) => {
    const { token } = t.token(id, options);
    const found = verifyApiToken(t.db, token);
    if (!found) throw new Error("token invalid");
    return tokenActor(t.db, found);
  };
  return { ...t, a, b, c, session, tokenOf };
}

/** The effective rights of an actor in a project as a list of scopes. */
const scopesIn = (actor: Actor, projectId: string) =>
  TOKEN_SCOPES.filter((scope) => can(actor, scope, projectId));

describe("building actors according to the table", () => {
  test("admin token: all projects, project admin everywhere, no ceiling, without a query", async () => {
    const { db, a } = await setup();
    const actor = bearerActor(db, createHash("sha256").update(TEST_TOKEN).digest(), TEST_TOKEN);
    expect(actor).toMatchObject({
      kind: "admin",
      isAdmin: true,
      projectIds: null,
      roles: null,
      fixedRole: "project_admin",
      ceiling: null,
    });
    if (!actor) throw new Error("no actor");
    expect(roleOf(actor, a.id)).toBe("project_admin");
    expect(scopesIn(actor, a.id)).toEqual(TOKEN_SCOPES);
    expect(() => assertRole(actor, a.id, "project_admin")).not.toThrow();
  });

  test("session of a global admin: all projects as project admin, without querying the memberships", async () => {
    const { user, session, a, c } = await setup();
    const robin = user("robin", { isAdmin: true, projects: { [a.slug]: "viewer" } });
    const actor = session(robin.id);
    expect(actor).toMatchObject({
      kind: "session",
      isAdmin: true,
      projectIds: null,
      roles: null,
      fixedRole: "project_admin",
      ceiling: null,
    });
    // The membership as viewer does not count as long as they are admin.
    expect(roleOf(actor, a.id)).toBe("project_admin");
    expect(roleOf(actor, c.id)).toBe("project_admin");
    expect(scopesIn(actor, c.id)).toEqual(TOKEN_SCOPES);
    expect(() => assertRole(actor, a.id, "project_admin")).not.toThrow();
  });

  test("session of a human with two memberships and without", async () => {
    const { user, session, a, b, c } = await setup();
    const anna = session(user("anna", { projects: { [a.slug]: "editor", [b.slug]: "viewer" } }).id);
    expect(anna).toMatchObject({ isAdmin: false, fixedRole: null, ceiling: null });
    expect([...(anna.projectIds ?? [])].sort()).toEqual([a.id, b.id].sort());
    expect(roleOf(anna, a.id)).toBe("editor");
    expect(roleOf(anna, b.id)).toBe("viewer");
    expect(roleOf(anna, c.id)).toBeUndefined();

    const ben = session(user("ben").id);
    expect(ben.projectIds).toEqual([]);
    expect(roleOf(ben, a.id)).toBeUndefined();
    for (const scope of TOKEN_SCOPES) expect(canAnywhere(ben, scope)).toBe(false);
  });

  test("token of a human: token projects intersected with the memberships; empty = all of theirs", async () => {
    const { user, tokenOf, a, b, c } = await setup();
    const anna = user("anna", { projects: { [a.slug]: "editor", [b.slug]: "commenter" } });
    const all = tokenOf(anna.id);
    expect(all).toMatchObject({
      kind: "token",
      isAdmin: false,
      fixedRole: null,
      ceiling: "editor",
    });
    expect([...(all.projectIds ?? [])].sort()).toEqual([a.id, b.id].sort());
    expect(roleOf(all, c.id)).toBeUndefined();

    expect(tokenOf(anna.id, { projects: [a.id, c.id] }).projectIds).toEqual([a.id]);
    // Token on C, human not in C: nothing, not "all".
    const onlyC = tokenOf(anna.id, { projects: [c.id] });
    expect(onlyC.projectIds).toEqual([]);
    expect(onlyC.projectIds).not.toBeNull();
  });

  test("token with an explicit list [A], the human is only in B: projectIds is [], not null", async () => {
    const { user, tokenOf, a, b } = await setup();
    const anna = user("anna", { projects: { [b.slug]: "editor" } });
    const actor = tokenOf(anna.id, { projects: [a.id] });
    expect(actor.projectIds).toEqual([]);
    expect(roleOf(actor, a.id)).toBeUndefined();
    expect(roleOf(actor, b.id)).toBeUndefined();
    for (const scope of TOKEN_SCOPES) expect(canAnywhere(actor, scope)).toBe(false);
  });

  test("token of a global admin: all projects (or their token projects), at most editor", async () => {
    const { user, tokenOf, a, b } = await setup();
    const robin = user("robin", { isAdmin: true });
    const all = tokenOf(robin.id);
    expect(all).toMatchObject({
      isAdmin: false,
      projectIds: null,
      fixedRole: "project_admin",
      ceiling: "editor",
    });
    expect(roleOf(all, a.id)).toBe("editor");
    const onlyA = tokenOf(robin.id, { projects: [a.id] });
    expect(onlyA.projectIds).toEqual([a.id]);
    expect(roleOf(onlyA, b.id)).toBeUndefined();
  });

  test("token of an agent: empty = all, including a project created after building; editor", async () => {
    const { agent, tokenOf, db, a, b } = await setup();
    const bot = agent("comfy-bot");
    const all = tokenOf(bot.id);
    expect(all).toMatchObject({
      projectIds: null,
      roles: null,
      fixedRole: "editor",
      ceiling: "editor",
    });
    const later = createProject(db, { name: "Later" });
    expect(roleOf(all, later.id)).toBe("editor");
    // An agent token never has `verdict` (issue #35).
    expect(scopesIn(all, later.id)).toEqual(AGENT_TOKEN_SCOPES);

    const onlyA = tokenOf(bot.id, { projects: [a.id] });
    expect(onlyA.projectIds).toEqual([a.id]);
    expect(roleOf(onlyA, b.id)).toBeUndefined();
    // The scope narrows further.
    const read = tokenOf(bot.id, { scopes: ["read"] });
    expect(scopesIn(read, a.id)).toEqual(["read"]);
    expect(canAnywhere(read, "write")).toBe(false);
    expect(canAnywhere(read, "read")).toBe(true);
  });

  test("session of an agent: no reach, no admin (fail closed)", async () => {
    const { user, session, a } = await setup();
    const actor = session(user("comfy-bot", { kind: "agent" }).id);
    expect(actor).toMatchObject({ isAdmin: false, projectIds: [], fixedRole: null });
    expect(roleOf(actor, a.id)).toBeUndefined();
    for (const scope of TOKEN_SCOPES) expect(canAnywhere(actor, scope)).toBe(false);
  });
});

describe("roleOf, can, canAnywhere for every role, with ceiling", () => {
  /** What a role may do, without a ceiling. */
  const ALLOWED: Record<ProjectRole, TokenScope[]> = {
    viewer: ["read"],
    commenter: ["read", "comment"],
    editor: ["read", "write", "comment", "verdict"],
    project_admin: ["read", "write", "comment", "verdict"],
  };

  test.each(PROJECT_ROLES)("member as %s: session and token", async (role) => {
    const { user, session, tokenOf, a, b } = await setup();
    const anna = user("anna", { projects: { [a.slug]: role } });
    const viaSession = session(anna.id);
    const viaToken = tokenOf(anna.id);
    expect(roleOf(viaSession, a.id)).toBe(role);
    // The token acts at most as editor.
    expect(roleOf(viaToken, a.id)).toBe(role === "project_admin" ? "editor" : role);
    for (const actor of [viaSession, viaToken]) {
      expect(scopesIn(actor, a.id).sort()).toEqual([...ALLOWED[role]].sort());
      expect(scopesIn(actor, b.id)).toEqual([]);
      for (const scope of TOKEN_SCOPES) {
        expect(canAnywhere(actor, scope), `${actor.kind} ${scope}`).toBe(
          ALLOWED[role].includes(scope),
        );
      }
    }
    // A token with only `read` may only read, even as editor.
    const readOnly = tokenOf(anna.id, { scopes: ["read"] });
    expect(scopesIn(readOnly, a.id)).toEqual(["read"]);
  });

  test("token of a project admin and of a global admin: project admin only via session, the message names the ceiling", async () => {
    const { user, session, tokenOf, a } = await setup();
    const anna = user("anna", { projects: { [a.slug]: "project_admin" } });
    const robin = user("robin", { isAdmin: true });
    expect(() => assertRole(session(anna.id), a.id, "project_admin")).not.toThrow();
    for (const actor of [tokenOf(anna.id), tokenOf(robin.id)]) {
      expect(roleOf(actor, a.id)).toBe("editor");
      expect(() => assertRole(actor, a.id, "editor")).not.toThrow();
      let error: unknown;
      try {
        assertRole(actor, a.id, "project_admin");
      } catch (err) {
        error = err;
      }
      expect(error).toMatchObject({
        status: 403,
        code: "insufficient_role",
        details: { required: "project_admin", role: "editor", limitedBy: "token" },
      });
      expect((error as Error).message).toContain("An API token acts at most as editor");
    }
    // A viewer who lacks the role itself: without `limitedBy`.
    const ben = user("ben", { projects: { [a.slug]: "viewer" } });
    expect(() => assertRole(tokenOf(ben.id), a.id, "editor")).toThrow(
      expect.objectContaining({ details: { required: "editor", role: "viewer" } }),
    );
  });

  test("canAnywhere with projectIds === null: the fixed role after the ceiling suffices, even without a project", () => {
    const t = testApp();
    const bot = t.agent("comfy-bot");
    const found = verifyApiToken(t.db, t.token(bot.id).token);
    if (!found) throw new Error("token invalid");
    const actor = tokenActor(t.db, found);
    for (const scope of TOKEN_SCOPES) {
      expect(canAnywhere(actor, scope)).toBe(scope !== "verdict");
    }
    const robin = t.user("robin", { isAdmin: true });
    const admin = sessionActor(t.db, getUser(t.db, robin.id));
    for (const scope of TOKEN_SCOPES) expect(canAnywhere(admin, scope)).toBe(true);
  });
});

/**
 * Project A with the asset Anchor (one version), humans as viewer, commenter and editor in A, each with a session and
 * a personal token (all scopes).
 */
async function ladder() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "A" });
  const sha = await t.upload("hello", "text/plain");
  const files = [{ path: "a.txt", sha256: sha, role: "main" }];
  const anchor = (
    await t.api("POST", "/assets", { project: "a", name: "Anchor", version: { files } })
  ).body;
  const clients = (handle: string, role: ProjectRole) => {
    const session = t.user(handle, { projects: { a: role } });
    return { id: session.id, session, token: t.token(session.id) };
  };
  return {
    ...t,
    anchor,
    viewer: clients("vera", "viewer"),
    commenter: clients("kim", "commenter"),
    editor: clients("ed", "editor"),
  };
}

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
type Client = { request: (method: string, path: string, body?: unknown) => Promise<any> };

describe("role ladder across the routes (minimum role of the scopes)", () => {
  const read = (c: Client, id: string) => c.request("GET", `/assets/${id}`);
  const comment = (c: Client, id: string) =>
    c.request("POST", `/assets/${id}/comments`, { body: "Hello" });
  const rename = (c: Client, id: string) => c.request("PATCH", `/assets/${id}`, { name: "New" });
  const status = (c: Client, id: string) =>
    c.request("POST", `/assets/${id}/versions/1/status`, { status: "review" });

  // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
  const denied = (res: { status: number; body: any }, required: ProjectRole, role: ProjectRole) => {
    expect([res.status, res.body.error.code]).toEqual([403, "insufficient_role"]);
    expect(res.body.error.details).toEqual({ required, role });
  };

  test.each(["session", "token"] as const)("per %s", async (via) => {
    const t = await ladder();
    const id = t.anchor.id;
    const viewer = t.viewer[via];
    const commenter = t.commenter[via];
    const editor = t.editor[via];

    expect((await read(viewer, id)).status).toBe(200);
    denied(await comment(viewer, id), "commenter", "viewer");
    denied(await rename(viewer, id), "editor", "viewer");
    denied(await status(viewer, id), "editor", "viewer");

    expect((await read(commenter, id)).status).toBe(200);
    expect((await comment(commenter, id)).status).toBe(201);
    denied(await rename(commenter, id), "editor", "commenter");
    denied(await status(commenter, id), "editor", "commenter");

    // No side effect below insufficient_role: name, status and comments as before.
    const asset = (await t.api("GET", `/assets/${id}`)).body;
    expect(asset.name).toBe("Anchor");
    expect((await t.api("GET", `/assets/${id}/versions/1`)).body.status).toBe("draft");
    expect((await t.api("GET", `/assets/${id}/comments`)).body.items).toHaveLength(1);

    expect((await comment(editor, id)).status).toBe(201);
    expect((await rename(editor, id)).status).toBe(200);
    expect((await status(editor, id)).status).toBe(200);
  });
});

describe("role changes apply with the next request (no cache)", () => {
  test("role withdrawn: 404, session and token stay valid; reset, it works again", async () => {
    const t = await ladder();
    const projectId = t.anchor.projectId;
    const { session, token } = t.editor;
    for (const client of [session, token]) {
      expect((await client.request("GET", `/assets/${t.anchor.id}`)).status).toBe(200);
    }
    removeMember(t.db, projectId, t.editor.id);
    const unknown = await t.api("GET", "/assets/does-not-exist");
    for (const client of [session, token]) {
      const res = await client.request("GET", `/assets/${t.anchor.id}`);
      expect([res.status, res.body]).toEqual([404, unknown.body]);
      expect((await client.request("GET", "/auth/me")).status).toBe(200);
      expect((await client.request("GET", "/projects")).body.items).toEqual([]);
    }
    t.join(t.editor.id, projectId, "editor");
    for (const client of [session, token]) {
      expect((await client.request("GET", `/assets/${t.anchor.id}`)).status).toBe(200);
    }
  });

  test("role lowered: editor becomes commenter, writing 403 insufficient_role, commenting works", async () => {
    const t = await ladder();
    const { session, token } = t.editor;
    t.join(t.editor.id, t.anchor.projectId, "commenter");
    for (const client of [session, token]) {
      const res = await client.request("PATCH", `/assets/${t.anchor.id}`, { name: "New" });
      expect([res.status, res.body.error.code]).toEqual([403, "insufficient_role"]);
      const written = await client.request("POST", `/assets/${t.anchor.id}/comments`, {
        body: "Hello",
      });
      expect(written.status).toBe(201);
    }
  });

  test("global admin demoted: session and token only have their memberships (without: nothing)", async () => {
    const t = await ladder();
    await t.api("POST", "/projects", { name: "B" });
    const robin = t.user("robin", { isAdmin: true, projects: { a: "viewer" } });
    const max = t.user("max", { isAdmin: true });
    const clients = [robin, t.token(robin.id), max, t.token(max.id)];
    const slugs = async (client: Client) =>
      (await client.request("GET", "/projects")).body.items.map((p: { slug: string }) => p.slug);
    for (const client of clients) expect(await slugs(client)).toEqual(["a", "b"]);

    t.db.$client.prepare("UPDATE users SET is_admin = 0").run();
    for (const client of clients.slice(0, 2)) {
      expect(await slugs(client)).toEqual(["a"]);
      const res = await client.request("PATCH", `/assets/${t.anchor.id}`, { name: "New" });
      expect([res.status, res.body.error.code]).toEqual([403, "insufficient_role"]);
    }
    for (const client of clients.slice(2)) {
      expect(await slugs(client)).toEqual([]);
      expect((await client.request("GET", `/assets/${t.anchor.id}`)).status).toBe(404);
    }
  });
});
