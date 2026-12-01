// Managing guest links via the API (F-76, ADR 0019): create, list, revoke; who may (oracle independent of the scope
// table), token block, the same 404, order of the checks, no token in database, log and responses, audit and revoking
// on disabling via the accounts route.
import { Writable } from "node:stream";
import { removeMember } from "@kiste/core/db";
import { pino } from "pino";
import { describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, testApp } from "../testing.ts";

type App = ReturnType<typeof testApp>;
type Client = {
  // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
  request: (method: string, path: string, body?: unknown) => Promise<any>;
};

const DAY = 24 * 60 * 60 * 1000;
const ASSET_404 = { error: { code: "not_found", message: "Asset not found" } };
const LINK_404 = { error: { code: "not_found", message: "Guest link not found" } };

/** Content of all tables as text, to search for a token's plain text. */
function dump(db: App["db"]) {
  const tables = db.$client
    .prepare("select name from sqlite_master where type = 'table'")
    .all() as { name: string }[];
  return JSON.stringify(
    tables.map(({ name }) => db.$client.prepare(`select * from "${name}"`).all()),
  );
}

const auditRows = (t: App) =>
  t.db.$client.prepare("SELECT * FROM audit_events ORDER BY id").all() as {
    action: string;
    actor_id: string | null;
    project_id: string | null;
    target_type: string;
    target_id: string;
    target_ref: string;
    details: string;
  }[];

/**
 * Projects `moonbase` (A) and `secret` (B), one asset with a version each (`anchor` in A, `vault` in B), in A a set and
 * an asset without a version. Humans by role in A; `bea` is editor only in B, `nora` a member nowhere, `vera2` viewer
 * in A and editor in B (gets past the floor rule).
 */
async function seed(options: Parameters<typeof testApp>[0] = {}) {
  const t = testApp(options);
  const a = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
  const b = (await t.api("POST", "/projects", { name: "Secret" })).body;
  const sha256 = await t.upload("hello", "text/plain");
  const version = { files: [{ path: "a.txt", sha256, role: "main" }] };
  const anchor = (await t.api("POST", "/assets", { project: a.id, name: "Anchor", version })).body;
  const vault = (await t.api("POST", "/assets", { project: b.id, name: "Vault", version })).body;
  const empty = (await t.api("POST", "/assets", { project: a.id, name: "Leer" })).body;
  const set = (await t.api("POST", `/projects/${a.slug}/candidate-sets`, { name: "Run" })).body;
  await t.api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: [version] });
  const people = {
    viewer: t.user("vera", { projects: { [a.id]: "viewer" } }),
    commenter: t.user("conny", { projects: { [a.id]: "commenter" } }),
    editor: t.user("ed", { projects: { [a.id]: "editor" } }),
    editor2: t.user("eddi", { projects: { [a.id]: "editor" } }),
    projectAdmin: t.user("pia", { projects: { [a.id]: "project_admin" } }),
    globalAdmin: t.user("robin", { isAdmin: true }),
    bea: t.user("bea", { projects: { [b.id]: "editor" } }),
    nora: t.user("nora"),
    vera2: t.user("vera2", { projects: { [a.id]: "viewer", [b.id]: "editor" } }),
  };
  // `last_admin` only counts admins with a password; `t.user()` sets none.
  t.db.$client
    .prepare("UPDATE users SET password_hash = 'x' WHERE id = ?")
    .run(people.globalAdmin.id);
  const sha = sha256;
  return { ...t, a, b, anchor, vault, empty, set, people, sha, version };
}
type Seed = Awaited<ReturnType<typeof seed>>;

/** Creates a link to `assetId` as `client`; the status must be 201. */
async function link(client: Client, assetId: string, body: Record<string, unknown> = {}) {
  const res = await client.request("POST", "/share-links", { assetId, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; url: string; version: number; expiresAt: string };
}

describe("create", () => {
  test("201 with id, url, label, version, expiresAt, createdAt; default 7 days and the current version", async () => {
    const s = await seed();
    const before = Date.now();
    const res = await s.people.editor.request("POST", "/share-links", {
      assetId: s.anchor.id,
      label: "  Studio Foo ",
    });
    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(
      ["createdAt", "expiresAt", "id", "label", "url", "version"].sort(),
    );
    expect(res.body.url).toMatch(new RegExp(`^${TEST_PUBLIC_URL}/s/[A-Za-z0-9_-]{43}$`));
    expect(res.body).toMatchObject({ label: "Studio Foo", version: 1 });
    const lifetime = Date.parse(res.body.expiresAt) - Date.parse(res.body.createdAt);
    expect(lifetime).toBe(7 * DAY);
    expect(Date.parse(res.body.createdAt)).toBeGreaterThanOrEqual(before - 1);
  });

  test("a public address with a trailing slash does not give a double one", async () => {
    const s = await seed({ publicUrl: "https://kiste.example/" });
    const res = await s.app.request("/api/v1/share-links", {
      method: "POST",
      headers: {
        Cookie: s.people.editor.cookie,
        Origin: "https://kiste.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ assetId: s.anchor.id }),
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { url: string }).url).toMatch(
      /^https:\/\/kiste\.example\/s\/[A-Za-z0-9_-]{43}$/,
    );
  });

  test("the version is frozen: after a new version and make-current the link still shows the chosen one", async () => {
    const s = await seed();
    const first = await link(s.people.editor, s.anchor.id);
    await s.api("POST", `/assets/${s.anchor.id}/versions`, s.version);
    const chosen = await link(s.people.editor, s.anchor.id, { version: 1 });
    const current = await link(s.people.editor, s.anchor.id);
    expect([first.version, chosen.version, current.version]).toEqual([1, 1, 2]);
    expect((await s.api("POST", `/assets/${s.anchor.id}/versions/1/make-current`)).status).toBe(
      200,
    );
    await s.api("POST", `/assets/${s.anchor.id}/versions`, s.version);
    const list = (await s.people.editor.request("GET", `/assets/${s.anchor.id}/share-links`)).body;
    expect(list.items.map((l: { id: string; version: number }) => [l.id, l.version])).toEqual([
      [current.id, 2],
      [chosen.id, 1],
      [first.id, 1],
    ]);
  });

  test("inputs: 400 for lifetime 0, 91, 1.5 and label over 100; 422 set and without a version; 409 archived; 404 version", async () => {
    const s = await seed();
    const ed = s.people.editor;
    const send = (body: Record<string, unknown>) =>
      ed.request("POST", "/share-links", { assetId: s.anchor.id, ...body });
    for (const body of [
      { expiresInDays: 0 },
      { expiresInDays: 91 },
      { expiresInDays: 1.5 },
      { label: "x".repeat(101) },
      { version: 0 },
      { extra: true },
    ]) {
      const res = await send(body);
      expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual([
        400,
        "validation_failed",
      ]);
    }
    expect((await ed.request("POST", "/share-links", {})).status).toBe(400);
    expect((await send({ label: ` ${"x".repeat(100)} ` })).body.label).toHaveLength(100);
    expect((await send({ expiresInDays: 90 })).status).toBe(201);
    expect((await send({ version: 2 })).body).toEqual({
      error: { code: "not_found", message: "Version not found" },
    });
    for (const assetId of [s.set.id, s.empty.id]) {
      const res = await ed.request("POST", "/share-links", { assetId });
      expect([res.status, res.body.error.code], assetId).toEqual([422, "invalid"]);
    }
    await s.api("POST", `/assets/${s.anchor.id}/archive`);
    expect([(await send({})).status, (await send({})).body.error.code]).toEqual([409, "conflict"]);
    await s.api("POST", `/assets/${s.anchor.id}/unarchive`);
    await s.api("POST", `/projects/${s.a.slug}/archive`);
    expect((await send({})).status).toBe(409);
  });
});

describe("security: token stored nowhere", () => {
  test("neither in a table (audit_events included) nor in the request log nor in list or revocation", async () => {
    let log = "";
    const sink = new Writable({
      write(chunk, _encoding, done) {
        log += chunk;
        done();
      },
    });
    const s = await seed({ logger: pino({ level: "trace" }, sink) });
    const created = await link(s.people.editor, s.anchor.id, { label: "Studio Foo" });
    const token = created.url.split("/s/")[1] ?? "";
    expect(token).toHaveLength(43);
    const list = await s.people.editor.request("GET", `/assets/${s.anchor.id}/share-links`);
    const revoked = await s.people.editor.request("POST", `/share-links/${created.id}/revoke`);
    expect(list.status).toBe(200);
    expect(revoked.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(JSON.stringify(revoked.body)).not.toContain(token);
    expect(dump(s.db)).not.toContain(token);
    expect(log).toContain("/api/v1/share-links");
    expect(log).not.toContain(token);
    // The label never goes into the audit log.
    expect(JSON.stringify(auditRows(s))).not.toContain("Studio Foo");
  });
});

describe("security: session only", () => {
  test("every API token 403 token_not_allowed, the admin token 403 forbidden, without sign-in 401", async () => {
    const s = await seed();
    const own = await link(s.people.editor, s.anchor.id);
    const bot = s.agent("comfy-bot");
    const tokens = [
      ...([["read"], ["write"], ["comment"], ["read", "write", "comment"]] as const).map((scopes) =>
        s.token(s.people.editor.id, { scopes: [...scopes] }),
      ),
      s.token(s.people.projectAdmin.id),
      s.token(s.people.globalAdmin.id),
      s.token(bot.id),
      s.token(bot.id, { projects: [s.a.id] }),
    ];
    const requests: [string, string, unknown?][] = [
      ["POST", "/share-links", { assetId: s.anchor.id }],
      ["GET", `/assets/${s.anchor.id}/share-links`],
      ["POST", `/share-links/${own.id}/revoke`],
    ];
    for (const [method, path, body] of requests) {
      for (const client of tokens) {
        const res = await client.request(method, path, body);
        expect([res.status, res.body.error.code], `${method} ${path}`).toEqual([
          403,
          "token_not_allowed",
        ]);
      }
      const admin = await s.api(method, path, body);
      expect([admin.status, admin.body.error.code], `${method} ${path}`).toEqual([
        403,
        "forbidden",
      ]);
      const anonymous = await s.app.request(`/api/v1${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect(anonymous.status, `${method} ${path}`).toBe(401);
    }
    // Nothing created, nothing revoked.
    const list = (await s.people.editor.request("GET", `/assets/${s.anchor.id}/share-links`)).body;
    expect(list.items.map((l: { id: string; state: string }) => [l.id, l.state])).toEqual([
      [own.id, "active"],
    ]);
  });

  test("POST with a cookie and a foreign origin: 403 (CSRF)", async () => {
    const s = await seed();
    const own = await link(s.people.editor, s.anchor.id);
    for (const path of ["/share-links", `/share-links/${own.id}/revoke`]) {
      const res = await s.app.request(`/api/v1${path}`, {
        method: "POST",
        headers: {
          Cookie: s.people.editor.cookie,
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(path === "/share-links" ? { assetId: s.anchor.id } : {}),
      });
      expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([
        403,
        "forbidden",
      ]);
    }
    const list = (await s.people.editor.request("GET", `/assets/${s.anchor.id}/share-links`)).body;
    expect(list.items.map((l: { id: string; state: string }) => [l.id, l.state])).toEqual([
      [own.id, "active"],
    ]);
  });
});

describe("security: who may (oracle without the scope table)", () => {
  /** Role in A → expected status per route; `null`: editor nowhere (floor rule), `hidden`: not in A. */
  const EXPECTED: Record<string, { create: number; list: number; revokeOwn: number }> = {
    viewer: { create: 403, list: 403, revokeOwn: 403 },
    commenter: { create: 403, list: 403, revokeOwn: 403 },
    editor: { create: 201, list: 200, revokeOwn: 200 },
    projectAdmin: { create: 201, list: 200, revokeOwn: 200 },
    globalAdmin: { create: 201, list: 200, revokeOwn: 200 },
    bea: { create: 404, list: 404, revokeOwn: 404 },
    vera2: { create: 403, list: 403, revokeOwn: 403 },
  };

  test.each(Object.entries(EXPECTED))("%s", async (name, want) => {
    const s = await seed();
    const client = s.people[name as keyof Seed["people"]];
    const ownerLink = await link(s.people.editor2, s.anchor.id);
    const create = await client.request("POST", "/share-links", { assetId: s.anchor.id });
    const list = await client.request("GET", `/assets/${s.anchor.id}/share-links`);
    // A link of the human themselves if they may create one; otherwise one by `eddi` (someone else's).
    const target = create.status === 201 ? create.body.id : ownerLink.id;
    const revoke = await client.request("POST", `/share-links/${target}/revoke`);
    expect([create.status, list.status, revoke.status]).toEqual([
      want.create,
      want.list,
      want.revokeOwn,
    ]);
    for (const res of [create, list, revoke].filter((r) => r.status === 403)) {
      expect(res.body.error.code).toBe("insufficient_role");
    }
    if (want.create === 404) {
      expect(create.body).toEqual(ASSET_404);
      expect(list.body).toEqual(ASSET_404);
      expect(revoke.body).toEqual(LINK_404);
    }
  });

  test("editor nowhere: 403 by the floor rule, even with an unknown asset and link", async () => {
    const s = await seed();
    const own = await link(s.people.editor, s.anchor.id);
    for (const client of [s.people.nora, s.people.viewer, s.people.commenter]) {
      for (const [path, body] of [
        ["/share-links", { assetId: s.anchor.id }],
        ["/share-links", { assetId: "does-not-exist" }],
        ["/share-links", {}],
        [`/share-links/${own.id}/revoke`, {}],
        ["/share-links/does-not-exist/revoke", {}],
      ] as const) {
        const res = await client.request("POST", path, body);
        expect([res.status, res.body.error.code], path).toEqual([403, "insufficient_role"]);
        expect(res.body.error.details.required).toBe("editor");
      }
    }
    // The list has the path rule: nora does not see the asset (404), vera and conny are below (403).
    expect((await s.people.nora.request("GET", `/assets/${s.anchor.id}/share-links`)).body).toEqual(
      ASSET_404,
    );
  });

  test("the same 404 for someone else's and an unknown asset or link; order validation, 404, 403", async () => {
    const s = await seed();
    const foreignLink = await link(s.people.bea, s.vault.id);
    const ownLink = await link(s.people.editor, s.anchor.id);
    const ed = s.people.editor;
    const foreign = await ed.request("POST", "/share-links", { assetId: s.vault.id });
    const unknown = await ed.request("POST", "/share-links", { assetId: "does-not-exist" });
    expect([foreign.status, foreign.body]).toEqual([404, ASSET_404]);
    expect([unknown.status, unknown.body]).toEqual([404, ASSET_404]);
    const foreignList = await ed.request("GET", `/assets/${s.vault.id}/share-links`);
    const unknownList = await ed.request("GET", "/assets/does-not-exist/share-links");
    expect([foreignList.status, foreignList.body]).toEqual([404, ASSET_404]);
    expect([unknownList.status, unknownList.body]).toEqual([404, ASSET_404]);
    const foreignRevoke = await ed.request("POST", `/share-links/${foreignLink.id}/revoke`);
    const unknownRevoke = await ed.request("POST", "/share-links/does-not-exist/revoke");
    expect([foreignRevoke.status, foreignRevoke.body]).toEqual([404, LINK_404]);
    expect([unknownRevoke.status, unknownRevoke.body]).toEqual([404, LINK_404]);
    // The other link is untouched.
    const theirs = (await s.people.bea.request("GET", `/assets/${s.vault.id}/share-links`)).body;
    expect(theirs.items[0]).toMatchObject({ id: foreignLink.id, state: "active" });

    // vera2: viewer in A, editor in B (the floor rule lets her through).
    const vera2 = s.people.vera2;
    const invalid = await vera2.request("POST", "/share-links", { assetId: s.anchor.id, label: 5 });
    expect(invalid.status).toBe(400);
    const hidden = await s
      .user("hanna", { projects: { [s.b.id]: "editor" } })
      .request("POST", "/share-links", { assetId: s.anchor.id, expiresInDays: 7 });
    expect([hidden.status, hidden.body]).toEqual([404, ASSET_404]);
    const below = await vera2.request("POST", "/share-links", { assetId: s.anchor.id });
    expect([below.status, below.body.error.code]).toEqual([403, "insufficient_role"]);
    const belowRevoke = await vera2.request("POST", `/share-links/${ownLink.id}/revoke`);
    expect([belowRevoke.status, belowRevoke.body.error.code]).toEqual([403, "insufficient_role"]);
    // For the global admin (sees everything) an unknown asset is the same 404.
    const admin = s.people.globalAdmin;
    expect(
      (await admin.request("POST", "/share-links", { assetId: "does-not-exist" })).body,
    ).toEqual(ASSET_404);
    expect((await admin.request("GET", "/assets/does-not-exist/share-links")).body).toEqual(
      ASSET_404,
    );
    expect((await admin.request("POST", "/share-links/does-not-exist/revoke")).body).toEqual(
      LINK_404,
    );
  });
});

describe("revoke", () => {
  test("creator, project admin and global admin may; another editor and a demoted creator may not", async () => {
    const s = await seed();
    const { editor, editor2, projectAdmin, globalAdmin } = s.people;
    const byPia = await link(editor, s.anchor.id);
    const byRobin = await link(editor, s.anchor.id);
    const byEd = await link(editor, s.anchor.id);
    const other = await editor2.request("POST", `/share-links/${byEd.id}/revoke`);
    expect([other.status, other.body.error.code]).toEqual([403, "insufficient_role"]);
    expect(other.body.error.details).toEqual({ required: "project_admin", role: "editor" });
    // They still see the link in the list.
    const seen = (await editor2.request("GET", `/assets/${s.anchor.id}/share-links`)).body;
    expect(seen.items.map((l: { id: string }) => l.id)).toContain(byEd.id);

    const pia = await projectAdmin.request("POST", `/share-links/${byPia.id}/revoke`);
    expect(pia.status).toBe(200);
    expect(pia.body).toMatchObject({
      id: byPia.id,
      state: "revoked",
      revokedBy: { id: projectAdmin.id, handle: "pia" },
      createdBy: { id: editor.id, handle: "ed" },
    });
    const robin = await globalAdmin.request("POST", `/share-links/${byRobin.id}/revoke`);
    expect(robin.body).toMatchObject({ state: "revoked", revokedBy: { handle: "robin" } });

    // The creator, now a viewer: no longer.
    s.join(editor.id, s.a.id, "viewer");
    const demoted = await editor.request("POST", `/share-links/${byEd.id}/revoke`);
    expect([demoted.status, demoted.body.error.code]).toEqual([403, "insufficient_role"]);
    s.join(editor.id, s.a.id, "editor");
    const own = await editor.request("POST", `/share-links/${byEd.id}/revoke`);
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ state: "revoked", revokedBy: { handle: "ed" } });
    expect(Object.keys(own.body).sort()).toEqual(
      [
        "createdAt",
        "createdBy",
        "expiresAt",
        "id",
        "label",
        "lastAccessedAt",
        "revokedAt",
        "revokedBy",
        "state",
        "version",
      ].sort(),
    );
  });

  test("a second revocation does not change revokedAt and revokedBy and writes no second row", async () => {
    const s = await seed();
    const created = await link(s.people.editor, s.anchor.id);
    const first = await s.people.editor.request("POST", `/share-links/${created.id}/revoke`);
    const rowsAfterFirst = auditRows(s).length;
    await new Promise((r) => setTimeout(r, 5));
    const second = await s.people.projectAdmin.request("POST", `/share-links/${created.id}/revoke`);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(auditRows(s).length).toBe(rowsAfterFirst);
  });

  test("suspended link: suspended in the list, active again after the role is given back", async () => {
    const s = await seed();
    const created = await link(s.people.editor, s.anchor.id);
    removeMember(s.db, s.a.id, s.people.editor.id);
    const list = async () =>
      (await s.people.projectAdmin.request("GET", `/assets/${s.anchor.id}/share-links`)).body.items;
    expect((await list())[0]).toMatchObject({ id: created.id, state: "suspended" });
    s.join(s.people.editor.id, s.a.id, "editor");
    expect((await list())[0]).toMatchObject({ id: created.id, state: "active" });
  });
});

describe("Audit", () => {
  test("exactly one row per creation and revocation; a failed creation none and no link", async () => {
    const s = await seed();
    const before = auditRows(s).length;
    expect(
      (await s.people.editor.request("POST", "/share-links", { assetId: s.empty.id })).status,
    ).toBe(422);
    expect(auditRows(s).length).toBe(before);
    const created = await link(s.people.editor, s.anchor.id, { label: "Studio Foo" });
    await s.people.editor.request("POST", `/share-links/${created.id}/revoke`);
    const rows = auditRows(s).slice(before);
    expect(
      rows.map((r) => [r.action, r.actor_id, r.project_id, r.target_type, r.target_id]),
    ).toEqual([
      ["share_link.created", s.people.editor.id, s.a.id, "share_link", created.id],
      ["share_link.revoked", s.people.editor.id, s.a.id, "share_link", created.id],
    ]);
    expect(rows.map((r) => r.target_ref)).toEqual(["moonbase/anchor", "moonbase/anchor"]);
    expect(JSON.parse(rows[0]?.details ?? "")).toEqual({
      versionNumber: 1,
      expiresAt: created.expiresAt,
    });
    expect(JSON.parse(rows[1]?.details ?? "")).toEqual({});
    expect(
      (s.db.$client.prepare("SELECT count(*) AS n FROM share_links").get() as { n: number }).n,
    ).toBe(1);
  });
});

describe("disabling revokes (via POST /accounts/{id}/disable)", () => {
  const states = async (s: Seed) =>
    (
      await s.people.globalAdmin.request("GET", `/assets/${s.anchor.id}/share-links`)
    ).body.items.map((l: { id: string; state: string; revokedBy: { handle: string } | null }) => [
      l.id,
      l.state,
      l.revokedBy?.handle ?? null,
    ]);

  test("admin session: all active links of the human, revokedBy the admin; re-enabling does not bring them back", async () => {
    const s = await seed();
    const mine = await link(s.people.editor, s.anchor.id);
    const done = await link(s.people.editor, s.anchor.id);
    await s.people.editor.request("POST", `/share-links/${done.id}/revoke`);
    const theirs = await link(s.people.editor2, s.anchor.id);
    const before = auditRows(s).length;
    const res = await s.people.globalAdmin.request(
      "POST",
      `/accounts/${s.people.editor.id}/disable`,
    );
    expect(res.status).toBe(200);
    expect(await states(s)).toEqual([
      [theirs.id, "active", null],
      [done.id, "revoked", "ed"],
      [mine.id, "revoked", "robin"],
    ]);
    const rows = auditRows(s).slice(before);
    expect(rows.map((r) => [r.action, r.target_id])).toEqual([
      ["share_link.revoked", mine.id],
      ["user.disabled", s.people.editor.id],
    ]);
    expect(JSON.parse(rows[1]?.details ?? "")).toMatchObject({ revokedShareLinks: 1 });
    expect(
      (await s.people.globalAdmin.request("POST", `/accounts/${s.people.editor.id}/enable`)).status,
    ).toBe(200);
    expect((await states(s))[2]).toEqual([mine.id, "revoked", "robin"]);
  });

  test("admin token: revokedBy stays empty", async () => {
    const s = await seed();
    const mine = await link(s.people.editor, s.anchor.id);
    expect((await s.api("POST", `/accounts/${s.people.editor.id}/disable`)).status).toBe(200);
    expect(await states(s)).toEqual([[mine.id, "revoked", null]]);
  });

  test("if disabling fails (last admin), the link stays active", async () => {
    const s = await seed();
    const mine = await link(s.people.globalAdmin, s.anchor.id);
    const res = await s.api("POST", `/accounts/${s.people.globalAdmin.id}/disable`);
    expect([res.status, res.body.error.code]).toEqual([409, "last_admin"]);
    expect(await states(s)).toEqual([[mine.id, "active", null]]);
  });
});
