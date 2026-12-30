// Invitations over HTTP (F-71, ADR 0017): admin routes, public routes `lookup` and `redeem`, one body for all invalid
// states, no handle oracle, origin check, token never in the log and never in another response.
import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { newId } from "@kiste/core";
import { pino } from "pino";
import { describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, testApp } from "../testing.ts";

const PASSWORD = "a-long-password-123";
const FOREIGN = "https://boese.example";
const DAY = 24 * 60 * 60 * 1000;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

type PublicOptions = { cookie?: string; origin?: string | null };

function setUp(options: Parameters<typeof testApp>[0] = {}) {
  const t = testApp(options);
  const admin = t.user("robin", { isAdmin: true });

  /** Request without sign-in, like a browser without a session (origin only on request). */
  async function pub(path: string, body: unknown, opts: PublicOptions = {}) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.origin) headers.Origin = opts.origin;
    const res = await t.app.request(`/api/v1${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return {
      status: res.status,
      // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
      body: (text ? JSON.parse(text) : undefined) as any,
      text,
      setCookie: res.headers.get("set-cookie") ?? "",
      cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "",
    };
  }
  const lookup = (token: string, opts?: PublicOptions) =>
    pub("/account-links/lookup", { token }, opts);
  const redeem = (token: string, body: Record<string, unknown> = {}, opts?: PublicOptions) =>
    pub(
      "/account-links/redeem",
      { token, password: PASSWORD, handle: "anna", name: "Anna", ...body },
      opts,
    );
  /** Issues an invitation with the admin session and returns the response (with `token` and `url`). */
  async function invite(body: Record<string, unknown> = {}) {
    const res = await admin.request("POST", "/invitations", body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { id: string; token: string; url: string; expiresAt: string };
  }
  const linkRow = (id: string) =>
    t.db.$client.prepare("SELECT * FROM account_links WHERE id = ?").get(id) as Record<
      string,
      unknown
    >;
  const count = (sql: string, ...params: unknown[]) =>
    (t.db.$client.prepare(sql).get(...params) as { n: number }).n;
  const userByHandle = (handle: string) =>
    t.db.$client.prepare("SELECT * FROM users WHERE handle = ?").get(handle) as
      | Record<string, unknown>
      | undefined;
  return { ...t, admin, pub, lookup, redeem, invite, linkRow, count, userByHandle };
}

/** An invitation directly in the database, for states without a route (expired, before setup). */
function insertLink(
  db: ReturnType<typeof testApp>["db"],
  token: string,
  options: { kind?: "invite" | "reset"; userId?: string; expiresAt?: number } = {},
) {
  const id = newId();
  db.$client
    .prepare(
      "INSERT INTO account_links (id, kind, token_sha256, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      id,
      options.kind ?? "invite",
      sha256(token),
      options.userId ?? null,
      options.expiresAt ?? Date.now() + DAY,
      Date.now(),
    );
  return id;
}

describe("issuing and managing", () => {
  test("admin session: 201 with token, link from KISTE_PUBLIC_URL and default lifetime 7 days", async () => {
    const t = setUp();
    const before = Date.now();
    const created = await t.invite({ note: "for Anna" });
    expect(created.token).toMatch(/^inv_[A-Za-z0-9_-]{43}$/);
    expect(created.url).toBe(`${TEST_PUBLIC_URL}/invitation#t=${created.token}`);
    const expires = new Date(created.expiresAt).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + 7 * DAY);
    expect(expires).toBeLessThan(before + 7 * DAY + 60_000);
    expect(created).toMatchObject({ status: "pending", note: "for Anna", usedBy: null });
    expect(t.linkRow(created.id).created_by).toBe(t.admin.id);
  });

  test("non-admins 403 admin_required, API tokens 403 token_not_allowed, the admin token works", async () => {
    const t = setUp();
    const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    const created = await t.invite();
    const viewer = t.user("vera", { projects: { [project.slug]: "viewer" } });
    const projectAdmin = t.user("paula", { projects: { [project.slug]: "project_admin" } });
    const adminToken = t.token(t.admin.id);
    const requests = [
      ["POST", "/invitations", {}],
      ["GET", "/invitations", undefined],
      ["POST", `/invitations/${created.id}/revoke`, {}],
    ] as const;
    for (const [method, path, body] of requests) {
      for (const who of [viewer, projectAdmin]) {
        const res = await who.request(method, path, body);
        expect([res.status, res.body.error.code], `${method} ${path}`).toEqual([
          403,
          "admin_required",
        ]);
      }
      const res = await adminToken.request(method, path, body);
      expect([res.status, res.body.error.code], `${method} ${path}`).toEqual([
        403,
        "token_not_allowed",
      ]);
    }
    const byToken = await t.api("POST", "/invitations", {});
    expect(byToken.status).toBe(201);
    expect(byToken.body.createdBy).toBeNull();
    expect(t.linkRow(byToken.body.id).created_by).toBeNull();
    expect((await t.api("GET", "/invitations")).status).toBe(200);
    expect((await t.api("POST", `/invitations/${byToken.body.id}/revoke`)).status).toBe(200);
  });

  test("400 for isAdmin, handle, another lifetime, a long note, a foreign role and over 100 projects", async () => {
    const t = setUp();
    const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    for (const body of [
      { isAdmin: true },
      { handle: "anna" },
      { expiresInDays: 2 },
      { expiresInDays: 0 },
      { note: "x".repeat(201) },
      { memberships: [{ project: project.id, role: "owner" }] },
      { memberships: Array.from({ length: 101 }, () => ({ project: project.id, role: "viewer" })) },
    ]) {
      const res = await t.admin.request("POST", "/invitations", body);
      expect([res.status, res.body.error.code], JSON.stringify(body).slice(0, 80)).toEqual([
        400,
        "validation_failed",
      ]);
    }
    for (const days of [1, 7, 30]) {
      expect((await t.admin.request("POST", "/invitations", { expiresInDays: days })).status).toBe(
        201,
      );
    }
  });

  test("before setup: 409 setup_required and nothing created; an inserted invitation does not redeem", async () => {
    const t = testApp();
    const res = await t.api("POST", "/invitations", {});
    expect([res.status, res.body.error.code]).toEqual([409, "setup_required"]);
    const links = () =>
      (t.db.$client.prepare("SELECT count(*) AS n FROM account_links").get() as { n: number }).n;
    expect(links()).toBe(0);
    insertLink(t.db, "inv_direkt");
    const redeem = await t.app.request("/api/v1/account-links/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "inv_direkt", password: PASSWORD, handle: "anna", name: "A" }),
    });
    expect(redeem.status).toBe(404);
    expect(((await redeem.json()) as { error: { code: string } }).error.code).toBe("link_invalid");
    expect((t.db.$client.prepare("SELECT count(*) AS n FROM users").get() as { n: number }).n).toBe(
      0,
    );
  });

  test("no Idempotency-Key: the same key twice gives two invitations and no stored response", async () => {
    const t = setUp();
    const post = () =>
      t.app.request("/api/v1/invitations", {
        method: "POST",
        headers: {
          Cookie: t.admin.cookie,
          Origin: TEST_PUBLIC_URL,
          "Content-Type": "application/json",
          "Idempotency-Key": "once",
        },
        body: "{}",
      });
    const first = (await (await post()).json()) as { id: string; token: string };
    const second = (await (await post()).json()) as { id: string; token: string };
    expect(first.id).not.toBe(second.id);
    expect(first.token).not.toBe(second.token);
    expect(t.count("SELECT count(*) AS n FROM idempotency_keys")).toBe(0);
  });

  test("memberships by ID and slug, archived counts; after acceptance both with a role", async () => {
    const t = setUp();
    const a = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    const b = (await t.api("POST", "/projects", { name: "Archiv" })).body;
    await t.api("POST", `/projects/${b.id}/archive`);
    const created = await t.invite({
      memberships: [
        { project: a.id, role: "editor" },
        { project: b.slug, role: "viewer" },
      ],
    });
    const res = await t.redeem(created.token);
    expect(res.status).toBe(201);
    for (const [project, role] of [
      [a, "editor"],
      [b, "viewer"],
    ] as const) {
      const members = (await t.api("GET", `/projects/${project.id}/members`)).body.items;
      expect(
        members.map((m: { user: { id: string }; role: string }) => [m.user.id, m.role]),
      ).toEqual([[res.body.id, role]]);
    }
  });

  test("duplicate and unknown project: 422", async () => {
    const t = setUp();
    const a = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    for (const memberships of [
      [
        { project: a.id, role: "editor" },
        { project: a.slug, role: "viewer" },
      ],
      [{ project: "does-not-exist", role: "viewer" }],
    ]) {
      const res = await t.admin.request("POST", "/invitations", { memberships });
      expect([res.status, res.body.error.code]).toEqual([422, "invalid"]);
    }
    expect((await t.admin.request("GET", "/invitations")).body.items).toEqual([]);
  });

  test("the list: newest first, status in all four states, issuer, account, projects; never token or hash", async () => {
    const t = setUp();
    const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    const used = await t.invite({ memberships: [{ project: project.slug, role: "commenter" }] });
    const anna = (await t.redeem(used.token)).body;
    const revoked = await t.invite();
    await t.admin.request("POST", `/invitations/${revoked.id}/revoke`, {});
    const expired = await t.invite({ expiresInDays: 1 });
    t.db.$client
      .prepare("UPDATE account_links SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 1, expired.id);
    const pending = await t.invite({ suggestedName: "Bert" });

    const res = await t.admin.request("GET", "/invitations");
    expect(res.status).toBe(200);
    const items = res.body.items;
    expect(items.map((i: { id: string; status: string }) => [i.id, i.status])).toEqual([
      [pending.id, "pending"],
      [expired.id, "expired"],
      [revoked.id, "revoked"],
      [used.id, "used"],
    ]);
    expect(items[3]).toMatchObject({
      createdBy: { id: t.admin.id, handle: "robin" },
      usedBy: { id: anna.id, handle: "anna", kind: "human" },
      memberships: [
        { project: { id: project.id, slug: project.slug, name: "Moonbase" }, role: "commenter" },
      ],
    });
    expect(items[0].suggestedName).toBe("Bert");
    const text = JSON.stringify(res.body);
    for (const { token } of [used, revoked, expired, pending]) {
      expect(text).not.toContain(token);
      expect(text).not.toContain(sha256(token));
    }
    expect(items.every((i: object) => !("token" in i) && !("url" in i))).toBe(true);
  });

  test("revoking is idempotent, a used link stays used, an unknown ID is 404", async () => {
    const t = setUp();
    const created = await t.invite();
    const first = await t.admin.request("POST", `/invitations/${created.id}/revoke`, {});
    const second = await t.admin.request("POST", `/invitations/${created.id}/revoke`, {});
    expect(first.body.status).toBe("revoked");
    expect(second.body).toEqual(first.body);

    const used = await t.invite();
    await t.redeem(used.token);
    const after = await t.admin.request("POST", `/invitations/${used.id}/revoke`, {});
    expect([after.status, after.body.status]).toEqual([200, "used"]);
    expect((await t.admin.request("POST", "/invitations/nope/revoke", {})).status).toBe(404);
  });
});

describe("lookup", () => {
  test("returns exactly kind, expiresAt, suggestedName and invitedBy and uses nothing up", async () => {
    const t = setUp();
    const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
    const created = await t.invite({
      note: "secret note",
      suggestedName: "Anna Example",
      memberships: [{ project: project.id, role: "editor" }],
    });
    for (let i = 0; i < 3; i++) {
      const res = await t.lookup(created.token);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        kind: "invite",
        expiresAt: created.expiresAt,
        suggestedName: "Anna Example",
        invitedBy: { handle: "robin", name: "robin" },
      });
    }
    expect(t.linkRow(created.id).used_at).toBeNull();
    // Without a name suggestion and with the admin token as issuer.
    const byToken = (await t.api("POST", "/invitations", {})).body;
    expect((await t.lookup(byToken.token)).body).toEqual({
      kind: "invite",
      expiresAt: byToken.expiresAt,
      invitedBy: null,
    });
  });
});

describe("acceptance", () => {
  test("creates a human without admin rights, normalizes the handle and signs in", async () => {
    const t = setUp({ publicUrl: "https://kiste.example" });
    // The session helper sends the origin of TEST_PUBLIC_URL; here the admin token issues.
    const created = (await t.api("POST", "/invitations", {})).body;
    const res = await t.redeem(created.token, { handle: " Anna ", name: "Anna" });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.any(String),
      handle: "anna",
      name: "Anna",
      kind: "human",
      isAdmin: false,
    });
    expect(res.setCookie).toMatch(/^__Host-kiste_session=[^;]+;/);
    for (const attribute of ["HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=2592000", "Secure"]) {
      expect(res.setCookie).toContain(attribute);
    }
    const me = await t.app.request("/api/v1/auth/me", { headers: { Cookie: res.cookie } });
    expect(((await me.json()) as { user: { handle: string } }).user.handle).toBe("anna");
    expect(t.linkRow(created.id)).toMatchObject({ used_by: res.body.id });
  });

  test("without https no Secure", async () => {
    const t = setUp();
    const res = await t.redeem((await t.invite()).token);
    expect(res.status).toBe(201);
    expect(res.setCookie).not.toContain("Secure");
  });

  test("ends the cookie's session and creates a new one", async () => {
    const t = setUp();
    const other = t.user("otto");
    const res = await t.redeem(
      (await t.invite()).token,
      {},
      { cookie: other.cookie, origin: TEST_PUBLIC_URL },
    );
    expect(res.status).toBe(201);
    expect((await other.request("GET", "/auth/me")).status).toBe(401);
    expect(res.cookie).not.toBe(other.cookie);
    const me = await t.app.request("/api/v1/auth/me", { headers: { Cookie: res.cookie } });
    expect(me.status).toBe(200);
  });

  test("two parallel acceptances of the same link: 201 and 404, exactly one session", async () => {
    const t = setUp();
    const created = await t.invite();
    const sessionsBefore = t.count("SELECT count(*) AS n FROM sessions");
    const results = await Promise.all([
      t.redeem(created.token, { handle: "anna" }),
      t.redeem(created.token, { handle: "bert" }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 404]);
    expect(t.count("SELECT count(*) AS n FROM sessions")).toBe(sessionsBefore + 1);
    expect(t.count("SELECT count(*) AS n FROM users WHERE handle IN ('anna', 'bert')")).toBe(1);
  });

  test("taken handle: 409, no user, no session, the link stays valid", async () => {
    const t = setUp();
    const created = await t.invite();
    const sessionsBefore = t.count("SELECT count(*) AS n FROM sessions");
    const usersBefore = t.count("SELECT count(*) AS n FROM users");
    const res = await t.redeem(created.token, { handle: "robin" });
    expect([res.status, res.body.error.code]).toEqual([409, "handle_taken"]);
    expect(res.setCookie).toBe("");
    expect(t.linkRow(created.id).used_at).toBeNull();
    expect(t.count("SELECT count(*) AS n FROM users")).toBe(usersBefore);
    expect(t.count("SELECT count(*) AS n FROM sessions")).toBe(sessionsBefore);
    expect((await t.redeem(created.token, { handle: "anna" })).status).toBe(201);
  });

  test("revoked or expired between lookup and acceptance: 404", async () => {
    const t = setUp();
    const revoked = await t.invite();
    expect((await t.lookup(revoked.token)).status).toBe(200);
    await t.admin.request("POST", `/invitations/${revoked.id}/revoke`, {});
    expect((await t.redeem(revoked.token)).status).toBe(404);

    const expired = await t.invite();
    expect((await t.lookup(expired.token)).status).toBe(200);
    t.db.$client
      .prepare("UPDATE account_links SET expires_at = ? WHERE id = ?")
      .run(Date.now(), expired.id);
    expect((await t.redeem(expired.token)).status).toBe(404);
    expect(t.linkRow(expired.id).used_at).toBeNull();
  });

  test("unknown, used, expired and revoked: 404 link_invalid with an identical body", async () => {
    const t = setUp();
    const used = await t.invite();
    await t.redeem(used.token, { handle: "first" });
    const revoked = await t.invite();
    await t.admin.request("POST", `/invitations/${revoked.id}/revoke`, {});
    const expired = "inv_abgelaufen";
    insertLink(t.db, expired, { expiresAt: Date.now() - 1 });
    const tokens = ["inv_unbekannt", used.token, expired, revoked.token];
    for (const call of [t.lookup, (token: string) => t.redeem(token)]) {
      const responses = await Promise.all(tokens.map((token) => call(token)));
      for (const res of responses) expect(res.status).toBe(404);
      expect(responses[0]?.body.error.code).toBe("link_invalid");
      for (const res of responses) expect(res.body).toEqual(responses[0]?.body);
    }
  });

  test("no handle oracle: with an invalid token always 404, with a valid one 409, 422 and 422 invalid", async () => {
    const t = setUp();
    for (const body of [{ handle: "robin" }, { handle: "admin" }, { handle: undefined }]) {
      const res = await t.redeem("inv_unbekannt", body);
      expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual([
        404,
        "link_invalid",
      ]);
    }
    const { token } = await t.invite();
    for (const [body, expected] of [
      [{ handle: "robin" }, [409, "handle_taken"]],
      [{ handle: "admin" }, [422, "handle_reserved"]],
      [{ handle: undefined }, [422, "invalid"]],
      [{ name: undefined }, [422, "invalid"]],
    ] as const) {
      const res = await t.redeem(token, body);
      expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual(expected);
    }
    expect(t.userByHandle("anna")).toBeUndefined();
  });

  test("foreign origin 403 and the link stays unused; cookie without origin 403; without both it is processed", async () => {
    const t = setUp();
    const created = await t.invite();
    for (const opts of [
      { origin: FOREIGN },
      { origin: FOREIGN, cookie: t.admin.cookie },
      { cookie: t.admin.cookie },
    ]) {
      for (const res of [
        await t.lookup(created.token, opts),
        await t.redeem(created.token, {}, opts),
      ]) {
        expect([res.status, res.body.error.code], JSON.stringify(opts)).toEqual([403, "forbidden"]);
      }
    }
    expect((await t.lookup(created.token, { origin: TEST_PUBLIC_URL })).status).toBe(200);
    expect(t.linkRow(created.id).used_at).toBeNull();
    expect(t.userByHandle("anna")).toBeUndefined();
    // curl: neither cookie nor origin.
    expect((await t.lookup(created.token)).status).toBe(200);
    expect((await t.redeem(created.token)).status).toBe(201);
  });
});

test("the token is in no log line and in no response except the one of issuing", async () => {
  let log = "";
  const sink = new Writable({
    write(chunk, _encoding, done) {
      log += chunk;
      done();
    },
  });
  const t = setUp({ logger: pino({ level: "trace" }, sink) });
  const created = await t.invite();
  const other = await t.invite();
  const responses: string[] = [];
  const keep = async <R extends { text: string }>(p: Promise<R>) => {
    const res = await p;
    responses.push(res.text);
    return res;
  };

  await keep(t.lookup(created.token));
  await keep(t.lookup(created.token, { origin: FOREIGN }));
  await keep(t.redeem(created.token, {}, { origin: FOREIGN }));
  await keep(t.redeem(created.token, { handle: "robin" }));
  const tooLong = `${created.token}${"x".repeat(201 - created.token.length)}`;
  expect(tooLong).toHaveLength(201);
  const validation = await keep(t.lookup(tooLong));
  expect([validation.status, validation.body.error.code]).toEqual([400, "validation_failed"]);
  await keep(t.redeem(tooLong));
  // A too short password with a valid token: the details of `validation_failed` do not name it either.
  await keep(t.redeem(created.token, { password: "kurz" }));
  expect((await keep(t.redeem(created.token))).status).toBe(201);
  await keep(t.redeem(created.token, { handle: "second" }));
  await keep(t.lookup(created.token));
  const list = await t.admin.request("GET", "/invitations");
  responses.push(JSON.stringify(list.body));

  expect(log).toContain("/api/v1/account-links/redeem");
  for (const { token } of [created, other]) {
    expect(log).not.toContain(token);
    expect(log).not.toContain(token.slice(4));
    expect(log).not.toContain(sha256(token));
    for (const text of responses) {
      expect(text).not.toContain(token.slice(4));
      expect(text).not.toContain(sha256(token));
    }
  }
});
