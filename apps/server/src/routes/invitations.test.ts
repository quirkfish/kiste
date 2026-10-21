// Einladungen über HTTP (F-71, ADR 0017): Admin-Routen, öffentliche Routen `lookup` und `redeem`, ein Body für alle
// ungültigen Zustände, kein Handle-Orakel, Origin-Prüfung, Token nie im Log und nie in einer anderen Antwort.
import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { newId } from "@kiste/core";
import { pino } from "pino";
import { describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, testApp } from "../testing.ts";

const PASSWORD = "ein-langes-passwort-123";
const FOREIGN = "https://boese.example";
const DAY = 24 * 60 * 60 * 1000;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

type PublicOptions = { cookie?: string; origin?: string | null };

function setUp(options: Parameters<typeof testApp>[0] = {}) {
  const t = testApp(options);
  const admin = t.user("rainer", { isAdmin: true });

  /** Request ohne Anmeldung, wie ein Browser ohne Session (Origin nur auf Wunsch). */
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
      // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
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
  /** Stellt mit der Admin-Session eine Einladung aus und liefert die Antwort (mit `token` und `url`). */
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

/** Eine Einladung direkt in der Datenbank, für Zustände ohne Route (abgelaufen, vor dem Setup). */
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

describe("Ausstellen und Verwalten", () => {
  test("Admin-Session: 201 mit Token, Link aus KISTE_PUBLIC_URL und Standardlaufzeit 7 Tage", async () => {
    const t = setUp();
    const before = Date.now();
    const created = await t.invite({ note: "für Anna" });
    expect(created.token).toMatch(/^inv_[A-Za-z0-9_-]{43}$/);
    expect(created.url).toBe(`${TEST_PUBLIC_URL}/einladung#t=${created.token}`);
    const expires = new Date(created.expiresAt).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + 7 * DAY);
    expect(expires).toBeLessThan(before + 7 * DAY + 60_000);
    expect(created).toMatchObject({ status: "pending", note: "für Anna", usedBy: null });
    expect(t.linkRow(created.id).created_by).toBe(t.admin.id);
  });

  test("Nicht-Admins 403 admin_required, API-Tokens 403 token_not_allowed, das Admin-Token geht", async () => {
    const t = setUp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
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

  test("400 für isAdmin, handle, eine andere Laufzeit, eine lange Notiz, eine fremde Rolle und über 100 Projekte", async () => {
    const t = setUp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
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

  test("vor dem Setup: 409 setup_required und nichts angelegt; eine eingefügte Einladung löst nicht ein", async () => {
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

  test("kein Idempotency-Key: zweimal derselbe Schlüssel ergibt zwei Einladungen und keine gespeicherte Antwort", async () => {
    const t = setUp();
    const post = () =>
      t.app.request("/api/v1/invitations", {
        method: "POST",
        headers: {
          Cookie: t.admin.cookie,
          Origin: TEST_PUBLIC_URL,
          "Content-Type": "application/json",
          "Idempotency-Key": "einmal",
        },
        body: "{}",
      });
    const first = (await (await post()).json()) as { id: string; token: string };
    const second = (await (await post()).json()) as { id: string; token: string };
    expect(first.id).not.toBe(second.id);
    expect(first.token).not.toBe(second.token);
    expect(t.count("SELECT count(*) AS n FROM idempotency_keys")).toBe(0);
  });

  test("Mitgliedschaften per ID und Slug, archiviert zählt; nach der Annahme beide mit Rolle", async () => {
    const t = setUp();
    const a = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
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

  test("doppeltes und unbekanntes Projekt: 422", async () => {
    const t = setUp();
    const a = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    for (const memberships of [
      [
        { project: a.id, role: "editor" },
        { project: a.slug, role: "viewer" },
      ],
      [{ project: "gibt-es-nicht", role: "viewer" }],
    ]) {
      const res = await t.admin.request("POST", "/invitations", { memberships });
      expect([res.status, res.body.error.code]).toEqual([422, "invalid"]);
    }
    expect((await t.admin.request("GET", "/invitations")).body.items).toEqual([]);
  });

  test("die Liste: neueste zuerst, Status in allen vier Zuständen, Aussteller, Konto, Projekte; nie Token oder Hash", async () => {
    const t = setUp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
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
      createdBy: { id: t.admin.id, handle: "rainer" },
      usedBy: { id: anna.id, handle: "anna", kind: "human" },
      memberships: [
        { project: { id: project.id, slug: project.slug, name: "Space Boys" }, role: "commenter" },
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

  test("Widerrufen ist idempotent, ein benutzter Link bleibt benutzt, eine unbekannte ID ist 404", async () => {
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

describe("Nachschlagen", () => {
  test("liefert genau kind, expiresAt, suggestedName und invitedBy und verbraucht nichts", async () => {
    const t = setUp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const created = await t.invite({
      note: "geheime Notiz",
      suggestedName: "Anna Beispiel",
      memberships: [{ project: project.id, role: "editor" }],
    });
    for (let i = 0; i < 3; i++) {
      const res = await t.lookup(created.token);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        kind: "invite",
        expiresAt: created.expiresAt,
        suggestedName: "Anna Beispiel",
        invitedBy: { handle: "rainer", name: "rainer" },
      });
    }
    expect(t.linkRow(created.id).used_at).toBeNull();
    // Ohne Namensvorschlag und mit dem Admin-Token als Aussteller.
    const byToken = (await t.api("POST", "/invitations", {})).body;
    expect((await t.lookup(byToken.token)).body).toEqual({
      kind: "invite",
      expiresAt: byToken.expiresAt,
      invitedBy: null,
    });
  });
});

describe("Annahme", () => {
  test("legt einen Menschen ohne Admin-Recht an, normalisiert den Handle und meldet an", async () => {
    const t = setUp({ publicUrl: "https://kiste.example" });
    // Die Session-Hilfe schickt den Origin von TEST_PUBLIC_URL; hier stellt das Admin-Token aus.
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
    expect(res.setCookie).toMatch(/^kiste_session=[^;]+;/);
    for (const attribute of ["HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=2592000", "Secure"]) {
      expect(res.setCookie).toContain(attribute);
    }
    const me = await t.app.request("/api/v1/auth/me", { headers: { Cookie: res.cookie } });
    expect(((await me.json()) as { user: { handle: string } }).user.handle).toBe("anna");
    expect(t.linkRow(created.id)).toMatchObject({ used_by: res.body.id });
  });

  test("ohne https kein Secure", async () => {
    const t = setUp();
    const res = await t.redeem((await t.invite()).token);
    expect(res.status).toBe(201);
    expect(res.setCookie).not.toContain("Secure");
  });

  test("beendet die Session des Cookies und legt eine neue an", async () => {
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

  test("zwei parallele Annahmen desselben Links: 201 und 404, genau eine Session", async () => {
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

  test("vergebener Handle: 409, kein Benutzer, keine Session, der Link bleibt gültig", async () => {
    const t = setUp();
    const created = await t.invite();
    const sessionsBefore = t.count("SELECT count(*) AS n FROM sessions");
    const usersBefore = t.count("SELECT count(*) AS n FROM users");
    const res = await t.redeem(created.token, { handle: "rainer" });
    expect([res.status, res.body.error.code]).toEqual([409, "handle_taken"]);
    expect(res.setCookie).toBe("");
    expect(t.linkRow(created.id).used_at).toBeNull();
    expect(t.count("SELECT count(*) AS n FROM users")).toBe(usersBefore);
    expect(t.count("SELECT count(*) AS n FROM sessions")).toBe(sessionsBefore);
    expect((await t.redeem(created.token, { handle: "anna" })).status).toBe(201);
  });

  test("widerrufen oder abgelaufen zwischen Nachschlagen und Annahme: 404", async () => {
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

  test("unbekannt, benutzt, abgelaufen und widerrufen: 404 link_invalid mit identischem Body", async () => {
    const t = setUp();
    const used = await t.invite();
    await t.redeem(used.token, { handle: "erste" });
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

  test("eine Reset-Zeile ist bis #201 ungültig", async () => {
    const t = setUp();
    insertLink(t.db, "rst_token", { kind: "reset", userId: t.admin.id });
    expect((await t.lookup("rst_token")).body.error.code).toBe("link_invalid");
    expect((await t.redeem("rst_token")).body.error.code).toBe("link_invalid");
  });

  test("kein Handle-Orakel: mit ungültigem Token immer 404, mit gültigem 409, 422 und 422 invalid", async () => {
    const t = setUp();
    for (const body of [{ handle: "rainer" }, { handle: "admin" }, { handle: undefined }]) {
      const res = await t.redeem("inv_unbekannt", body);
      expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual([
        404,
        "link_invalid",
      ]);
    }
    const { token } = await t.invite();
    for (const [body, expected] of [
      [{ handle: "rainer" }, [409, "handle_taken"]],
      [{ handle: "admin" }, [422, "handle_reserved"]],
      [{ handle: undefined }, [422, "invalid"]],
      [{ name: undefined }, [422, "invalid"]],
    ] as const) {
      const res = await t.redeem(token, body);
      expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual(expected);
    }
    expect(t.userByHandle("anna")).toBeUndefined();
  });

  test("fremder Origin 403 und der Link bleibt unverbraucht; Cookie ohne Origin 403; ohne beides wird bearbeitet", async () => {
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
    // curl: weder Cookie noch Origin.
    expect((await t.lookup(created.token)).status).toBe(200);
    expect((await t.redeem(created.token)).status).toBe(201);
  });
});

test("das Token steht in keiner Logzeile und in keiner Antwort außer der des Ausstellens", async () => {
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
  await keep(t.redeem(created.token, { handle: "rainer" }));
  const tooLong = `${created.token}${"x".repeat(201 - created.token.length)}`;
  expect(tooLong).toHaveLength(201);
  const validation = await keep(t.lookup(tooLong));
  expect([validation.status, validation.body.error.code]).toEqual([400, "validation_failed"]);
  await keep(t.redeem(tooLong));
  // Ein zu kurzes Passwort mit gültigem Token: auch die Details von `validation_failed` nennen es nicht.
  await keep(t.redeem(created.token, { password: "kurz" }));
  expect((await keep(t.redeem(created.token))).status).toBe(201);
  await keep(t.redeem(created.token, { handle: "zweite" }));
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
