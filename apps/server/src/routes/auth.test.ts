import { createHash } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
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
      projectIds: [],
      token: null,
    });
    const { cookie, body: user } = await setup();
    expect((await http("GET", "/auth/me", { cookie })).body).toEqual({
      auth: "session",
      user,
      isAdmin: true,
      scopes: all,
      projectIds: [],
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
