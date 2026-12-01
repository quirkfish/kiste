// Members API (F-72, ADR 0016): who may use the four routes, tokens never, whom a project admin can add, the
// protection of the last project admin and the immediate effect of a changed role.
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

type T = ReturnType<typeof testApp>;
type Client = {
  // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
  request: (method: string, path: string, body?: unknown) => Promise<any>;
};

const code = (res: { body?: { error?: { code: string } } }) => res.body?.error?.code;

/** The memberships of all projects, for "nothing has changed". */
const rows = (t: T) =>
  JSON.stringify(
    t.db.$client
      .prepare("SELECT * FROM project_members ORDER BY project_id, user_id")
      .all() as unknown[],
  );

/** Role of `userId` in `GET …/members`, `undefined` without membership. */
async function roleIn(t: T, project: string, userId: string) {
  const { body } = await t.api("GET", `/projects/${project}/members`);
  return body.items.find((m: { user: { id: string } }) => m.user.id === userId)?.role;
}

async function seed() {
  const t = testApp();
  const a = (await t.api("POST", "/projects", { name: "A" })).body;
  const b = (await t.api("POST", "/projects", { name: "B" })).body;
  // C: a second project of the project admin pia, through which she sees other humans in `GET /users`.
  const c = (await t.api("POST", "/projects", { name: "C" })).body;
  const humans = {
    none: t.user("nora"),
    viewer: t.user("vera", { projects: { [a.id]: "viewer" } }),
    commenter: t.user("conny", { projects: { [a.id]: "commenter" } }),
    editor: t.user("ed", { projects: { [a.id]: "editor" } }),
    projectAdmin: t.user("pia", { projects: { [a.id]: "project_admin", [c.id]: "viewer" } }),
    adminB: t.user("bea", { projects: { [b.id]: "project_admin" } }),
    globalAdmin: t.user("robin", { isAdmin: true }),
  };
  /** A human pia sees via C who is not yet a member in A. */
  const colleague = (handle: string) => t.user(handle, { projects: { [c.id]: "editor" } });
  return { ...t, a, b, c, humans, colleague, adminToken: { request: t.api } as Client };
}

describe("who may use the routes", () => {
  test("global admin, admin token and project admin may use all four routes", async () => {
    const s = await seed();
    for (const [name, client] of [
      ["globalAdmin", s.humans.globalAdmin],
      ["adminToken", s.adminToken],
      ["projectAdmin", s.humans.projectAdmin],
    ] as const) {
      const target = s.colleague(`new-${name.toLowerCase()}`);
      const base = `/projects/${s.a.slug}/members`;
      const list = await client.request("GET", base);
      expect([list.status, Array.isArray(list.body.items)], name).toEqual([200, true]);
      const added = await client.request("POST", base, { userId: target.id, role: "viewer" });
      expect([added.status, added.body.role, added.body.user.id], name).toEqual([
        201,
        "viewer",
        target.id,
      ]);
      const changed = await client.request("PATCH", `${base}/${target.id}`, { role: "editor" });
      expect([changed.status, changed.body.role], name).toEqual([200, "editor"]);
      const removed = await client.request("DELETE", `${base}/${target.id}`);
      expect([removed.status, removed.body], name).toEqual([204, undefined]);
      expect(await roleIn(s, s.a.id, target.id), name).toBeUndefined();
    }
  });

  test("viewer, commenter, editor 403 insufficient_role; without a role and another project's admin 404 like unknown", async () => {
    const s = await seed();
    const target = s.colleague("tom");
    s.join(target, s.a.id, "viewer");
    const requests = (project: string) =>
      [
        ["GET", `/projects/${project}/members`, undefined],
        ["POST", `/projects/${project}/members`, { userId: s.humans.none.id, role: "viewer" }],
        ["PATCH", `/projects/${project}/members/${target.id}`, { role: "editor" }],
        ["DELETE", `/projects/${project}/members/${target.id}`, undefined],
      ] as const;
    const before = rows(s);
    for (const name of ["viewer", "commenter", "editor"] as const) {
      for (const [method, path, body] of requests(s.a.slug)) {
        const res = await s.humans[name].request(method, path, body);
        expect([res.status, code(res)], `${method} ${path} as ${name}`).toEqual([
          403,
          "insufficient_role",
        ]);
        expect(res.body.error.details.required).toBe("project_admin");
      }
    }
    for (const name of ["none", "adminB"] as const) {
      const unknown = requests("does-not-exist");
      for (const [i, [method, path, body]] of requests(s.a.slug).entries()) {
        const res = await s.humans[name].request(method, path, body);
        const [um, up, ub] = unknown[i] ?? [];
        const other = await s.humans[name].request(um as string, up as string, ub);
        expect([res.status, res.body], `${method} ${path} as ${name}`).toEqual([404, other.body]);
        expect(res.body.error.message).toBe("Project not found");
      }
    }
    expect(rows(s)).toBe(before);
  });

  test("every API token 403 token_not_allowed on all four routes, without a change", async () => {
    const s = await seed();
    const target = s.colleague("tom");
    s.join(target, s.a.id, "viewer");
    const bot = s.agent("comfy-bot");
    const tokens = {
      projectAdmin: s.token(s.humans.projectAdmin.id),
      globalAdmin: s.token(s.humans.globalAdmin.id),
      editor: s.token(s.humans.editor.id),
      readOnly: s.token(s.humans.projectAdmin.id, { scopes: ["read"] }),
      agent: s.token(bot.id),
    };
    const before = rows(s);
    for (const [name, client] of Object.entries(tokens)) {
      for (const [method, path, body] of [
        ["GET", `/projects/${s.a.slug}/members`, undefined],
        ["POST", `/projects/${s.a.slug}/members`, { userId: s.humans.none.id, role: "viewer" }],
        ["PATCH", `/projects/${s.a.slug}/members/${target.id}`, { role: "project_admin" }],
        ["DELETE", `/projects/${s.a.slug}/members/${target.id}`, undefined],
      ] as const) {
        const res = await client.request(method, path, body);
        expect([res.status, code(res)], `${method} ${path} with token ${name}`).toEqual([
          403,
          "token_not_allowed",
        ]);
      }
    }
    expect(rows(s)).toBe(before);
  });
});

describe("POST: add", () => {
  test("creates, GET shows it; twice 409; agent 422; unknown, invisible and disabled the same 404", async () => {
    const s = await seed();
    const tom = s.colleague("tom");
    const base = `/projects/${s.a.slug}/members`;
    const pia = s.humans.projectAdmin;

    const added = await pia.request("POST", base, { userId: tom.id, role: "commenter" });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      user: { id: tom.id, handle: "tom", name: "tom", kind: "human" },
      role: "commenter",
      disabledAt: null,
    });
    expect(Object.keys(added.body).sort()).toEqual(["createdAt", "disabledAt", "role", "user"]);
    const listed = (await pia.request("GET", base)).body.items;
    expect(listed.map((m: { user: { handle: string } }) => m.user.handle)).toEqual([
      "conny",
      "ed",
      "pia",
      "tom",
      "vera",
    ]);
    expect(listed.find((m: { user: { id: string } }) => m.user.id === tom.id)).toEqual(added.body);

    const again = await pia.request("POST", base, { userId: tom.id, role: "editor" });
    expect([again.status, code(again)]).toEqual([409, "already_member"]);
    expect(await roleIn(s, s.a.id, tom.id)).toBe("commenter");

    const bot = s.agent("comfy-bot");
    for (const client of [pia, s.humans.globalAdmin]) {
      const agent = await client.request("POST", base, { userId: bot.id, role: "editor" });
      expect([agent.status, code(agent)]).toEqual([422, "invalid"]);
    }

    // Disabled: member in C (so actually visible to pia), but not active.
    const gone = s.colleague("gone");
    expect((await s.api("POST", `/accounts/${gone.id}/disable`)).status).toBe(200);
    const stranger = s.user("zed");
    const before = rows(s);
    const notFound = { error: { code: "not_found", message: "User not found" } };
    for (const userId of ["does-not-exist", stranger.id, gone.id]) {
      const res = await pia.request("POST", base, { userId, role: "viewer" });
      expect([res.status, res.body], `pia: ${userId}`).toEqual([404, notFound]);
    }
    for (const userId of ["does-not-exist", gone.id]) {
      const res = await s.humans.globalAdmin.request("POST", base, { userId, role: "viewer" });
      expect([res.status, res.body], `Admin: ${userId}`).toEqual([404, notFound]);
    }
    expect(rows(s)).toBe(before);
    // GET shows the disabled member with `disabledAt`.
    s.join(gone, s.a.id, "viewer");
    const member = (await pia.request("GET", base)).body.items.find(
      (m: { user: { id: string } }) => m.user.id === gone.id,
    );
    expect(typeof member.disabledAt).toBe("string");
  });

  test("a project admin only adds whom they see in GET /users; a global admin any active human", async () => {
    const s = await seed();
    const pia = s.humans.projectAdmin;
    const tom = s.colleague("tom");
    const zed = s.user("zed");
    const seen = (await pia.request("GET", "/users")).body.items.map(
      (u: { handle: string }) => u.handle,
    );
    expect(seen).toContain("tom");
    expect(seen).not.toContain("zed");

    const base = `/projects/${s.a.slug}/members`;
    expect((await pia.request("POST", base, { userId: tom.id, role: "editor" })).status).toBe(201);
    const hidden = await pia.request("POST", base, { userId: zed.id, role: "editor" });
    expect([hidden.status, hidden.body.error.message]).toEqual([404, "User not found"]);
    const byAdmin = await s.humans.globalAdmin.request("POST", base, {
      userId: zed.id,
      role: "project_admin",
    });
    expect([byAdmin.status, byAdmin.body.role]).toEqual([201, "project_admin"]);
    // A project admin assigns any role up to project admin.
    const ann = s.colleague("ann");
    const res = await pia.request("POST", base, { userId: ann.id, role: "project_admin" });
    expect([res.status, res.body.role]).toEqual([201, "project_admin"]);
  });
});

describe("PATCH: change role", () => {
  test("changes; unknown role and fields 400; non-member 404; the same role 200 without a change", async () => {
    const s = await seed();
    const pia = s.humans.projectAdmin;
    const ed = s.humans.editor;
    const path = `/projects/${s.a.slug}/members/${ed.id}`;

    const changed = await pia.request("PATCH", path, { role: "commenter" });
    expect([changed.status, changed.body.role, changed.body.user.id]).toEqual([
      200,
      "commenter",
      ed.id,
    ]);
    expect(await roleIn(s, s.a.id, ed.id)).toBe("commenter");

    const before = rows(s);
    for (const body of [
      { role: "owner" },
      { role: "editor", userId: ed.id },
      { role: "editor", extra: 1 },
      {},
    ]) {
      const res = await pia.request("PATCH", path, body);
      expect([res.status, code(res)], JSON.stringify(body)).toEqual([400, "validation_failed"]);
    }
    for (const userId of [s.humans.none.id, "does-not-exist"]) {
      const res = await pia.request("PATCH", `/projects/${s.a.slug}/members/${userId}`, {
        role: "editor",
      });
      expect([res.status, res.body.error.message]).toEqual([404, "Member not found"]);
    }
    const same = await pia.request("PATCH", path, { role: "commenter" });
    expect([same.status, same.body.role]).toEqual([200, "commenter"]);
    expect(rows(s)).toBe(before);
  });

  test("PATCH and DELETE also work on disabled ones", async () => {
    const s = await seed();
    const tom = s.colleague("tom");
    s.join(tom, s.a.id, "project_admin");
    expect((await s.api("POST", `/accounts/${tom.id}/disable`)).status).toBe(200);
    const path = `/projects/${s.a.slug}/members/${tom.id}`;
    const changed = await s.humans.projectAdmin.request("PATCH", path, { role: "viewer" });
    expect([changed.status, changed.body.role]).toEqual([200, "viewer"]);
    expect(typeof changed.body.disabledAt).toBe("string");
    expect((await s.humans.projectAdmin.request("DELETE", path)).status).toBe(204);
    expect(await roleIn(s, s.a.id, tom.id)).toBeUndefined();
  });
});

describe("the last project admin", () => {
  test("neither demote nor remove, not even as global admin; with a second one both work", async () => {
    const s = await seed();
    const pia = s.humans.projectAdmin;
    const path = `/projects/${s.a.slug}/members/${pia.id}`;
    const before = rows(s);
    for (const client of [pia, s.humans.globalAdmin, s.adminToken]) {
      const patched = await client.request("PATCH", path, { role: "editor" });
      expect([patched.status, code(patched)]).toEqual([409, "last_project_admin"]);
      const deleted = await client.request("DELETE", path);
      expect([deleted.status, code(deleted)]).toEqual([409, "last_project_admin"]);
    }
    expect(rows(s)).toBe(before);

    // A disabled second project admin does not count.
    const old = s.colleague("old");
    s.join(old, s.a.id, "project_admin");
    expect((await s.api("POST", `/accounts/${old.id}/disable`)).status).toBe(200);
    expect(code(await pia.request("DELETE", path))).toBe("last_project_admin");
    expect((await pia.request("DELETE", `/projects/${s.a.slug}/members/${old.id}`)).status).toBe(
      204,
    );

    // With a second active one: the project admin demotes themselves, afterwards the second is the last.
    const pat = s.colleague("pat");
    s.join(pat, s.a.id, "project_admin");
    const self = await pia.request("PATCH", path, { role: "editor" });
    expect([self.status, self.body.role]).toEqual([200, "editor"]);
    expect(code(await pia.request("GET", `/projects/${s.a.slug}/members`))).toBe(
      "insufficient_role",
    );
    const patPath = `/projects/${s.a.slug}/members/${pat.id}`;
    expect(code(await pat.request("DELETE", patPath))).toBe("last_project_admin");
    expect((await pat.request("PATCH", path, { role: "project_admin" })).status).toBe(200);
    // Two again: removing works, themselves too.
    expect((await pat.request("DELETE", patPath)).status).toBe(204);
    expect(await roleIn(s, s.a.id, pat.id)).toBeUndefined();
    expect(await roleIn(s, s.a.id, pia.id)).toBe("project_admin");
  });

  test("a project without members is managed only by global admins; one sets the first project admin", async () => {
    const s = await seed();
    const d = (await s.api("POST", "/projects", { name: "D" })).body;
    const base = `/projects/${d.slug}/members`;
    expect((await s.humans.globalAdmin.request("GET", base)).body).toEqual({ items: [] });
    for (const name of ["projectAdmin", "adminB", "none"] as const) {
      const res = await s.humans[name].request("GET", base);
      expect([res.status, res.body.error.message], name).toEqual([404, "Project not found"]);
    }
    const pia = s.humans.projectAdmin;
    const first = await s.humans.globalAdmin.request("POST", base, {
      userId: pia.id,
      role: "project_admin",
    });
    expect([first.status, first.body.role]).toEqual([201, "project_admin"]);
    const listed = await pia.request("GET", base);
    expect([listed.status, listed.body.items.length]).toEqual([200, 1]);
  });
});

describe("effect and order", () => {
  test("a lowered role applies with the next request (session and token), removed 404; tokens stay valid", async () => {
    const s = await seed();
    const sha = await s.upload("hello", "text/plain");
    const asset = (
      await s.api("POST", "/assets", {
        project: s.a.slug,
        name: "Held",
        version: { files: [{ path: "a.txt", sha256: sha, role: "main" }] },
      })
    ).body;
    const ed = s.humans.editor;
    const edToken = s.token(ed.id);
    const rename = (client: Client, name: string) =>
      client.request("PATCH", `/assets/${asset.id}`, { name });
    expect((await rename(ed, "One")).status).toBe(200);
    expect((await rename(edToken, "Two")).status).toBe(200);

    const path = `/projects/${s.a.slug}/members/${ed.id}`;
    expect((await s.humans.projectAdmin.request("PATCH", path, { role: "commenter" })).status).toBe(
      200,
    );
    for (const client of [ed, edToken]) {
      const res = await rename(client, "Three");
      expect([res.status, code(res)]).toEqual([403, "insufficient_role"]);
    }

    expect((await s.humans.projectAdmin.request("DELETE", path)).status).toBe(204);
    for (const client of [ed, edToken]) {
      const res = await rename(client, "Vier");
      expect([res.status, res.body.error.message]).toEqual([404, "Asset not found"]);
    }
    // The token still applies, it just no longer reaches into A.
    const me = await edToken.request("GET", "/auth/me");
    expect([me.status, me.body.projects]).toEqual([200, []]);
  });

  test("role before validation: invalid body as viewer 403, as project admin 400; token: token_not_allowed before insufficient_scope", async () => {
    const s = await seed();
    const base = `/projects/${s.a.slug}/members`;
    for (const [method, path] of [
      ["POST", base],
      ["PATCH", `${base}/${s.humans.editor.id}`],
    ] as const) {
      const viewer = await s.humans.viewer.request(method, path, { role: "owner", x: 1 });
      expect([viewer.status, code(viewer)]).toEqual([403, "insufficient_role"]);
      const admin = await s.humans.projectAdmin.request(method, path, { role: "owner", x: 1 });
      expect([admin.status, code(admin)]).toEqual([400, "validation_failed"]);
    }
    // A token with only `comment` would have the wrong scope for every route; still `token_not_allowed` comes first.
    const token = s.token(s.humans.projectAdmin.id, { scopes: ["comment"] });
    for (const [method, path] of [
      ["GET", base],
      ["POST", base],
    ] as const) {
      const res = await token.request(method, path, method === "GET" ? undefined : {});
      expect([res.status, code(res)]).toEqual([403, "token_not_allowed"]);
    }
  });
});
