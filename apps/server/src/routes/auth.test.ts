import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { newId } from "@kiste/core";
import { createProject, schema, setMember } from "@kiste/core/db";
import { afterEach, describe, expect, test, vi } from "vitest";
import { pathObject } from "../access.ts";
import { ROUTE_ACCESS } from "../scopes.ts";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

const ADMIN = { handle: "rainer", name: "Rainer", password: "geheim-genug" };
const FOREIGN = "https://boese.example";

type Options = { cookie?: string; origin?: string | null; bearer?: string; body?: unknown };

/** Fake-Browser: schickt Cookie und (standardmäßig) den eigenen Origin mit. */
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
      // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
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

describe("Ersteinrichtung", () => {
  test("geht genau einmal und nur mit gültigem Admin-Token", async () => {
    const { http, setup } = setUp();
    expect((await http("GET", "/setup")).body).toEqual({ required: true });

    expect((await http("POST", "/setup", { body: ADMIN })).status).toBe(401);
    expect((await http("POST", "/setup", { bearer: "falsch", body: ADMIN })).status).toBe(401);

    const first = await setup();
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ handle: "rainer", name: "Rainer", isAdmin: true });
    // Gleich angemeldet
    expect((await http("GET", "/auth/me", { cookie: first.cookie })).body.user.handle).toBe(
      "rainer",
    );

    const second = await setup();
    expect(second.status).toBe(409);
    expect((await http("GET", "/setup")).body).toEqual({ required: false });
  });

  test("normalisiert den Handle und lehnt ungültige ab", async () => {
    const { http } = setUp();
    const bad = await http("POST", "/setup", {
      bearer: TEST_TOKEN,
      body: { ...ADMIN, handle: "rainer wiegand" },
    });
    expect(bad.status).toBe(400);
    const ok = await http("POST", "/setup", {
      bearer: TEST_TOKEN,
      body: { ...ADMIN, handle: " Rainer " },
    });
    expect(ok.body.handle).toBe("rainer");
  });
});

describe("Regeln für neue Konten (ADR 0017)", () => {
  test("Setup mit dem Handle eines Agenten: 409 `handle_taken` statt 500; danach geht er mit anderem Handle", async () => {
    const { http, api, setup } = setUp();
    expect((await api("POST", "/agents", { handle: "rainer", name: "Bot" })).status).toBe(201);
    const taken = await setup();
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe("handle_taken");
    expect((await http("GET", "/setup")).body).toEqual({ required: true });

    const ok = await http("POST", "/setup", {
      bearer: TEST_TOKEN,
      body: { ...ADMIN, handle: "rainer-w" },
    });
    expect(ok.status).toBe(201);
    const second = await http("POST", "/setup", {
      bearer: TEST_TOKEN,
      body: { ...ADMIN, handle: "noch-einer" },
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("conflict");
  });

  test("POST /agents: gesperrter Handle 422 `handle_reserved`, vergebener 409 `handle_taken`", async () => {
    const { api, setup } = setUp();
    await setup();
    const reserved = await api("POST", "/agents", { handle: "team", name: "Team" });
    expect(reserved.status).toBe(422);
    expect(reserved.body.error.code).toBe("handle_reserved");
    expect((await api("POST", "/agents", { handle: "bot", name: "Bot" })).status).toBe(201);
    for (const handle of ["bot", "rainer"]) {
      const taken = await api("POST", "/agents", { handle, name: "X" });
      expect(taken.status).toBe(409);
      expect(taken.body.error.code).toBe("handle_taken");
    }
  });

  test("Setup und Passwortwechsel: 11 Zeichen 400 `validation_failed`, 12 Zeichen gehen", async () => {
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

  test("ein vorhandenes Konto mit 8-Zeichen-Passwort meldet sich weiter an", async () => {
    const { db, setup, login } = setUp();
    await setup();
    db.insert(schema.users)
      .values({
        id: newId(),
        handle: "alt",
        name: "Alt",
        kind: "human",
        isAdmin: false,
        // Argon2id von „acht-zei“, vorab erzeugt: Der Server hängt nicht selbst an @node-rs/argon2.
        passwordHash:
          "$argon2id$v=19$m=19456,t=2,p=1$q42s7EReP5lCjilLze+RCQ$oXo3m/cHqvTJMEftBR1t9Wt5HY1fXlsTYkc7VGlOvaM",
      })
      .run();
    expect((await login("acht-zei", "alt")).status).toBe(200);
  });
});

describe("Cookie", () => {
  test("HttpOnly, SameSite=Lax, Path=/, 30 Tage; ohne HTTPS nicht Secure", async () => {
    const { setCookie } = await setUp().setup();
    expect(setCookie).toMatch(/^kiste_session=[\w-]{43};/);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain(`Max-Age=${30 * 24 * 60 * 60}`);
    expect(setCookie).not.toContain("Secure");
  });

  test("Secure, wenn KISTE_PUBLIC_URL mit https beginnt", async () => {
    const { http } = setUp({ publicUrl: "https://kiste.example" });
    const res = await http("POST", "/setup", { bearer: TEST_TOKEN, body: ADMIN });
    expect(res.setCookie).toContain("Secure");
  });
});

describe("Anmelden und Abmelden", () => {
  test("Login, me, Logout; in der Datenbank liegt nur der SHA-256 des Session-Tokens", async () => {
    const { http, setup, login, db } = setUp();
    await setup();
    const res = await login(ADMIN.password, "Rainer");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ handle: "rainer", isAdmin: true });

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

  test("gleiche Antwort für unbekannten Handle und falsches Passwort", async () => {
    const { setup, login } = setUp();
    await setup();
    const wrong = await login("falsches-passwort");
    const unknown = await login(ADMIN.password, "niemand");
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
    expect(wrong.body.error.code).toBe("invalid_credentials");
  });

  test("ohne Anmeldung 401; /auth/me nennt Art, Rechte und Benutzer, beim Admin-Token keinen", async () => {
    const { http, setup } = setUp();
    expect((await http("GET", "/projects")).status).toBe(401);
    expect((await http("GET", "/auth/me")).status).toBe(401);
    const all = ["read", "write", "comment"];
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

  test("Session verlängert sich gleitend und setzt das Cookie neu", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { http, setup } = setUp();
    const { cookie } = await setup();
    expect((await http("GET", "/auth/me", { cookie })).setCookie).toBe("");
    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    expect((await http("GET", "/auth/me", { cookie })).setCookie).toContain("Max-Age=");
  });
});

describe("Sperre gegen Durchprobieren", () => {
  test("nach 10 Fehlversuchen 15 Minuten gesperrt, auch für das richtige Passwort", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { setup, login } = setUp();
    await setup();
    for (let i = 0; i < 10; i++) expect((await login(`falsch-${i}`)).status).toBe(401);

    const blocked = await login();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("locked");
    expect(blocked.res.headers.get("retry-after")).toBe("900");

    vi.setSystemTime(Date.now() + 15 * 60 * 1000 - 1000);
    expect((await login()).status).toBe(429);
    vi.setSystemTime(Date.now() + 1000);
    expect((await login()).status).toBe(200);
  });

  test("gilt pro Handle, auch für unbekannte", async () => {
    const { setup, login } = setUp();
    await setup();
    for (let i = 0; i < 10; i++) await login("x", "niemand");
    expect((await login("x", "niemand")).status).toBe(429);
    expect((await login()).status).toBe(200);
  });

  test("`guard.reset(handle)` hebt die Sperre eines Handles auf, andere bleiben gesperrt", async () => {
    const { setup, login, guard } = setUp();
    await setup();
    for (let i = 0; i < 10; i++) await login("falsch");
    for (let i = 0; i < 10; i++) await login("x", "niemand");
    expect((await login()).status).toBe(429);

    guard.reset("rainer");
    expect((await login()).status).toBe(200);
    expect((await login("x", "niemand")).status).toBe(429);
  });

  test("Login und Passwortwechsel teilen einen Zähler", async () => {
    const { http, setup, login } = setUp();
    const { cookie } = await setup();
    for (let i = 0; i < 10; i++) {
      const res = await http("POST", "/auth/password", {
        cookie,
        body: { currentPassword: "falsch", newPassword: "ganz-neues-passwort" },
      });
      expect(res.status).toBe(422);
    }
    expect((await login()).status).toBe(429);
    const change = await http("POST", "/auth/password", {
      cookie,
      body: { currentPassword: ADMIN.password, newPassword: "ganz-neues-passwort" },
    });
    expect(change.status).toBe(429);
  });

  test("erfolgreiches Login setzt den Zähler zurück", async () => {
    const { setup, login } = setUp();
    await setup();
    for (let i = 0; i < 9; i++) await login("falsch");
    expect((await login()).status).toBe(200);
    for (let i = 0; i < 9; i++) await login("falsch");
    expect((await login()).status).toBe(200);
  });
});

describe("CSRF", () => {
  test("ändernder Request mit Cookie und fremdem Origin → 403", async () => {
    const { http, setup } = setUp();
    const { cookie } = await setup();
    const body = { name: "Space Boys" };

    const foreign = await http("POST", "/projects", { cookie, origin: FOREIGN, body });
    expect(foreign.status).toBe(403);
    expect(foreign.body.error.code).toBe("forbidden");
    expect((await http("POST", "/projects", { cookie, origin: null, body })).status).toBe(403);
    expect((await http("POST", "/auth/logout", { cookie, origin: FOREIGN })).status).toBe(403);
    expect((await http("POST", "/auth/login", { origin: FOREIGN, body: ADMIN })).status).toBe(403);

    // Lesen geht, gleicher Origin geht, Bearer ist nicht betroffen
    expect((await http("GET", "/projects", { cookie, origin: FOREIGN })).status).toBe(200);
    expect((await http("POST", "/projects", { cookie, body })).status).toBe(201);
    const bearer = await http("POST", "/projects", {
      bearer: TEST_TOKEN,
      origin: FOREIGN,
      body: { name: "Andere" },
    });
    expect(bearer.status).toBe(201);
  });

  test("gilt auch für Uploads mit anderem Content-Type", async () => {
    const { app, setup } = setUp();
    const { cookie } = await setup();
    const res = await app.request("/api/v1/blobs", {
      method: "PUT",
      headers: { Cookie: cookie, Origin: FOREIGN, "Content-Type": "text/plain" },
      body: "hallo",
    });
    expect(res.status).toBe(403);
  });
});

describe("Passwort ändern", () => {
  test("braucht das alte Passwort und beendet alle anderen Sessions", async () => {
    const { http, setup, login } = setUp();
    const { cookie } = await setup();
    const other = (await login()).cookie;
    const change = (currentPassword: string, newPassword = "ganz-neues-passwort") =>
      http("POST", "/auth/password", { cookie, body: { currentPassword, newPassword } });

    const wrong = await change("falsch");
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe("wrong_password");
    expect((await change(ADMIN.password, "kurz")).status).toBe(400);

    expect((await change(ADMIN.password)).status).toBe(204);
    expect((await http("GET", "/auth/me", { cookie })).status).toBe(200);
    expect((await http("GET", "/auth/me", { cookie: other })).status).toBe(401);
    expect((await login()).status).toBe(401);
    expect((await login("ganz-neues-passwort")).status).toBe(200);
  });

  test("nicht mit dem Admin-Token", async () => {
    const { http, setup } = setUp();
    await setup();
    const res = await http("POST", "/auth/password", {
      bearer: TEST_TOKEN,
      body: { currentPassword: ADMIN.password, newPassword: "ganz-neues-passwort" },
    });
    expect(res.status).toBe(403);
  });
});

test("Version, die ein angemeldeter Benutzer anlegt, hat ihn als createdBy", async () => {
  const { http, setup, api, upload } = setUp();
  const { cookie, body: user } = await setup();
  const project = await api("POST", "/projects", { name: "Space Boys" });
  const asset = await api("POST", "/assets", { project: project.body.slug, name: "Anker" });
  const files = [{ path: "a.txt", sha256: await upload("hallo"), role: "main" }];

  const mine = await http("POST", `/assets/${asset.body.id}/versions`, { cookie, body: { files } });
  expect(mine.status).toBe(201);
  expect(mine.body.createdBy).toBe(user.id);
  // Die Antwort nennt Handle, Name und Art (Mensch/Agent), damit die Oberfläche sie anzeigen kann.
  const creator = { id: user.id, handle: ADMIN.handle, name: ADMIN.name, kind: "human" };
  expect(mine.body.creator).toEqual(creator);

  const viaToken = await api("POST", `/assets/${asset.body.id}/versions`, { files });
  expect(viaToken.body.createdBy).toBeNull();
  expect(viaToken.body.creator).toBeNull();

  const list = await api("GET", `/assets/${asset.body.id}/versions`);
  expect(list.body.items.map((v: { creator: unknown }) => v.creator)).toEqual([creator, null]);
});

test("auch die erste Version, die mit dem Asset entsteht, hat den angemeldeten Benutzer als createdBy", async () => {
  const { http, setup, api, upload } = setUp();
  const { cookie, body: user } = await setup();
  const project = await api("POST", "/projects", { name: "Space Boys" });
  const files = [{ path: "a.txt", sha256: await upload("hallo"), role: "main" }];
  const body = { project: project.body.slug, name: "Anker", version: { files } };

  const mine = await http("POST", "/assets", { cookie, body });
  expect(mine.status).toBe(201);
  const versions = await api("GET", `/assets/${mine.body.id}/versions`);
  expect(versions.body.items[0].createdBy).toBe(user.id);
  expect(versions.body.items[0].creator).toMatchObject({ id: user.id, kind: "human" });

  const viaToken = await api("POST", "/assets", { ...body, name: "Rumpf" });
  const other = await api("GET", `/assets/${viaToken.body.id}/versions`);
  expect(other.body.items[0].createdBy).toBeNull();
});

/**
 * Sessions sind fail closed (ADR 0016, #175): Ein Mensch sieht nur die Projekte seiner Mitgliedschaften. Ein Projekt mit
 * Asset, Kommentar und Kandidaten-Set, angelegt mit dem Admin-Token.
 */
describe("Reichweite einer Session aus den Mitgliedschaften", () => {
  async function seed() {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const sha = await t.upload("hallo", "text/plain");
    const version = { files: [{ path: "a.txt", sha256: sha, role: "main" }] };
    const anker = (
      await t.api("POST", "/assets", { project: project.slug, name: "Anker", version })
    ).body;
    await t.api("PUT", `/assets/${anker.id}/tags`, { tags: ["schiff"] });
    const comment = (await t.api("POST", `/assets/${anker.id}/comments`, { body: "@anna Hm" }))
      .body;
    const set = (await t.api("POST", `/projects/${project.slug}/candidate-sets`, { name: "Lauf" }))
      .body;
    return { ...t, project, anker, comment, set, version };
  }

  /** Ein Request auf eine Route der Tabelle; `object` ersetzt den Parameter, der das Objekt nennt. */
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

  test("ohne Mitgliedschaft: leere Listen, jedes Objekt im Pfad wie unbekannt, POST /assets 403 (Boden-Regel), /auth/me 200", async () => {
    const s = await seed();
    const anna = s.user("anna");
    for (const path of ["/projects", "/assets", "/search", "/tags", "/inbox", "/feedback/open"]) {
      const res = await anna.request("GET", path);
      expect([res.status, res.body.items], path).toEqual([200, []]);
    }
    // Gegenprobe: Es gibt etwas zu sehen, nur nicht für sie.
    expect((await s.api("GET", "/assets")).body.items).toHaveLength(1);

    const objects: Record<string, string> = {
      project: s.project.slug,
      asset: s.anker.id,
      candidate_set: s.set.id,
      comment: s.comment.id,
    };
    let checked = 0;
    for (const [key, access] of ROUTE_ACCESS) {
      if (typeof access !== "object" || access.project !== "path") continue;
      const { kind, notFound } = pathObject(key.split(" ")[1] ?? "");
      const existing = await anna.request(...requestFor(key, objects[kind] ?? ""));
      const unknown = await anna.request(...requestFor(key, "gibts-nicht"));
      expect([existing.status, existing.body], key).toEqual([
        404,
        { error: { code: "not_found", message: notFound } },
      ]);
      expect(unknown.body, key).toEqual(existing.body);
      checked++;
    }
    expect(checked).toBeGreaterThan(30);

    const created = await anna.request("POST", "/assets", { project: s.project.slug, name: "X" });
    const unknown = await anna.request("POST", "/assets", { project: "gibts-nicht", name: "X" });
    // Die Boden-Regel kommt vor dem Projekt: Wer nirgends Bearbeiter ist, erfährt nicht, ob es das Projekt gibt.
    expect([created.status, created.body]).toEqual([403, unknown.body]);
    expect(unknown.body.error).toMatchObject({
      code: "insufficient_role",
      details: { required: "editor", role: null },
    });
    expect((await anna.request("GET", "/auth/me")).status).toBe(200);
  });

  test("600 Mitgliedschaften: Projekte, Assets, Suche, Eingang und offenes Feedback mit den richtigen Zeilen", async () => {
    const s = await seed();
    const anna = s.user("anna");
    // Direkt in der Datenbank, eine Transaktion: 600 Projekte über die API dauerten zu lange.
    const ids = s.db.transaction((tx) =>
      Array.from({ length: 600 }, (_, i) => {
        const { id } = createProject(tx, { name: `Projekt ${String(i).padStart(3, "0")}` });
        setMember(tx, { projectId: id, userId: anna.id, role: "editor" });
        return id;
      }),
    );
    // Anna legt in einem ihrer Projekte ein Asset an, ein Admin kommentiert es und erwähnt sie dort: offenes Feedback
    // und Eingang. Das Asset in Space Boys (ohne Mitgliedschaft) erwähnt sie auch, bleibt aber unsichtbar.
    const own = await anna.request("POST", "/assets", {
      project: ids[599],
      name: "Boje",
      version: s.version,
    });
    expect(own.status).toBe(201);
    await s.api("POST", `/assets/${own.body.id}/comments`, { body: "@anna Zu hell" });
    await sleep(2);

    const projects = await anna.request("GET", "/projects?limit=1000");
    expect(projects.status).toBe(200);
    expect(projects.body.items).toHaveLength(600);
    expect(projects.body.items.map((p: { id: string }) => p.id)).not.toContain(s.project.id);
    for (const path of ["/assets", "/search", "/search?q=boje"]) {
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

describe("GET /auth/me: erreichbare Projekte mit Rolle", () => {
  type Request = (method: string, path: string) => Promise<{ body: unknown }>;
  // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
  const me = async (request: Request): Promise<any> => (await request("GET", "/auth/me")).body;
  const entry = (p: { id: string; slug: string }, role: string) => ({
    id: p.id,
    slug: p.slug,
    role,
  });

  /** Drei Projekte, deren Namen anders sortieren als ihre Slugs; `c` ist archiviert. */
  async function seed() {
    const t = testApp();
    const create = async (name: string, slug: string) =>
      (await t.api("POST", "/projects", { name, slug })).body as { id: string; slug: string };
    const a = await create("Zebra", "a");
    const b = await create("Mond", "b");
    const c = await create("Anker", "c");
    expect((await t.api("POST", "/projects/c/archive")).status).toBe(200);
    return { ...t, a, b, c };
  }

  test("Admin-Token und globaler Admin: alle Projekte als Projekt-Admin nach Slug, auch ein später angelegtes", async () => {
    const s = await seed();
    const boss = s.user("boss", { isAdmin: true });
    for (const request of [s.api, boss.request]) {
      const body = await me(request);
      expect(body).not.toHaveProperty("projectIds");
      expect(body.allProjects).toBe(true);
      expect(body.projects).toEqual([s.a, s.b, s.c].map((p) => entry(p, "project_admin")));
    }
    const later = (await s.api("POST", "/projects", { name: "Später", slug: "aa" })).body;
    for (const request of [s.api, boss.request]) {
      expect((await me(request)).projects).toEqual(
        [s.a, later, s.b, s.c].map((p) => entry(p, "project_admin")),
      );
    }
    // Das persönliche Token des globalen Admins: alle, aber höchstens Bearbeiter.
    expect(await me(s.token(boss.id).request)).toMatchObject({
      allProjects: true,
      projects: [s.a, later, s.b, s.c].map((p) => entry(p, "editor")),
    });
  });

  test("Mitglied per Session und per Token: seine Projekte mit Rolle, am Token höchstens Bearbeiter", async () => {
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
    // Mit Projektliste: nur die Schnittmenge.
    const onlyB = s.token(anna.id, { projects: [s.b.id] });
    expect((await me(onlyB.request)).projects).toEqual([entry(s.b, "commenter")]);
  });

  test("Agenten-Token: ohne Liste alle als Bearbeiter, mit Liste nur diese", async () => {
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

  test("ohne Mitgliedschaft und Token auf [A] bei Mitgliedschaft nur in B: allProjects false, keine Projekte", async () => {
    const s = await seed();
    const nobody = s.user("niemand");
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
