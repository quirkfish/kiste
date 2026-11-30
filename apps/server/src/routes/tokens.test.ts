// API-Tokens und Agenten über die API (F-73, F-74, ADR 0008).
import { Writable } from "node:stream";
import { removeMember } from "@kiste/core/db";
import { pino } from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

afterEach(() => {
  vi.useRealTimers();
});

const UNAUTHORIZED = {
  error: { code: "unauthorized", message: "Nicht angemeldet oder Token ungültig" },
};

/** Inhalt aller Tabellen als Text, um nach dem Klartext eines Tokens zu suchen. */
function dump(db: ReturnType<typeof testApp>["db"]) {
  const tables = db.$client
    .prepare("select name from sqlite_master where type = 'table'")
    .all() as { name: string }[];
  return JSON.stringify(
    tables.map(({ name }) => db.$client.prepare(`select * from "${name}"`).all()),
  );
}

describe("eigene Tokens", () => {
  test("anlegen, auflisten, widerrufen per Session; das Token steht nur in der Antwort", async () => {
    const t = testApp();
    // ohne Mitgliedschaft: Es gibt kein Projekt, eigene Tokens hängen am Benutzer.
    const rainer = t.user("rainer");
    const created = await rainer.request("POST", "/tokens", {
      name: "Laptop",
      scopes: ["read", "write"],
    });
    expect(created.status).toBe(201);
    const { token, ...info } = created.body;
    expect(token).toMatch(/^kiste_[\w-]{43}$/);
    expect(info).toMatchObject({
      name: "Laptop",
      prefix: token.slice(6, 14),
      scopes: ["read", "write"],
      projectIds: [],
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
    });

    const me = await t.bearer(token).request("GET", "/auth/me");
    expect(me.body).toMatchObject({ auth: "token", user: { handle: "rainer" } });

    const list = await rainer.request("GET", "/tokens");
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).not.toHaveProperty("token");
    expect(list.body.items[0].lastUsedAt).not.toBeNull();
    expect(JSON.stringify(list.body)).not.toContain(token);

    const revoked = await rainer.request("POST", `/tokens/${info.id}/revoke`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.revokedAt).not.toBeNull();
    expect((await t.bearer(token).request("GET", "/auth/me")).status).toBe(401);

    // Fremde Tokens gibt es für andere nicht.
    const anna = t.user("anna"); // ohne Mitgliedschaft: Es gibt kein Projekt.
    expect((await anna.request("POST", `/tokens/${info.id}/revoke`)).status).toBe(404);
    expect((await anna.request("GET", "/tokens")).body.items).toEqual([]);
  });

  test("Eingaben: Projekte per Slug, Ablauf in der Zukunft, mindestens ein Scope", async () => {
    const t = testApp();
    const rainer = t.user("rainer");
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    t.join(rainer, "space-boys", "editor");
    const later = new Date(Date.now() + 86_400_000).toISOString();
    const ok = await rainer.request("POST", "/tokens", {
      name: "CI",
      scopes: ["read"],
      projects: ["space-boys"],
      expiresAt: later,
    });
    expect(ok.body).toMatchObject({ projectIds: [project.id], expiresAt: later });

    const post = (body: unknown) => rainer.request("POST", "/tokens", body);
    expect((await post({ name: "x", scopes: [] })).status).toBe(400);
    expect((await post({ name: "x", scopes: ["admin"] })).status).toBe(400);
    expect((await post({ name: "", scopes: ["read"] })).status).toBe(400);
    expect((await post({ name: "x", scopes: ["read"], userId: "x" })).status).toBe(400);
    expect((await post({ name: "x", scopes: ["read"], projects: ["gibts-nicht"] })).status).toBe(
      422,
    );
    const past = new Date(Date.now() - 1000).toISOString();
    expect((await post({ name: "x", scopes: ["read"], expiresAt: past })).status).toBe(422);
  });

  test("das Admin-Token hat keinen Benutzer und damit keine eigenen Tokens", async () => {
    const t = testApp();
    for (const [method, path] of [
      ["GET", "/tokens"],
      ["POST", "/tokens"],
    ] as const) {
      const res = await t.api(
        method,
        path,
        method === "POST" ? { name: "x", scopes: ["read"] } : undefined,
      );
      expect([res.status, res.body.error.code]).toEqual([403, "forbidden"]);
    }
  });
});

describe("Agenten", () => {
  test("Admin legt an, benennt um (Handle bleibt), deaktiviert und aktiviert; Tokens folgen", async () => {
    const t = testApp();
    const admin = t.user("rainer", { isAdmin: true });
    const created = await admin.request("POST", "/agents", { handle: "Comfy-Bot", name: "Comfy" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ handle: "comfy-bot", name: "Comfy", disabledAt: null });
    const id = created.body.id;
    expect(
      (await admin.request("POST", "/agents", { handle: "comfy-bot", name: "X" })).status,
    ).toBe(409);
    expect((await admin.request("POST", "/agents", { handle: "rainer", name: "X" })).status).toBe(
      409,
    );

    const renamed = await admin.request("PATCH", `/agents/${id}`, { name: "ComfyUI" });
    expect(renamed.body).toMatchObject({ handle: "comfy-bot", name: "ComfyUI" });
    expect(
      (await admin.request("PATCH", `/agents/${id}`, { name: "X", handle: "neu" })).status,
    ).toBe(400);
    // Ein Mensch ist kein Agent.
    expect((await admin.request("PATCH", `/agents/${admin.id}`, { name: "X" })).status).toBe(404);

    const issued = await admin.request("POST", `/agents/${id}/tokens`, {
      name: "Lauf",
      scopes: ["read", "write"],
    });
    expect(issued.status).toBe(201);
    const agent = t.bearer(issued.body.token);
    expect((await agent.request("GET", "/auth/me")).body.user).toMatchObject({
      handle: "comfy-bot",
      kind: "agent",
    });

    const disabled = await admin.request("POST", `/agents/${id}/disable`);
    expect(disabled.body.disabledAt).not.toBeNull();
    expect((await agent.request("GET", "/projects")).status).toBe(401);
    expect(
      (await t.api("GET", "/users")).body.items.map((u: { handle: string }) => u.handle),
    ).toEqual(["rainer"]);
    expect((await admin.request("GET", "/agents")).body.items).toHaveLength(1);
    // Kein neues Token für einen deaktivierten Agenten.
    expect(
      (await admin.request("POST", `/agents/${id}/tokens`, { name: "x", scopes: ["read"] })).status,
    ).toBe(409);

    expect((await admin.request("POST", `/agents/${id}/enable`)).body.disabledAt).toBeNull();
    expect((await agent.request("GET", "/projects")).status).toBe(200);

    const tokens = await admin.request("GET", `/agents/${id}/tokens`);
    expect(tokens.body.items.map((x: { name: string }) => x.name)).toEqual(["Lauf"]);
    const revoked = await admin.request("POST", `/agents/${id}/tokens/${issued.body.id}/revoke`);
    expect(revoked.body.revokedAt).not.toBeNull();
    expect((await agent.request("GET", "/projects")).status).toBe(401);
  });

  test("auch das Admin-Token verwaltet Agenten; Nicht-Admins nicht", async () => {
    const t = testApp();
    const created = await t.api("POST", "/agents", { handle: "bot", name: "Bot" });
    expect(created.status).toBe(201);
    expect(
      (await t.api("POST", `/agents/${created.body.id}/tokens`, { name: "x", scopes: ["read"] }))
        .status,
    ).toBe(201);

    const anna = t.user("anna"); // ohne Mitgliedschaft: Es gibt kein Projekt, es geht um Agenten.
    for (const [method, path] of [
      ["GET", "/agents"],
      ["POST", "/agents"],
      ["PATCH", `/agents/${created.body.id}`],
      ["POST", `/agents/${created.body.id}/disable`],
      ["GET", `/agents/${created.body.id}/tokens`],
      ["POST", `/agents/${created.body.id}/tokens`],
    ] as const) {
      const res = await anna.request(method, path, method === "GET" ? undefined : { name: "x" });
      expect([res.status, res.body.error.code], `${method} ${path}`).toEqual([
        403,
        "admin_required",
      ]);
    }
  });

  test("GET /agents trägt `lastActiveAt`: null ohne Nutzung, danach die letzte Nutzung eines seiner Tokens", async () => {
    const t = testApp();
    const bot = t.agent("comfy-bot");
    t.agent("idle-bot");
    const byHandle = async () => {
      const { status, body } = await t.api("GET", "/agents");
      expect(status).toBe(200);
      return new Map<string, { lastActiveAt: string | null }>(
        body.items.map((a: { handle: string; lastActiveAt: string | null }) => [a.handle, a]),
      );
    };
    const before = await byHandle();
    expect(before.get("comfy-bot")?.lastActiveAt).toBeNull();
    expect(before.get("idle-bot")?.lastActiveAt).toBeNull();

    const start = Date.now();
    expect((await t.token(bot.id).request("GET", "/projects")).status).toBe(200);
    const after = await byHandle();
    const active = after.get("comfy-bot")?.lastActiveAt;
    expect(typeof active).toBe("string");
    expect(new Date(active as string).getTime()).toBeGreaterThanOrEqual(start);
    expect(new Date(active as string).getTime()).toBeLessThanOrEqual(Date.now());
    expect(after.get("idle-bot")?.lastActiveAt).toBeNull();
  });

  test("Tokens verwalten keine Tokens und keine Agenten, auch nicht das persönliche Token eines Admins", async () => {
    const t = testApp();
    const admin = t.user("rainer", { isAdmin: true });
    const personal = t.token(admin.id);
    const bot = t.agent("comfy-bot");
    for (const [method, path] of [
      ["GET", "/tokens"],
      ["POST", "/tokens"],
      ["POST", `/tokens/${personal.id}/revoke`],
      ["GET", "/agents"],
      ["POST", "/agents"],
      ["POST", `/agents/${bot.id}/tokens`],
      ["POST", `/agents/${bot.id}/disable`],
      ["POST", "/auth/password"],
      ["POST", "/setup"],
    ] as const) {
      const res = await personal.request(method, path, method === "GET" ? undefined : {});
      expect([res.status, res.body.error.code], `${method} ${path}`).toEqual([
        403,
        "token_not_allowed",
      ]);
    }
    expect((await admin.request("GET", "/tokens")).body.items).toHaveLength(1);

    // Kein Admin: fremde Kommentare ändert das Token nicht, die Session schon.
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const files = [{ path: "a.txt", sha256: await t.upload("hallo"), role: "main" }];
    const asset = (
      await t.api("POST", "/assets", { project: project.id, name: "A", version: { files } })
    ).body;
    const foreign = (await t.api("POST", `/assets/${asset.id}/comments`, { body: "Admin-Token" }))
      .body;
    expect(
      (await personal.request("PATCH", `/comments/${foreign.id}`, { body: "neu" })).status,
    ).toBe(403);
    expect((await admin.request("PATCH", `/comments/${foreign.id}`, { body: "neu" })).status).toBe(
      200,
    );
    const me = (await personal.request("GET", "/auth/me")).body;
    expect(me).toMatchObject({ isAdmin: false, user: { isAdmin: true } });
  });
});

describe("Anmeldung mit Token", () => {
  test("abgelaufen, widerrufen, Benutzer deaktiviert, unbekannt: 401, alles dieselbe Antwort", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = testApp();
    const bot = t.agent("comfy-bot");
    const other = t.agent("other-bot");
    const expiring = t.token(bot.id, { expiresAt: new Date(Date.now() + 60_000) });
    const revoked = t.token(bot.id);
    const disabledUser = t.token(other.id);
    await t.api("POST", `/agents/${bot.id}/tokens/${revoked.id}/revoke`);
    await t.api("POST", `/agents/${other.id}/disable`);

    expect((await expiring.request("GET", "/projects")).status).toBe(200);
    vi.setSystemTime(Date.now() + 60_000);
    for (const client of [
      expiring,
      revoked,
      disabledUser,
      t.bearer("kiste_unbekannt"),
      t.bearer("x"),
    ]) {
      const res = await client.request("GET", "/projects");
      expect([res.status, res.body]).toEqual([401, UNAUTHORIZED]);
      expect(res.res.headers.get("www-authenticate")).toContain("Bearer");
    }
  });

  test("/auth/me für Token-Akteure: Scopes, Projekte, Token; geht auch ohne read", async () => {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const bot = t.agent("comfy-bot");
    const client = t.token(bot.id, { scopes: ["comment"], projects: [project.slug], name: "Lauf" });
    const me = await client.request("GET", "/auth/me");
    expect(me.status).toBe(200);
    expect(me.body).toEqual({
      auth: "token",
      user: { id: bot.id, handle: "comfy-bot", name: "comfy-bot", kind: "agent", isAdmin: false },
      isAdmin: false,
      scopes: ["comment"],
      allProjects: false,
      projects: [{ id: project.id, slug: project.slug, role: "editor" }],
      token: { id: client.id, name: "Lauf", prefix: client.token.slice(6, 14), expiresAt: null },
    });
  });

  test("Token steht weder im Klartext in der Datenbank noch im Log", async () => {
    let log = "";
    const sink = new Writable({
      write(chunk, _encoding, done) {
        log += chunk;
        done();
      },
    });
    const t = testApp({ logger: pino({ level: "trace" }, sink) });
    const rainer = t.user("rainer"); // ohne Mitgliedschaft: Es gibt kein Projekt.
    const created = await rainer.request("POST", "/tokens", { name: "CLI", scopes: ["read"] });
    const { token } = created.body;
    const client = t.bearer(token);
    expect((await client.request("GET", "/projects")).status).toBe(200);
    expect((await client.request("POST", "/projects", { name: "X" })).status).toBe(403);
    expect((await client.request("GET", "/gibts-nicht")).status).toBe(404);

    expect(log).toContain("/api/v1/projects");
    expect(log).not.toContain(token);
    expect(log).not.toContain(token.slice(6));
    expect(dump(t.db)).not.toContain(token);
    expect(dump(t.db)).not.toContain(token.slice(6));
    expect(TEST_TOKEN).not.toBe(token);
  });
});

describe("Agenten als Akteure", () => {
  async function setup() {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
    const bot = t.agent("comfy-bot");
    const agent = t.token(bot.id);
    const blob = await agent.raw("/blobs", {
      method: "PUT",
      headers: { "Content-Type": "text/plain" },
      body: "hallo",
    });
    const { sha256 } = (await blob.json()) as { sha256: string };
    const files = [{ path: "a.txt", sha256, role: "main" }];
    const asset = await agent.request("POST", "/assets", {
      project: project.slug,
      name: "Anker",
      version: { files },
    });
    return { ...t, bot, agent, asset: asset.body, files };
  }

  test("Version, die ein Agent hochlädt, hat ihn als Ersteller; der Suchfilter Ersteller trifft sie", async () => {
    const { agent, asset, files, api, bot } = await setup();
    const version = await agent.request("POST", `/assets/${asset.id}/versions`, { files });
    expect(version.status).toBe(201);
    expect(version.body.creator).toEqual({
      id: bot.id,
      handle: "comfy-bot",
      name: "comfy-bot",
      kind: "agent",
    });
    const first = (await api("GET", `/assets/${asset.id}/versions/1`)).body;
    expect(first.createdBy).toBe(bot.id);
    for (const creator of ["comfy-bot", bot.id]) {
      const hits = (await api("GET", `/search?creator=${creator}`)).body.items;
      expect(hits.map((h: { id: string }) => h.id)).toEqual([asset.id]);
    }
    expect((await api("GET", "/search?creator=rainer")).body.items).toEqual([]);
  });

  test("Agent setzt review und draft; approved und rejected → 403 agent_status_forbidden", async () => {
    const { agent, asset, user } = await setup();
    const status = (client: typeof agent, value: string) =>
      client.request("POST", `/assets/${asset.id}/versions/1/status`, { status: value });
    expect((await status(agent, "review")).status).toBe(200);
    expect((await status(agent, "draft")).status).toBe(200);
    for (const value of ["approved", "rejected"]) {
      const res = await status(agent, value);
      expect([res.status, res.body.error.code]).toEqual([403, "agent_status_forbidden"]);
    }
    // Menschen dürfen freigeben, auch mit ihrem Token.
    const anna = user("anna", { projects: { "space-boys": "editor" } });
    expect(
      (await anna.request("POST", `/assets/${asset.id}/versions/1/status`, { status: "approved" }))
        .status,
    ).toBe(200);
  });
});

/**
 * Persönliche Tokens wirken als Schnittmenge aus Scopes, Token-Projekten und Rolle (ADR 0016), je Request frisch. Drei
 * Projekte A, B, C mit je einem Asset; `unknownAsset` und `unknownProject` sind die Antworten für Unbekanntes.
 */
describe("Token ∩ Rolle", () => {
  async function setup() {
    const t = testApp();
    const sha = await t.upload("hallo", "text/plain");
    const files = [{ path: "a.txt", sha256: sha, role: "main" }];
    const projects: Record<string, string> = {};
    const assets: Record<string, string> = {};
    for (const name of ["A", "B", "C"]) {
      projects[name] = (await t.api("POST", "/projects", { name })).body.id;
      const project = name.toLowerCase();
      assets[name] = (
        await t.api("POST", "/assets", { project, name: "Anker", version: { files } })
      ).body.id;
    }
    const unknownAsset = (await t.api("GET", "/assets/gibts-nicht")).body;
    const unknownProject = (await t.api("POST", "/assets", { project: "gibts-nicht", name: "X" }))
      .body;
    const p = (name: string) => projects[name] ?? "";
    const a = (name: string) => assets[name] ?? "";
    return { ...t, p, a, unknownAsset, unknownProject };
  }
  type Client = ReturnType<Awaited<ReturnType<typeof setup>>["token"]>;
  const slugs = async (client: Client) =>
    (await client.request("GET", "/projects")).body.items.map((x: { slug: string }) => x.slug);

  test("Token auf [A], der Mensch ist nur in B: sieht nichts, A wie unbekannt; nach removeMember ebenso", async () => {
    const s = await setup();
    const check = async (client: Client) => {
      expect((await client.request("GET", "/projects")).body.items).toEqual([]);
      expect((await client.request("GET", "/assets")).body.items).toEqual([]);
      const asset = await client.request("GET", `/assets/${s.a("A")}`);
      expect([asset.status, asset.body]).toEqual([404, s.unknownAsset]);
      const created = await client.request("POST", "/assets", { project: "a", name: "X" });
      // Nirgends Bearbeiter: Die Boden-Regel antwortet vor dem Projekt, für A wie für ein unbekanntes.
      const unknown = await client.request("POST", "/assets", {
        project: "gibts-nicht",
        name: "X",
      });
      expect([created.status, created.body]).toEqual([403, unknown.body]);
      expect(created.body.error.code).toBe("insufficient_role");
      // Auch B bleibt unsichtbar: Die ausdrückliche Liste wird nie zu „alle“.
      expect((await client.request("GET", `/assets/${s.a("B")}`)).status).toBe(404);
      expect((await client.request("GET", "/auth/me")).status).toBe(200);
    };

    const anna = s.user("anna", { projects: { b: "editor" } });
    await check(s.token(anna.id, { projects: [s.p("A")] }));

    // Erst in A und B: Das Token auf [A] sieht A; nach dem Entzug von A schrumpft es auf nichts.
    const ben = s.user("ben", { projects: { a: "editor", b: "editor" } });
    const token = s.token(ben.id, { projects: [s.p("A")] });
    expect(await slugs(token)).toEqual(["a"]);
    removeMember(s.db, s.p("A"), ben.id);
    await check(token);
  });

  test("Bearbeiter in A, Kommentator in B, ohne Rolle in C; Token-Projekt [B] schneidet A weg", async () => {
    const s = await setup();
    const anna = s.user("anna", { projects: { a: "editor", b: "commenter" } });
    const token = s.token(anna.id);
    const write = (client: Client, name: string) =>
      client.request("PATCH", `/assets/${s.a(name)}`, { name: `Neu ${name}` });
    const comment = (client: Client, name: string) =>
      client.request("POST", `/assets/${s.a(name)}/comments`, { body: "Hallo" });

    expect((await write(token, "A")).status).toBe(200);
    expect((await comment(token, "A")).status).toBe(201);
    expect((await comment(token, "B")).status).toBe(201);
    const denied = await write(token, "B");
    expect([denied.status, denied.body.error.code]).toEqual([403, "insufficient_role"]);
    expect(denied.body.error.details).toEqual({ required: "editor", role: "commenter" });
    for (const res of [await write(token, "C"), await comment(token, "C")]) {
      expect([res.status, res.body]).toEqual([404, s.unknownAsset]);
    }

    const onlyB = s.token(anna.id, { projects: [s.p("B")] });
    expect((await onlyB.request("GET", `/assets/${s.a("A")}`)).status).toBe(404);
    expect((await write(onlyB, "A")).status).toBe(404);
    expect((await comment(onlyB, "B")).status).toBe(201);
  });

  test("Scope vor Rolle: read-Token eines Bearbeiters insufficient_scope, write-Token eines Betrachters insufficient_role", async () => {
    const s = await setup();
    const ed = s.user("ed", { projects: { a: "editor" } });
    const vera = s.user("vera", { projects: { a: "viewer" } });
    const patch = (client: Client) => client.request("PATCH", `/assets/${s.a("A")}`, { name: "X" });

    const scope = await patch(s.token(ed.id, { scopes: ["read"] }));
    expect([scope.status, scope.body.error.code]).toEqual([403, "insufficient_scope"]);
    const role = await patch(s.token(vera.id, { scopes: ["read", "write"] }));
    expect([role.status, role.body.error.code]).toEqual([403, "insufficient_role"]);
    // Fehlen Scope und Rolle, kommt der Scope zuerst.
    const both = await patch(s.token(vera.id, { scopes: ["read"] }));
    expect(both.body.error.code).toBe("insufficient_scope");
  });

  test("Agenten-Token wie bisher: leer = alle, auch ein später angelegtes Projekt; mit Liste nur diese; Bearbeiter", async () => {
    const s = await setup();
    const bot = s.agent("comfy-bot");
    const all = s.token(bot.id);
    const onlyA = s.token(bot.id, { projects: [s.p("A")] });
    const later = (await s.api("POST", "/projects", { name: "Später" })).body;
    expect(await slugs(all)).toEqual(["a", "b", "c", later.slug]);
    expect(await slugs(onlyA)).toEqual(["a"]);
    const created = await all.request("POST", "/assets", { project: later.slug, name: "Neu" });
    expect(created.status).toBe(201);
    // Wirksam Bearbeiter: schreibt und kommentiert in jedem erreichbaren Projekt.
    expect((await all.request("PATCH", `/assets/${s.a("C")}`, { name: "X" })).status).toBe(200);
    const comment = { body: "Hallo" };
    expect((await all.request("POST", `/assets/${s.a("C")}/comments`, comment)).status).toBe(201);
    expect((await onlyA.request("PATCH", `/assets/${s.a("B")}`, { name: "X" })).status).toBe(404);
    expect((await onlyA.request("PATCH", `/assets/${s.a("A")}`, { name: "X" })).status).toBe(200);
  });
});

describe("POST /tokens: nur erreichbare Projekte", () => {
  test("fremdes und unbekanntes Projekt ergeben dieselbe 422; eigenes 201; globaler Admin jedes; Agenten-Tokens unbeschränkt", async () => {
    const t = testApp();
    const own = (await t.api("POST", "/projects", { name: "Eigen" })).body;
    const foreign = (await t.api("POST", "/projects", { name: "Fremd" })).body;
    const anna = t.user("anna", { projects: { eigen: "viewer" } });
    type Client = { request: typeof anna.request };
    const post = (client: Client, projects: string[]) =>
      client.request("POST", "/tokens", { name: "CLI", scopes: ["read", "write"], projects });
    const invalid = (value: string) => ({
      error: { code: "invalid", message: `Unbekanntes Projekt „${value}“` },
    });

    for (const value of [foreign.slug, foreign.id, "gibts-nicht"]) {
      const res = await post(anna, [value]);
      expect([res.status, res.body], value).toEqual([422, invalid(value)]);
    }
    // Auch zusammen mit einem eigenen: nichts angelegt.
    expect((await post(anna, [own.slug, foreign.slug])).status).toBe(422);
    expect((await anna.request("GET", "/tokens")).body.items).toEqual([]);

    // Scopes bleiben frei: Ein Betrachter bekommt ein write-Token, die Rolle gilt je Request.
    const ok = await post(anna, [own.slug]);
    expect([ok.status, ok.body.projectIds, ok.body.scopes]).toEqual([
      201,
      [own.id],
      ["read", "write"],
    ]);

    const admin = t.user("rainer", { isAdmin: true });
    const both = await post(admin, [own.slug, foreign.slug]);
    expect([both.status, both.body.projectIds]).toEqual([201, [own.id, foreign.id]]);
    expect((await post(admin, ["gibts-nicht"])).body).toEqual(invalid("gibts-nicht"));

    // Agenten-Tokens: jedes vorhandene Projekt, per Admin-Session wie per Admin-Token.
    const bot = t.agent("comfy-bot");
    const agentToken = (client: Client) =>
      client.request("POST", `/agents/${bot.id}/tokens`, {
        name: "Lauf",
        scopes: ["read"],
        projects: [own.slug, foreign.slug],
      });
    expect((await agentToken(admin)).status).toBe(201);
    expect((await agentToken({ request: t.api })).status).toBe(201);
  });
});
