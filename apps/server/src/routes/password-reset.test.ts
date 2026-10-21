// Passwort-Reset-Links über HTTP (F-71, ADR 0017, #201): ausstellen per `POST /accounts/{id}/password-reset`,
// nachschlagen und einlösen über die öffentlichen Routen der Konto-Links. Dieselben Eigenschaften wie bei Einladungen
// (#196): Einmaligkeit, Ablauf, Rollback, ein Body für alle ungültigen Zustände, Origin-Prüfung, Token nie im Log.
import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { pino } from "pino";
import { describe, expect, test, vi } from "vitest";
import { TEST_PUBLIC_URL, testApp } from "../testing.ts";

const OLD_PASSWORD = "acht-zei";
// Argon2id von „acht-zei“, vorab erzeugt (wie in `auth.test.ts`): Der Server hängt nicht selbst an @node-rs/argon2.
// Den Zähler um `hash` (billig vor teuer) prüft `account-links.test.ts` in core.
const OLD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$q42s7EReP5lCjilLze+RCQ$oXo3m/cHqvTJMEftBR1t9Wt5HY1fXlsTYkc7VGlOvaM";
const PASSWORD = "ein-langes-passwort-123";
const FOREIGN = "https://boese.example";
const HOUR = 60 * 60 * 1000;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

type PublicOptions = { cookie?: string; origin?: string | null };
type Created = { id: string; url: string; token: string; expiresAt: string; revokedTokens: number };

async function setUp(options: Parameters<typeof testApp>[0] = {}) {
  const t = testApp(options);
  const admin = t.user("rainer", { isAdmin: true });
  // Mit Passwort-Hash: Nur so zählt ein Admin für `last_admin`, und Anna kann sich anmelden (altes 8-Zeichen-Passwort).
  const anna = t.user("anna");
  t.db.$client
    .prepare("UPDATE users SET password_hash = ? WHERE id IN (?, ?)")
    .run(OLD_HASH, admin.id, anna.id);
  t.db.$client.prepare("UPDATE users SET name = 'Anna' WHERE id = ?").run(anna.id);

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
    pub("/account-links/redeem", { token, password: PASSWORD, ...body }, opts);
  const login = (handle: string, password: string) => pub("/auth/login", { handle, password });
  /** Stellt mit der Admin-Session einen Reset-Link aus. */
  async function issue(userId = anna.id, body: Record<string, unknown> = {}) {
    const res = await admin.request("POST", `/accounts/${userId}/password-reset`, body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as Created;
  }
  const linkRow = (id: string) =>
    t.db.$client.prepare("SELECT * FROM account_links WHERE id = ?").get(id) as Record<
      string,
      unknown
    >;
  const sessionsOf = (userId: string) =>
    (
      t.db.$client.prepare("SELECT count(*) AS n FROM sessions WHERE user_id = ?").get(userId) as {
        n: number;
      }
    ).n;
  const me = async (cookie: string) =>
    (await t.app.request("/api/v1/auth/me", { headers: { Cookie: cookie } })).status;
  return { ...t, admin, anna, pub, lookup, redeem, login, issue, linkRow, sessionsOf, me };
}

describe("Ausstellen", () => {
  test("201 mit rst_-Token, Link auf die Annahme-Seite, Standardlaufzeit 24 Stunden", async () => {
    const t = await setUp();
    const before = Date.now();
    const created = await t.issue();
    expect(created.token).toMatch(/^rst_[A-Za-z0-9_-]{43}$/);
    expect(created.url).toBe(`${TEST_PUBLIC_URL}/einladung#t=${created.token}`);
    expect(created.revokedTokens).toBe(0);
    const expires = new Date(created.expiresAt).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + 24 * HOUR);
    expect(expires).toBeLessThan(before + 24 * HOUR + 60_000);
    expect(t.linkRow(created.id)).toMatchObject({
      kind: "reset",
      user_id: t.anna.id,
      created_by: t.admin.id,
      token_sha256: sha256(created.token),
    });
    expect(Object.keys(created).sort()).toEqual(
      ["expiresAt", "id", "revokedTokens", "token", "url"].sort(),
    );
    const hours = (await t.issue(t.anna.id, { expiresInHours: 168 })).expiresAt;
    expect(new Date(hours).getTime()).toBeGreaterThanOrEqual(before + 168 * HOUR);
  });

  test("Agent und unbekannte ID 404, deaktiviertes Konto 409 account_disabled, Laufzeit 0 und 169 400", async () => {
    const t = await setUp();
    const bot = t.agent("comfy-bot");
    const zora = t.user("zora");
    await t.api("POST", `/accounts/${zora.id}/disable`);
    for (const [path, body, expected] of [
      [`/accounts/${bot.id}/password-reset`, {}, [404, "not_found"]],
      ["/accounts/nope/password-reset", {}, [404, "not_found"]],
      [`/accounts/${zora.id}/password-reset`, {}, [409, "account_disabled"]],
      [`/accounts/${t.anna.id}/password-reset`, { expiresInHours: 0 }, [400, "validation_failed"]],
      [
        `/accounts/${t.anna.id}/password-reset`,
        { expiresInHours: 169 },
        [400, "validation_failed"],
      ],
      [
        `/accounts/${t.anna.id}/password-reset`,
        { expiresInHours: 1.5 },
        [400, "validation_failed"],
      ],
      [`/accounts/${t.anna.id}/password-reset`, { handle: "x" }, [400, "validation_failed"]],
    ] as const) {
      const res = await t.admin.request("POST", path, body);
      expect([res.status, res.body.error.code], `${path} ${JSON.stringify(body)}`).toEqual(
        expected,
      );
    }
    expect(
      t.db.$client.prepare("SELECT count(*) AS n FROM account_links").get() as { n: number },
    ).toEqual({ n: 0 });
  });

  test("Betrachter und Projekt-Admin 403 admin_required, API-Token 403 token_not_allowed, das Admin-Token geht", async () => {
    const t = await setUp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const viewer = t.user("vera", { projects: { [project.slug]: "viewer" } });
    const projectAdmin = t.user("paula", { projects: { [project.slug]: "project_admin" } });
    const path = `/accounts/${t.anna.id}/password-reset`;
    for (const who of [viewer, projectAdmin]) {
      const res = await who.request("POST", path, {});
      expect([res.status, res.body.error.code]).toEqual([403, "admin_required"]);
    }
    for (const client of [t.token(t.admin.id), t.token(t.anna.id)]) {
      const res = await client.request("POST", path, {});
      expect([res.status, res.body.error.code]).toEqual([403, "token_not_allowed"]);
    }
    const byToken = await t.api("POST", path, {});
    expect(byToken.status).toBe(201);
    expect(t.linkRow(byToken.body.id).created_by).toBeNull();
  });

  test("ein zweiter Link widerruft den ersten; GET /accounts zeigt resetLink nur für den offenen", async () => {
    const t = await setUp();
    const first = await t.issue();
    const second = await t.issue();
    expect([
      (await t.lookup(first.token)).status,
      (await t.lookup(first.token)).body.error.code,
    ]).toEqual([404, "link_invalid"]);
    expect((await t.lookup(second.token)).status).toBe(200);
    const open = t.db.$client
      .prepare(
        "SELECT count(*) AS n FROM account_links WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL",
      )
      .get(t.anna.id);
    expect(open).toEqual({ n: 1 });

    const accounts = async () => {
      const res = await t.admin.request("GET", "/accounts");
      return new Map(
        (res.body.items as { handle: string; resetLink: unknown }[]).map((a) => [a.handle, a]),
      );
    };
    const list = await accounts();
    expect(list.get("anna")?.resetLink).toEqual({ expiresAt: second.expiresAt });
    expect(list.get("rainer")?.resetLink).toBeNull();
    expect(JSON.stringify([...list.values()])).not.toContain(second.token);

    expect((await t.redeem(second.token)).status).toBe(200);
    expect((await accounts()).get("anna")?.resetLink).toBeNull();
  });

  test("revokeTokens: alle persönlichen Tokens sofort ungültig, auch ihre vorsignierten URLs; ohne Schalter bleiben sie", async () => {
    const t = await setUp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    t.join(t.anna, project.id, "editor");
    const asset = (await t.api("POST", "/assets", { project: project.id, name: "Anker" })).body;
    const a = t.token(t.anna.id);
    const b = t.token(t.anna.id);
    const old = t.token(t.anna.id);
    await t.anna.request("POST", `/tokens/${old.id}/revoke`, {});
    const foreign = t.token(t.admin.id);
    const intent = await a.request("POST", "/upload-intents", {
      target: { kind: "version", assetId: asset.id },
      path: "bild.txt",
    });
    expect(intent.status, JSON.stringify(intent.body)).toBe(201);

    expect((await t.issue()).revokedTokens).toBe(0);
    expect((await a.request("GET", "/auth/me")).status).toBe(200);

    expect((await t.issue(t.anna.id, { revokeTokens: true })).revokedTokens).toBe(2);
    for (const client of [a, b]) expect((await client.request("GET", "/auth/me")).status).toBe(401);
    expect((await foreign.request("GET", "/auth/me")).status).toBe(200);
    const { pathname, search } = new URL(intent.body.url);
    const put = await t.app.request(pathname + search, { method: "PUT", body: "Inhalt" });
    expect(put.status).toBe(403);
    expect(((await put.json()) as { error: { code: string } }).error.code).toBe(
      "issuer_not_authorized",
    );
  });
});

describe("Nachschlagen und Einlösen", () => {
  test("der ganze Ablauf: lookup, redeem 200 mit Cookie, altes Passwort ungültig, frühere Sessions beendet", async () => {
    const t = await setUp();
    const otherBrowser = t.user("otto");
    const annaSession = (await t.login("anna", OLD_PASSWORD)).cookie;
    expect(await t.me(annaSession)).toBe(200);
    expect(await t.me(t.anna.cookie)).toBe(200);
    const created = await t.issue();

    const looked = await t.lookup(created.token);
    expect(looked.status).toBe(200);
    expect(looked.body).toEqual({
      kind: "reset",
      expiresAt: created.expiresAt,
      account: { handle: "anna", name: "Anna" },
    });
    expect(t.linkRow(created.id).used_at).toBeNull();

    const res = await t.redeem(
      created.token,
      {},
      { cookie: otherBrowser.cookie, origin: TEST_PUBLIC_URL },
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: t.anna.id,
      handle: "anna",
      name: "Anna",
      kind: "human",
      isAdmin: false,
    });
    expect(res.setCookie).toMatch(/^kiste_session=[^;]+;/);
    expect(await t.me(res.cookie)).toBe(200);
    // Alle früheren Sessions des Kontos enden; die Session des Browsers (otto) auch, wie bei Einladungen.
    expect(await t.me(annaSession)).toBe(401);
    expect(await t.me(t.anna.cookie)).toBe(401);
    expect(await t.me(otherBrowser.cookie)).toBe(401);
    expect(t.sessionsOf(t.anna.id)).toBe(1);
    expect((await t.login("anna", OLD_PASSWORD)).status).toBe(401);
    expect((await t.login("anna", PASSWORD)).status).toBe(200);
    expect(t.linkRow(created.id)).toMatchObject({ used_by: t.anna.id });
    // Ein zweites Mal geht nicht.
    expect((await t.redeem(created.token)).status).toBe(404);
  });

  test("handle oder name im Body 422 invalid; mit ungültigem Token und handle 404 link_invalid", async () => {
    const t = await setUp();
    const created = await t.issue();
    for (const body of [{ handle: "anna" }, { name: "Anna" }, { handle: "neu", name: "Neu" }]) {
      const res = await t.redeem(created.token, body);
      expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual([422, "invalid"]);
    }
    const res = await t.redeem("rst_unbekannt", { handle: "anna" });
    expect([res.status, res.body.error.code]).toEqual([404, "link_invalid"]);
    expect(t.linkRow(created.id).used_at).toBeNull();
    expect((await t.redeem(created.token)).status).toBe(200);
  });

  test("ungültiges Token, zu kurzes Passwort und ein handle im Body ändern nichts (Argon2-Zähler: core)", async () => {
    const t = await setUp();
    const created = await t.issue();
    const stored = () =>
      t.db.$client.prepare("SELECT password_hash FROM users WHERE id = ?").get(t.anna.id);
    const before = stored();
    expect((await t.redeem("rst_unbekannt")).status).toBe(404);
    expect((await t.redeem(created.token, { handle: "anna" })).status).toBe(422);
    const short = await t.redeem(created.token, { password: "elf-zeichen" });
    expect([short.status, short.body.error.code]).toEqual([400, "validation_failed"]);
    expect(stored()).toEqual(before);
    expect(t.linkRow(created.id).used_at).toBeNull();
    expect((await t.redeem(created.token)).status).toBe(200);
    expect(stored()).not.toEqual(before);
  });

  test("Passwort mindestens 12 Zeichen; ein Konto mit altem 8-Zeichen-Passwort lässt sich zurücksetzen", async () => {
    const t = await setUp();
    expect((await t.login("anna", OLD_PASSWORD)).status).toBe(200);
    const created = await t.issue();
    const short = await t.redeem(created.token, { password: "a".repeat(11) });
    expect([short.status, short.body.error.code]).toEqual([400, "validation_failed"]);
    expect((await t.redeem(created.token, { password: "a".repeat(12) })).status).toBe(200);
    expect((await t.login("anna", "a".repeat(12))).status).toBe(200);
  });

  test("Sperre aufgehoben: nach 10 Fehlversuchen (429) und dem Einlösen geht der Login sofort", async () => {
    const t = await setUp();
    for (let i = 0; i < 10; i++) expect((await t.login("anna", `falsch-${i}`)).status).toBe(401);
    expect((await t.login("anna", OLD_PASSWORD)).status).toBe(429);
    const created = await t.api("POST", `/accounts/${t.anna.id}/password-reset`, {});
    expect((await t.redeem(created.body.token)).status).toBe(200);
    expect((await t.login("anna", PASSWORD)).status).toBe(200);
  });

  test("Deaktivieren widerruft den offenen Link, Aktivieren belebt ihn nicht", async () => {
    const t = await setUp();
    const created = await t.issue();
    expect((await t.admin.request("POST", `/accounts/${t.anna.id}/disable`, {})).status).toBe(200);
    expect(t.linkRow(created.id).revoked_at).not.toBeNull();
    expect((await t.lookup(created.token)).status).toBe(404);
    expect((await t.admin.request("POST", `/accounts/${t.anna.id}/enable`, {})).status).toBe(200);
    expect((await t.lookup(created.token)).status).toBe(404);
    expect((await t.redeem(created.token)).status).toBe(404);
  });

  test("direkt in der Datenbank deaktiviert (ohne Widerruf): lookup und redeem 404", async () => {
    const t = await setUp();
    const created = await t.issue();
    t.db.$client
      .prepare("UPDATE users SET disabled_at = ? WHERE id = ?")
      .run(Date.now(), t.anna.id);
    expect(t.linkRow(created.id).revoked_at).toBeNull();
    for (const res of [await t.lookup(created.token), await t.redeem(created.token)]) {
      expect([res.status, res.body.error.code]).toEqual([404, "link_invalid"]);
    }
    expect(t.linkRow(created.id).used_at).toBeNull();
  });

  test("zwei parallele Einlösungen: 200 und 404, genau eine neue Session", async () => {
    const t = await setUp();
    const created = await t.issue();
    const results = await Promise.all([
      t.redeem(created.token),
      t.redeem(created.token, { password: "ein-anderes-passwort" }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(t.sessionsOf(t.anna.id)).toBe(1);
  });

  test("Ablaufgrenze: bei expires_at abgelaufen, eine Millisekunde früher gültig", async () => {
    const t = await setUp();
    const created = await t.issue(t.anna.id, { expiresInHours: 1 });
    const at = Date.parse(created.expiresAt);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(at);
      expect((await t.lookup(created.token)).status).toBe(404);
      expect((await t.redeem(created.token)).status).toBe(404);
      vi.setSystemTime(at - 1);
      expect((await t.lookup(created.token)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  test("scheitert etwas nach dem Claim, rollt alles zurück und der Link bleibt gültig", async () => {
    const t = await setUp();
    const created = await t.issue();
    t.db.$client.exec(`CREATE TRIGGER fail_reset BEFORE UPDATE OF password_hash ON users
      BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
    expect((await t.redeem(created.token)).status).toBe(500);
    t.db.$client.exec("DROP TRIGGER fail_reset");
    expect(t.linkRow(created.id).used_at).toBeNull();
    expect(await t.me(t.anna.cookie)).toBe(200);
    expect((await t.login("anna", OLD_PASSWORD)).status).toBe(200);
    expect((await t.redeem(created.token)).status).toBe(200);
  });

  test("unbekannt, benutzt, abgelaufen und widerrufen: identischer 404-Body, gleich dem der Einladungen", async () => {
    const t = await setUp();
    const used = await t.issue(t.user("bert").id);
    expect((await t.redeem(used.token)).status).toBe(200);
    // Der zweite Link widerruft den ersten; der zweite läuft danach ab, ohne widerrufen zu sein.
    const revoked = await t.issue();
    const expired = await t.issue();
    t.db.$client
      .prepare("UPDATE account_links SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 1, expired.id);
    expect(t.linkRow(revoked.id).revoked_at).not.toBeNull();
    expect(t.linkRow(expired.id).revoked_at).toBeNull();
    const invitation = (await t.api("POST", "/invitations", {})).body;
    await t.api("POST", `/invitations/${invitation.id}/revoke`);
    const tokens = ["rst_unbekannt", used.token, expired.token, revoked.token, invitation.token];
    for (const call of [t.lookup, (token: string) => t.redeem(token)]) {
      const responses = await Promise.all(tokens.map((token) => call(token)));
      for (const res of responses) expect(res.status).toBe(404);
      expect(responses[0]?.body.error.code).toBe("link_invalid");
      for (const res of responses) expect(res.body).toEqual(responses[0]?.body);
    }
  });

  test("fremder Origin 403 und der Link bleibt unverbraucht", async () => {
    const t = await setUp();
    const created = await t.issue();
    for (const opts of [{ origin: FOREIGN }, { origin: FOREIGN, cookie: t.anna.cookie }]) {
      for (const res of [
        await t.lookup(created.token, opts),
        await t.redeem(created.token, {}, opts),
      ]) {
        expect([res.status, res.body.error.code], JSON.stringify(opts)).toEqual([403, "forbidden"]);
      }
    }
    expect(t.linkRow(created.id).used_at).toBeNull();
    expect((await t.login("anna", OLD_PASSWORD)).status).toBe(200);
    expect((await t.redeem(created.token)).status).toBe(200);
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
  const t = await setUp({ logger: pino({ level: "trace" }, sink) });
  const created = await t.issue();
  const responses: string[] = [];
  const keep = async <R extends { text: string }>(p: Promise<R>) => {
    const res = await p;
    responses.push(res.text);
    return res;
  };
  await keep(t.lookup(created.token));
  await keep(t.lookup(created.token, { origin: FOREIGN }));
  await keep(t.redeem(created.token, { handle: "anna" }));
  await keep(t.redeem(created.token, { password: "kurz" }));
  expect((await keep(t.redeem(created.token))).status).toBe(200);
  await keep(t.redeem(created.token));
  responses.push(JSON.stringify((await t.admin.request("GET", "/accounts")).body));

  expect(log).toContain("/api/v1/account-links/redeem");
  expect(log).toContain("/password-reset");
  expect(log).not.toContain(created.token);
  expect(log).not.toContain(created.token.slice(4));
  expect(log).not.toContain(sha256(created.token));
  for (const text of responses) {
    expect(text).not.toContain(created.token.slice(4));
    expect(text).not.toContain(sha256(created.token));
  }
});
