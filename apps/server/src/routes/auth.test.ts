import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { newId } from "@kiste/core";
import { createProject, schema, setMember } from "@kiste/core/db";
import { afterEach, describe, expect, test, vi } from "vitest";
import { pathObject } from "../access.ts";
import { ROUTE_ACCESS } from "../scopes.ts";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

const ADMIN = { handle: "robin", name: "Robin", password: "secret-enough" };
const FOREIGN = "https://evil.example";

type Options = { cookie?: string; origin?: string | null; bearer?: string; body?: unknown };

/** Fake browser: sends the cookie and (by default) the own origin along. */
function client(app: ReturnType<typeof testApp>["app"]) {
  return async (method: string, path: string, options: Options = {}) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (options.cookie) headers.Cookie = options.cookie;
    if (options.origin !== null) headers.Origin = options.origin ?? TEST_PUBLIC_URL;
    if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
    const res = await app.request(`/api/v1${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const text = await res.text();
    return {
      status: res.status,
      // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
      body: (text ? JSON.parse(text) : undefined) as any,
      setCookie: res.headers.get("set-cookie") ?? "",
      cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "",
      res,
    };
  };
}

function setUp(options: { publicUrl?: string } = {}) {
  const t = testApp(options);
  const http = client(t.app);
  const setup = () => http("POST", "/setup", { bearer: TEST_TOKEN, body: ADMIN });
  const login = (password = ADMIN.password, handle = ADMIN.handle) =>
    http("POST", "/auth/login", { body: { handle, password } });
  return { ...t, http, setup, login };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("initial setup", () => {
  test("works exactly once and only with a valid admin token", async () => {
    const { http, setup } = setUp();
    expect((await http("GET", "/setup")).body).toEqual({ required: true });

    expect((await http("POST", "/setup", { body: ADMIN })).status).toBe(401);
    expect((await http("POST", "/setup", { bearer: "wrong", body: ADMIN })).status).toBe(401);

    const first = await setup();
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ handle: "robin", name: "Robin", isAdmin: true });
    // Signed in right away
    expect((await http("GET", "/auth/me", { cookie: first.cookie })).body.user.handle).toBe(
      "robin",
    );

    const second = await setup();
    expect(second.status).toBe(409);
    expect((await http("GET", "/setup")).body).toEqual({ required: false });
  });

  test("normalizes the handle and rejects invalid ones", async () => {
    const { http } = setUp();
    const bad = await http("POST", "/setup", {
      bearer: TEST_TOKEN,
      body: { ...ADMIN, handle: "robin smith" },
    });
    expect(bad.status).toBe(400);
    const ok = await http("POST", "/setup", {
      bearer: TEST_TOKEN,
      body: { ...ADMIN, handle: " Robin " },
    });
    expect(ok.body.handle).toBe("robin");
  });
});

describe("rules for new accounts (ADR 0017)", () => {
  test("setup with an agent's handle: 409 `handle_taken` instead of 500; afterwards it works with another handle", async () => {
    const { http, api, setup } = setUp();
    expect((await api("POST", "/agents", { handle: "robin", name: "Bot" })).status).toBe(201);
    const taken = await setup();
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe("handle_taken");
    expect((await http("GET", "/setup")).body).toEqual({ required: true });

    const ok = await http("POST", "/setup", {
      bearer: TEST_TOKEN,
      body: { ...ADMIN, handle: "robin-w" },
    });
    expect(ok.status).toBe(201);
    const second = await http("POST", "/setup", {
      bearer: TEST_TOKEN,
      body: { ...ADMIN, handle: "one-more" },
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("conflict");
  });

  test("POST /agents: reserved handle 422 `handle_reserved`, taken one 409 `handle_taken`", async () => {
    const { api, setup } = setUp();
    await setup();
    const reserved = await api("POST", "/agents", { handle: "team", name: "Team" });
    expect(reserved.status).toBe(422);
    expect(reserved.body.error.code).toBe("handle_reserved");
    expect((await api("POST", "/agents", { handle: "bot", name: "Bot" })).status).toBe(201);
    for (const handle of ["bot", "robin"]) {
      const taken = await api("POST", "/agents", { handle, name: "X" });
      expect(taken.status).toBe(409);
      expect(taken.body.error.code).toBe("handle_taken");
    }
  });

  test("setup and password change: 11 characters 400 `validation_failed`, 12 characters work", async () => {
    const { http } = setUp();
    const short = await http("POST", "/setup", {
      bearer: TEST_TOKEN,
      body: { ...ADMIN, password: "a".repeat(11) },
    });
    expect(short.status).toBe(400);
    expect(short.body.error.code).toBe("validation_failed");
    const ok = await http("POST", "/setup", {
      bearer: TEST_TOKEN,
      body: { ...ADMIN, password: "a".repeat(12) },
    });
    expect(ok.status).toBe(201);

    const change = (newPassword: string) =>
      http("POST", "/auth/password", {
        cookie: ok.cookie,
        body: { currentPassword: "a".repeat(12), newPassword },
      });
    const tooShort = await change("b".repeat(11));
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.error.code).toBe("validation_failed");
    expect((await change("b".repeat(12))).status).toBe(204);
  });

  test("an existing account with an 8-character password still signs in", async () => {
    const { db, setup, login } = setUp();
    await setup();
    db.insert(schema.users)
      .values({
        id: newId(),
        handle: "old",
        name: "Old",
        kind: "human",
        isAdmin: false,
        // Argon2id of "eight-ch", generated in advance: the server does not depend on @node-rs/argon2 itself.
        passwordHash:
          "$argon2id$v=19$m=19456,t=2,p=1$NZTCw2TznM/uZ1KGkAiIlw$5EHLynedmmmm+z08StsRQ04O5nJNcdQFDhx4hQaFq3s",
      })
      .run();
    expect((await login("eight-ch", "old")).status).toBe(200);
  });
});

describe("Cookie", () => {
  test("HttpOnly, SameSite=Lax, Path=/, 30 days; without HTTPS not Secure", async () => {
    const { setCookie } = await setUp().setup();
    expect(setCookie).toMatch(/^kiste_session=[\w-]{43};/);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain(`Max-Age=${30 * 24 * 60 * 60}`);
    expect(setCookie).not.toContain("Secure");
  });

  test("Secure and under its own name if KISTE_PUBLIC_URL starts with https", async () => {
    const { http } = setUp({ publicUrl: "https://kiste.example" });
    const res = await http("POST", "/setup", { bearer: TEST_TOKEN, body: ADMIN });
    expect(res.setCookie).toMatch(/^__Host-kiste_session=[\w-]{43};/);
    expect(res.setCookie).toContain("Secure");
  });

  test("Secure for any spelling of https (S-20)", async () => {
    const { http } = setUp({ publicUrl: "HTTPS://kiste.example" });
    const res = await http("POST", "/setup", { bearer: TEST_TOKEN, body: ADMIN });
    expect(res.setCookie).toContain("Secure");
  });
});

describe("signing in and out", () => {
  test("signing in ends the session of the cookie it replaces; a failed attempt leaves it (issue #42)", async () => {
    const { http, setup } = setUp();
    await setup();
    const login = (cookie: string, password = ADMIN.password) =>
      http("POST", "/auth/login", { cookie, body: { handle: ADMIN.handle, password } });
    const first = await http("POST", "/auth/login", {
      body: { handle: ADMIN.handle, password: ADMIN.password },
    });
    expect(first.status).toBe(200);
    expect((await login(first.cookie, "wrong-password")).status).toBe(401);
    expect((await http("GET", "/auth/me", { cookie: first.cookie })).status).toBe(200);
    const second = await login(first.cookie);
    expect(second.status).toBe(200);
    expect(second.cookie).not.toBe(first.cookie);
    expect((await http("GET", "/auth/me", { cookie: first.cookie })).status).toBe(401);
    expect((await http("GET", "/auth/me", { cookie: second.cookie })).status).toBe(200);
  });

  test("login, me, logout; only the SHA-256 of the session token is in the database", async () => {
    const { http, setup, login, db } = setUp();
    await setup();
    const res = await login(ADMIN.password, "Robin");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ handle: "robin", isAdmin: true });

    const token = res.cookie.split("=")[1] ?? "";
    const stored = db.$client.prepare("select token_sha256 from sessions").all();
    expect(stored).toContainEqual({
      token_sha256: createHash("sha256").update(token).digest("hex"),
    });
    expect(JSON.stringify(db.$client.prepare("select * from sessions").all())).not.toContain(token);

    expect((await http("GET", "/auth/me", { cookie: res.cookie })).status).toBe(200);
    const out = await http("POST", "/auth/logout", { cookie: res.cookie });
    expect(out.status).toBe(204);
    expect(out.setCookie).toMatch(/kiste_session=;.*Max-Age=0/);
    expect((await http("GET", "/auth/me", { cookie: res.cookie })).status).toBe(401);
  });

  test("the same response for an unknown handle and a wrong password", async () => {
    const { setup, login } = setUp();
    await setup();
    const wrong = await login("wrong-password");
    const unknown = await login(ADMIN.password, "nobody");
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
    expect(wrong.body.error.code).toBe("invalid_credentials");
  });

  test("without sign-in 401; /auth/me names kind, rights and user, none with the admin token", async () => {
    const { http, setup } = setUp();
    expect((await http("GET", "/projects")).status).toBe(401);
    expect((await http("GET", "/auth/me")).status).toBe(401);
    const all = ["read", "write", "comment", "verdict"];
    expect((await http("GET", "/auth/me", { bearer: TEST_TOKEN })).body).toEqual({
      auth: "admin",
      user: null,
      isAdmin: true,
      scopes: all,
      allProjects: true,
      projects: [],
      token: null,
    });
    const { cookie, body: user } = await setup();
    expect((await http("GET", "/auth/me", { cookie })).body).toEqual({
      auth: "session",
      user,
      isAdmin: true,
      scopes: all,
      allProjects: true,
      projects: [],
      token: null,
    });
  });

  test("the session extends itself in a sliding way and sets the cookie anew", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { http, setup } = setUp();
    const { cookie } = await setup();
    expect((await http("GET", "/auth/me", { cookie })).setCookie).toBe("");
    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    expect((await http("GET", "/auth/me", { cookie })).setCookie).toContain("Max-Age=");
  });
});

describe("lock against guessing", () => {
  test("after 10 failed attempts locked for 15 minutes, even for the right password", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { setup, login } = setUp();
    await setup();
    for (let i = 0; i < 10; i++) expect((await login(`wrong-${i}`)).status).toBe(401);

    const blocked = await login();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("locked");
    expect(blocked.res.headers.get("retry-after")).toBe("900");

    vi.setSystemTime(Date.now() + 15 * 60 * 1000 - 1000);
    expect((await login()).status).toBe(429);
    vi.setSystemTime(Date.now() + 1000);
    expect((await login()).status).toBe(200);
  });

  test("applies per handle, for unknown ones too", async () => {
    const { setup, login } = setUp();
    await setup();
    for (let i = 0; i < 10; i++) await login("x", "nobody");
    expect((await login("x", "nobody")).status).toBe(429);
    expect((await login()).status).toBe(200);
  });

  test("`guard.reset(handle)` lifts the lock of a handle, others stay locked", async () => {
    const { setup, login, guard } = setUp();
    await setup();
    for (let i = 0; i < 10; i++) await login("wrong");
    for (let i = 0; i < 10; i++) await login("x", "nobody");
    expect((await login()).status).toBe(429);

    guard.reset("robin");
    expect((await login()).status).toBe(200);
    expect((await login("x", "nobody")).status).toBe(429);
  });

  test("sign-in and password change share a counter", async () => {
    const { http, setup, login } = setUp();
    const { cookie } = await setup();
    for (let i = 0; i < 10; i++) {
      const res = await http("POST", "/auth/password", {
        cookie,
        body: { currentPassword: "wrong", newPassword: "brand-new-password" },
      });
      expect(res.status).toBe(422);
    }
    expect((await login()).status).toBe(429);
    const change = await http("POST", "/auth/password", {
      cookie,
      body: { currentPassword: ADMIN.password, newPassword: "brand-new-password" },
    });
    expect(change.status).toBe(429);
  });

  test("a successful sign-in resets the counter", async () => {
    const { setup, login } = setUp();
    await setup();
    for (let i = 0; i < 9; i++) await login("wrong");
    expect((await login()).status).toBe(200);
    for (let i = 0; i < 9; i++) await login("wrong");
    expect((await login()).status).toBe(200);
  });
});

describe("CSRF", () => {
  test("a mutating request with a cookie and a foreign origin → 403", async () => {
    const { http, setup } = setUp();
    const { cookie } = await setup();
    const body = { name: "Moonbase" };

    const foreign = await http("POST", "/projects", { cookie, origin: FOREIGN, body });
    expect(foreign.status).toBe(403);
    expect(foreign.body.error.code).toBe("forbidden");
    expect((await http("POST", "/projects", { cookie, origin: null, body })).status).toBe(403);
    expect((await http("POST", "/auth/logout", { cookie, origin: FOREIGN })).status).toBe(403);
    expect((await http("POST", "/auth/login", { origin: FOREIGN, body: ADMIN })).status).toBe(403);

    // Reading works, the same origin works, bearer is not affected
    expect((await http("GET", "/projects", { cookie, origin: FOREIGN })).status).toBe(200);
    expect((await http("POST", "/projects", { cookie, body })).status).toBe(201);
    const bearer = await http("POST", "/projects", {
      bearer: TEST_TOKEN,
      origin: FOREIGN,
      body: { name: "Other" },
    });
    expect(bearer.status).toBe(201);
  });

  test("applies to uploads with another content type too", async () => {
    const { app, setup } = setUp();
    const { cookie } = await setup();
    const res = await app.request("/api/v1/blobs", {
      method: "PUT",
      headers: { Cookie: cookie, Origin: FOREIGN, "Content-Type": "text/plain" },
      body: "hello",
    });
    expect(res.status).toBe(403);
  });
});

describe("changing the password", () => {
  test("needs the old password and ends all other sessions", async () => {
    const { http, setup, login } = setUp();
    const { cookie } = await setup();
    const other = (await login()).cookie;
    const change = (currentPassword: string, newPassword = "brand-new-password") =>
      http("POST", "/auth/password", { cookie, body: { currentPassword, newPassword } });

    const wrong = await change("wrong");
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe("wrong_password");
    expect((await change(ADMIN.password, "short")).status).toBe(400);

    expect((await change(ADMIN.password)).status).toBe(204);
    expect((await http("GET", "/auth/me", { cookie })).status).toBe(200);
    expect((await http("GET", "/auth/me", { cookie: other })).status).toBe(401);
    expect((await login()).status).toBe(401);
    expect((await login("brand-new-password")).status).toBe(200);
  });

  test("not with the admin token", async () => {
    const { http, setup } = setUp();
    await setup();
    const res = await http("POST", "/auth/password", {
      bearer: TEST_TOKEN,
      body: { currentPassword: ADMIN.password, newPassword: "brand-new-password" },
    });
    expect(res.status).toBe(403);
  });
});

test("a version a signed-in user creates has them as createdBy", async () => {
  const { http, setup, api, upload } = setUp();
  const { cookie, body: user } = await setup();
  const project = await api("POST", "/projects", { name: "Moonbase" });
  const asset = await api("POST", "/assets", { project: project.body.slug, name: "Anchor" });
  const files = [{ path: "a.txt", sha256: await upload("hello"), role: "main" }];

  const mine = await http("POST", `/assets/${asset.body.id}/versions`, { cookie, body: { files } });
  expect(mine.status).toBe(201);
  expect(mine.body.createdBy).toBe(user.id);
  // The response names handle, name and kind (human/agent) so the UI can show them.
  const creator = { id: user.id, handle: ADMIN.handle, name: ADMIN.name, kind: "human" };
  expect(mine.body.creator).toEqual(creator);

  const viaToken = await api("POST", `/assets/${asset.body.id}/versions`, { files });
  expect(viaToken.body.createdBy).toBeNull();
  expect(viaToken.body.creator).toBeNull();

  const list = await api("GET", `/assets/${asset.body.id}/versions`);
  expect(list.body.items.map((v: { creator: unknown }) => v.creator)).toEqual([creator, null]);
});

test("the first version, created with the asset, also has the signed-in user as createdBy", async () => {
  const { http, setup, api, upload } = setUp();
  const { cookie, body: user } = await setup();
  const project = await api("POST", "/projects", { name: "Moonbase" });
  const files = [{ path: "a.txt", sha256: await upload("hello"), role: "main" }];
  const body = { project: project.body.slug, name: "Anchor", version: { files } };

  const mine = await http("POST", "/assets", { cookie, body });
  expect(mine.status).toBe(201);
  const versions = await api("GET", `/assets/${mine.body.id}/versions`);
  expect(versions.body.items[0].createdBy).toBe(user.id);
  expect(versions.body.items[0].creator).toMatchObject({ id: user.id, kind: "human" });

  const viaToken = await api("POST", "/assets", { ...body, name: "Hull" });
  const other = await api("GET", `/assets/${viaToken.body.id}/versions`);
  expect(other.body.items[0].createdBy).toBeNull();
});

/**
 * Sessions are fail closed (ADR 0016): a human only sees the projects of their memberships. A project with an asset,
 * comment and candidate set, created with the admin token.
 */
describe("reach of a session from the memberships", () => {
  async function seed() {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    const sha = await t.upload("hello", "text/plain");
    const version = { files: [{ path: "a.txt", sha256: sha, role: "main" }] };
    const anchor = (
      await t.api("POST", "/assets", { project: project.slug, name: "Anchor", version })
    ).body;
    await t.api("PUT", `/assets/${anchor.id}/tags`, { tags: ["ship"] });
    const comment = (await t.api("POST", `/assets/${anchor.id}/comments`, { body: "@anna Hm" }))
      .body;
    const set = (await t.api("POST", `/projects/${project.slug}/candidate-sets`, { name: "Run" }))
      .body;
    return { ...t, project, anchor, comment, set, version };
  }

  /** A request to a route of the table; `object` replaces the parameter that names the object. */
  function requestFor(key: string, object: string) {
    const [registered = "", path = ""] = key.split(" ");
    const method = registered === "ALL" ? "POST" : registered;
    const segments = path.split("/");
    segments[4] = encodeURIComponent(object);
    const filled = segments
      .join("/")
      .replace(/^\/api\/v1/, "")
      .replace(/:n\{[^}]+\}/g, "1")
      .replace(/:n\b/g, "1")
      .replace(/:path\{[^}]+\}/g, "a.txt")
      .replace(/:\w+/g, "x");
    return [method, filled, method === "GET" ? undefined : {}] as const;
  }

  test("without membership: empty lists, every object in the path as unknown, POST /assets 403 (floor rule), /auth/me 200", async () => {
    const s = await seed();
    const anna = s.user("anna");
    for (const path of ["/projects", "/assets", "/search", "/tags", "/inbox", "/feedback/open"]) {
      const res = await anna.request("GET", path);
      expect([res.status, res.body.items], path).toEqual([200, []]);
    }
    // Cross-check: there is something to see, just not for her.
    expect((await s.api("GET", "/assets")).body.items).toHaveLength(1);

    const objects: Record<string, string> = {
      project: s.project.slug,
      asset: s.anchor.id,
      candidate_set: s.set.id,
      comment: s.comment.id,
    };
    let checked = 0;
    for (const [key, access] of ROUTE_ACCESS) {
      if (typeof access !== "object" || access.project !== "path") continue;
      const { kind, notFound } = pathObject(key.split(" ")[1] ?? "");
      const existing = await anna.request(...requestFor(key, objects[kind] ?? ""));
      const unknown = await anna.request(...requestFor(key, "does-not-exist"));
      expect([existing.status, existing.body], key).toEqual([
        404,
        { error: { code: "not_found", message: notFound } },
      ]);
      expect(unknown.body, key).toEqual(existing.body);
      checked++;
    }
    expect(checked).toBeGreaterThan(30);

    const created = await anna.request("POST", "/assets", { project: s.project.slug, name: "X" });
    const unknown = await anna.request("POST", "/assets", { project: "does-not-exist", name: "X" });
    // The floor rule comes before the project: whoever is editor nowhere does not learn whether the project exists.
    expect([created.status, created.body]).toEqual([403, unknown.body]);
    expect(unknown.body.error).toMatchObject({
      code: "insufficient_role",
      details: { required: "editor", role: null },
    });
    expect((await anna.request("GET", "/auth/me")).status).toBe(200);
  });

  test("600 memberships: projects, assets, search, inbox and open feedback with the right rows", async () => {
    const s = await seed();
    const anna = s.user("anna");
    // Directly in the database, one transaction: 600 projects via the API took too long.
    const ids = s.db.transaction((tx) =>
      Array.from({ length: 600 }, (_, i) => {
        const { id } = createProject(tx, { name: `Project ${String(i).padStart(3, "0")}` });
        setMember(tx, { projectId: id, userId: anna.id, role: "editor" });
        return id;
      }),
    );
    // Anna creates an asset in one of her projects, an admin comments on it and mentions her there: open feedback
    // and inbox. The asset in Moonbase (without membership) mentions her too, but stays invisible. She uploads the
    // file herself: the copy in Moonbase is not hers to attach (#34).
    await s.upload("hello", "text/plain", anna);
    const own = await anna.request("POST", "/assets", {
      project: ids[599],
      name: "Buoy",
      version: s.version,
    });
    expect(own.status).toBe(201);
    await s.api("POST", `/assets/${own.body.id}/comments`, { body: "@anna Zu hell" });
    await sleep(2);

    const projects = await anna.request("GET", "/projects?limit=1000");
    expect(projects.status).toBe(200);
    expect(projects.body.items).toHaveLength(600);
    expect(projects.body.items.map((p: { id: string }) => p.id)).not.toContain(s.project.id);
    for (const path of ["/assets", "/search", "/search?q=buoy"]) {
      const res = await anna.request("GET", path);
      expect([res.status, res.body.items.map((a: { id: string }) => a.id)], path).toEqual([
        200,
        [own.body.id],
      ]);
    }
    const inbox = await anna.request("GET", "/inbox");
    expect(inbox.status).toBe(200);
    expect(inbox.body.items.map((e: { assetId: string }) => e.assetId)).toEqual([own.body.id]);
    const feedback = await anna.request("GET", "/feedback/open");
    expect(feedback.status).toBe(200);
    expect(feedback.body.items.map((e: { assetId: string }) => e.assetId)).toEqual([own.body.id]);
  });
});

describe("GET /auth/me: reachable projects with role", () => {
  type Request = (method: string, path: string) => Promise<{ body: unknown }>;
  // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
  const me = async (request: Request): Promise<any> => (await request("GET", "/auth/me")).body;
  const entry = (p: { id: string; slug: string }, role: string) => ({
    id: p.id,
    slug: p.slug,
    role,
  });

  /** Three projects whose names sort differently from their slugs; `c` is archived. */
  async function seed() {
    const t = testApp();
    const create = async (name: string, slug: string) =>
      (await t.api("POST", "/projects", { name, slug })).body as { id: string; slug: string };
    const a = await create("Zebra", "a");
    const b = await create("Moon", "b");
    const c = await create("Anchor", "c");
    expect((await t.api("POST", "/projects/c/archive")).status).toBe(200);
    return { ...t, a, b, c };
  }

  test("admin token and global admin: all projects as project admin by slug, also one created later", async () => {
    const s = await seed();
    const boss = s.user("boss", { isAdmin: true });
    for (const request of [s.api, boss.request]) {
      const body = await me(request);
      expect(body).not.toHaveProperty("projectIds");
      expect(body.allProjects).toBe(true);
      expect(body.projects).toEqual([s.a, s.b, s.c].map((p) => entry(p, "project_admin")));
    }
    const later = (await s.api("POST", "/projects", { name: "Later", slug: "aa" })).body;
    for (const request of [s.api, boss.request]) {
      expect((await me(request)).projects).toEqual(
        [s.a, later, s.b, s.c].map((p) => entry(p, "project_admin")),
      );
    }
    // The global admin's personal token: all, but at most editor.
    expect(await me(s.token(boss.id).request)).toMatchObject({
      allProjects: true,
      projects: [s.a, later, s.b, s.c].map((p) => entry(p, "editor")),
    });
  });

  test("member via session and via token: their projects with role, on the token at most editor", async () => {
    const s = await seed();
    const anna = s.user("anna", { projects: { b: "commenter", a: "project_admin", c: "viewer" } });
    expect(await me(anna.request)).toMatchObject({
      auth: "session",
      allProjects: false,
      projects: [entry(s.a, "project_admin"), entry(s.b, "commenter"), entry(s.c, "viewer")],
    });
    const body = await me(s.token(anna.id).request);
    expect(body).not.toHaveProperty("projectIds");
    expect(body).toMatchObject({
      auth: "token",
      allProjects: false,
      projects: [entry(s.a, "editor"), entry(s.b, "commenter"), entry(s.c, "viewer")],
    });
    // With a project list: only the intersection.
    const onlyB = s.token(anna.id, { projects: [s.b.id] });
    expect((await me(onlyB.request)).projects).toEqual([entry(s.b, "commenter")]);
  });

  test("agent token: without a list all as editor, with a list only these", async () => {
    const s = await seed();
    const bot = s.agent("comfy-bot");
    expect(await me(s.token(bot.id).request)).toMatchObject({
      allProjects: true,
      projects: [s.a, s.b, s.c].map((p) => entry(p, "editor")),
    });
    expect(await me(s.token(bot.id, { projects: [s.c.id] }).request)).toMatchObject({
      allProjects: false,
      projects: [entry(s.c, "editor")],
    });
  });

  test("without membership and token on [A] with membership only in B: allProjects false, no projects", async () => {
    const s = await seed();
    const nobody = s.user("nobody");
    expect(await me(nobody.request)).toMatchObject({ allProjects: false, projects: [] });
    expect(await me(s.token(nobody.id).request)).toMatchObject({
      allProjects: false,
      projects: [],
    });
    const ben = s.user("ben", { projects: { b: "editor" } });
    expect(await me(s.token(ben.id, { projects: [s.a.id] }).request)).toMatchObject({
      allProjects: false,
      projects: [],
    });
  });
});
