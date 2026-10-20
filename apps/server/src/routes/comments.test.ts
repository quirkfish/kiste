import { newId } from "@kiste/core";
import { createSession, schema } from "@kiste/core/db";
import { describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

/** Anker mit zwei Versionen, Kabine mit drei; Benutzer legen die Tests direkt in der Datenbank an (M5 fehlt noch). */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  const sha = await t.upload("png", "image/png");
  const version = { files: [{ path: "a.png", sha256: sha, role: "main" }] };
  const { body: anker } = await t.api("POST", "/assets", {
    project: "space-boys",
    name: "Anker",
    version,
  });
  await t.api("POST", `/assets/${anker.id}/versions`, version);
  const { body: kabine } = await t.api("POST", "/assets", {
    project: "space-boys",
    name: "Kabine",
    version,
  });
  for (let i = 0; i < 2; i++) await t.api("POST", `/assets/${kabine.id}/versions`, version);

  /** Legt einen Benutzer an und liefert einen Fake-Browser mit seinem Session-Cookie. */
  function user(handle: string, options: { isAdmin?: boolean; kind?: "human" | "agent" } = {}) {
    const id = newId();
    t.db
      .insert(schema.users)
      .values({
        id,
        handle,
        name: handle,
        kind: options.kind ?? "human",
        isAdmin: !!options.isAdmin,
      })
      .run();
    const cookie = `kiste_session=${createSession(t.db, id)}`;
    // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
    const request = async (method: string, path: string, body?: unknown): Promise<any> => {
      const res = await t.app.request(`/api/v1${path}`, {
        method,
        headers: { Cookie: cookie, Origin: TEST_PUBLIC_URL, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : undefined };
    };
    return { id, request };
  }

  return { ...t, anker, kabine, user };
}

describe("Kommentare", () => {
  test("anlegen, antworten, auflisten, filtern; Admin-Token ohne Autor", async () => {
    const { api, anker, user } = await setup();
    const anna = user("anna");

    const root = await anna.request("POST", `/assets/${anker.id}/comments`, {
      body: "Zu **dunkel**",
    });
    expect(root.status).toBe(201);
    expect(root.body).toMatchObject({
      assetId: anker.id,
      version: 2,
      parentId: null,
      state: "open",
      author: { id: anna.id, handle: "anna", name: "anna", kind: "human" },
      resolvedBy: null,
      resolvedAt: null,
      resolvedInVersion: null,
      editedAt: null,
    });
    expect(root.body.createdAt).toMatch(/^\d{4}-\d\d-\d\dT/);

    const reply = await api("POST", `/assets/${anker.id}/comments`, {
      body: "Wird heller",
      parentId: root.body.id,
    });
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({ parentId: root.body.id, state: null, author: null });

    const old = await api("POST", `/assets/${anker.id}/comments`, { body: "v1", version: 1 });
    expect(old.body.version).toBe(1);

    const list = await api("GET", `/assets/${anker.id}/comments`);
    expect(list.body.items.map((c: { body: string }) => c.body)).toEqual([
      "Zu **dunkel**",
      "Wird heller",
      "v1",
    ]);
    const bodies = async (query: string) =>
      (await api("GET", `/assets/${anker.id}/comments?${query}`)).body.items.map(
        (c: { body: string }) => c.body,
      );
    expect(await bodies("version=1")).toEqual(["v1"]);
    expect(await bodies("state=open&version=2")).toEqual(["Zu **dunkel**", "Wird heller"]);
    expect(await bodies("state=resolved")).toEqual([]);
    expect((await api("GET", `/comments/${reply.body.id}`)).body).toEqual(reply.body);
  });

  test("Fehler: 400, 404, 422", async () => {
    const { api, anker, kabine } = await setup();
    const { body: foreign } = await api("POST", `/assets/${kabine.id}/comments`, { body: "x" });
    const post = (body: unknown) => api("POST", `/assets/${anker.id}/comments`, body);

    expect((await post({ body: "" })).status).toBe(400);
    expect((await post({ body: "x".repeat(20_001) })).status).toBe(400);
    expect((await post({ body: "  " })).status).toBe(422);
    expect((await post({ body: "x", version: 3 })).status).toBe(422);
    expect((await post({ body: "x", parentId: foreign.id })).status).toBe(422);
    expect((await api("POST", "/assets/gibts-nicht/comments", { body: "x" })).status).toBe(404);
    expect((await api("GET", "/assets/gibts-nicht/comments")).status).toBe(404);
    expect((await api("GET", "/comments/gibts-nicht")).status).toBe(404);
    expect((await api("GET", `/assets/${anker.id}/comments?state=kaputt`)).status).toBe(400);
    // Strikt (CommentCreate): Ein unbekanntes Feld ist ein Fehler, statt still zu verschwinden.
    const unknown = await post({ body: "x", state: "resolved" });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe("validation_failed");
  });

  test("@rainer erzeugt eine Erwähnung, @unbekannt nicht; Bearbeiten ersetzt sie", async () => {
    const { api, db, anker, user } = await setup();
    const rainer = user("rainer", { isAdmin: true });
    const anna = user("anna");
    const created = await anna.request("POST", `/assets/${anker.id}/comments`, {
      body: "@rainer schau mal; @unbekannt",
    });
    expect(created.body.mentions).toEqual(["rainer"]);
    const rows = () =>
      db.$client.prepare("SELECT comment_id, user_id FROM comment_mentions").all() as {
        user_id: string;
      }[];
    expect(rows()).toEqual([{ comment_id: created.body.id, user_id: rainer.id }]);

    const edited = await api("PATCH", `/comments/${created.body.id}`, {
      body: "@anna statt dessen",
    });
    expect(edited.status).toBe(200);
    expect(edited.body.mentions).toEqual(["anna"]);
    expect(edited.body.editedAt).not.toBeNull();
    expect(rows().map((r) => r.user_id)).toEqual([anna.id]);
  });

  test("fremde Kommentare bearbeiten/löschen → 403; Admin darf löschen", async () => {
    const { api, anker, user } = await setup();
    const anna = user("anna");
    const bert = user("bert");
    const rainer = user("rainer", { isAdmin: true });
    const { body: mine } = await anna.request("POST", `/assets/${anker.id}/comments`, {
      body: "von Anna",
    });

    const patch = await bert.request("PATCH", `/comments/${mine.id}`, { body: "gekapert" });
    expect(patch.status).toBe(403);
    expect(patch.body.error.code).toBe("forbidden");
    expect((await bert.request("DELETE", `/comments/${mine.id}`)).status).toBe(403);
    expect((await api("GET", `/comments/${mine.id}`)).body.body).toBe("von Anna");

    const own = await anna.request("PATCH", `/comments/${mine.id}`, { body: "korrigiert" });
    expect(own.body.body).toBe("korrigiert");

    expect((await rainer.request("DELETE", `/comments/${mine.id}`)).status).toBe(204);
    expect((await api("GET", `/comments/${mine.id}`)).status).toBe(404);

    // Das Admin-Token darf ebenfalls fremde löschen.
    const { body: other } = await bert.request("POST", `/assets/${anker.id}/comments`, {
      body: "von Bert",
    });
    expect((await api("DELETE", `/comments/${other.id}`)).status).toBe(204);
  });

  test("eigener Wurzelkommentar mit fremder Antwort → 409, Admin löscht samt Antworten", async () => {
    const { api, anker, user } = await setup();
    const anna = user("anna");
    const bert = user("bert");
    const rainer = user("rainer", { isAdmin: true });
    const { body: root } = await anna.request("POST", `/assets/${anker.id}/comments`, {
      body: "von Anna",
    });
    await bert.request("POST", `/assets/${anker.id}/comments`, {
      body: "Antwort von Bert",
      parentId: root.id,
    });

    const refused = await anna.request("DELETE", `/comments/${root.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("conflict");
    expect((await api("GET", `/assets/${anker.id}/comments`)).body.items).toHaveLength(2);

    expect((await rainer.request("DELETE", `/comments/${root.id}`)).status).toBe(204);
    expect((await api("GET", `/assets/${anker.id}/comments`)).body.items).toEqual([]);
  });

  test("erledigen mit neuerer Version wird gespeichert und ausgeliefert; fremdes Asset → 422", async () => {
    const { api, anker, user } = await setup();
    const bot = user("comfy-bot", { kind: "agent" });
    const { body: c } = await api("POST", `/assets/${anker.id}/comments`, {
      body: "Kette fehlt",
      version: 1,
    });

    const resolved = await bot.request("POST", `/comments/${c.id}/resolve`, { version: 2 });
    expect(resolved.status).toBe(200);
    expect(resolved.body).toMatchObject({
      state: "resolved",
      resolvedInVersion: 2,
      resolvedBy: { handle: "comfy-bot", kind: "agent" },
    });
    expect(resolved.body.resolvedAt).not.toBeNull();
    expect((await api("GET", `/comments/${c.id}`)).body.resolvedInVersion).toBe(2);
    expect((await api("GET", `/assets/${anker.id}/comments?state=resolved`)).body.items).toEqual([
      resolved.body,
    ]);

    // Version 3 gibt es nur bei der Kabine.
    const foreign = await api("POST", `/comments/${c.id}/resolve`, { version: 3 });
    expect(foreign.status).toBe(422);
    expect((await api("GET", `/comments/${c.id}`)).body.resolvedInVersion).toBe(2);

    const reopened = await bot.request("POST", `/comments/${c.id}/reopen`);
    expect(reopened.body).toMatchObject({
      state: "open",
      resolvedInVersion: null,
      resolvedBy: null,
    });
    // Ohne Version, durch das Admin-Token (ohne Benutzer)
    const plain = await api("POST", `/comments/${c.id}/resolve`, {});
    expect(plain.body).toMatchObject({
      state: "resolved",
      resolvedBy: null,
      resolvedInVersion: null,
    });

    const { body: reply } = await api("POST", `/assets/${anker.id}/comments`, {
      body: "Antwort",
      parentId: c.id,
    });
    expect((await api("POST", `/comments/${reply.id}/resolve`, {})).status).toBe(422);
  });

  test("behoben in einer älteren Version als der kommentierten → 422 fixed_in_before_comment", async () => {
    const { api, kabine } = await setup();
    const { body: c } = await api("POST", `/assets/${kabine.id}/comments`, {
      body: "Tür klemmt",
      version: 2,
    });
    const older = await api("POST", `/comments/${c.id}/resolve`, { version: 1 });
    expect(older.status).toBe(422);
    expect(older.body.error.code).toBe("fixed_in_before_comment");
    expect((await api("GET", `/comments/${c.id}`)).body.state).toBe("open");
    const same = await api("POST", `/comments/${c.id}/resolve`, { version: 2 });
    expect(same.body).toMatchObject({ state: "resolved", resolvedInVersion: 2 });
  });

  test("seitenweise mit limit und cursor: alle Seiten ergeben die ganze Liste, auch gefiltert", async () => {
    const { api, anker } = await setup();
    for (let i = 0; i < 5; i++) {
      const { body: root } = await api("POST", `/assets/${anker.id}/comments`, { body: `T${i}` });
      await api("POST", `/assets/${anker.id}/comments`, { body: `A${i}`, parentId: root.id });
    }
    const all = (await api("GET", `/assets/${anker.id}/comments`)).body;
    expect(all.items).toHaveLength(10);
    expect(all.nextCursor).toBeUndefined();

    const pages = async (query: string) => {
      const bodies: string[] = [];
      let cursor: string | undefined;
      do {
        const { status, body } = await api(
          "GET",
          `/assets/${anker.id}/comments?limit=3&${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        );
        expect(status).toBe(200);
        expect(body.items.length).toBeLessThanOrEqual(3);
        bodies.push(...body.items.map((c: { body: string }) => c.body));
        cursor = body.nextCursor;
      } while (cursor);
      return bodies;
    };
    expect(await pages("")).toEqual(all.items.map((c: { body: string }) => c.body));
    expect(await pages("state=open&version=2")).toHaveLength(10);
    const status = async (query: string) =>
      (await api("GET", `/assets/${anker.id}/comments?${query}`)).status;
    expect(await status("cursor=kaputt")).toBe(422);
    expect(await status("limit=0")).toBe(400);
    expect(await status("limit=201")).toBe(400);
  });

  test("Erledigen geht auch ganz ohne Body", async () => {
    const { app, api, anker } = await setup();
    const { body: c } = await api("POST", `/assets/${anker.id}/comments`, { body: "x" });
    const res = await app.request(`/api/v1/comments/${c.id}/resolve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { state: string }).state).toBe("resolved");
  });
});

describe("Kommentare in Asset und Suche", () => {
  test("openComments im Asset und im Treffer, Filter openComments, Volltext über Kommentare", async () => {
    const { api, anker, kabine } = await setup();
    const { body: c } = await api("POST", `/assets/${anker.id}/comments`, {
      body: "Die Ankerkette ist zu <b>kurz</b>",
    });
    await api("POST", `/assets/${anker.id}/comments`, { body: "Antwort", parentId: c.id });
    const { body: k } = await api("POST", `/assets/${kabine.id}/comments`, { body: "passt" });
    await api("POST", `/comments/${k.id}/resolve`, {});

    expect((await api("GET", `/assets/${anker.id}`)).body.openComments).toBe(1);
    expect((await api("GET", `/assets/${kabine.id}`)).body.openComments).toBe(0);

    const all = await api("GET", "/search?sort=name");
    expect(
      all.body.items.map((h: { name: string; openComments: number }) => [h.name, h.openComments]),
    ).toEqual([
      ["Anker", 1],
      ["Kabine", 0],
    ]);
    const names = async (query: string) =>
      (await api("GET", `/search?${query}`)).body.items.map((h: { name: string }) => h.name);
    expect(await names("openComments=true")).toEqual(["Anker"]);
    expect(await names("openComments=false")).toEqual(["Kabine"]);
    expect((await api("GET", "/search?openComments=ja")).status).toBe(400);

    const found = await api("GET", "/search?q=ankerkette");
    expect(found.body.items.map((h: { name: string }) => h.name)).toEqual(["Anker"]);
    expect(found.body.items[0].highlights.comments).toContain(
      "Die <mark>Ankerkette</mark> ist zu &lt;b&gt;kurz&lt;/b&gt;",
    );
  });

  test("Kommentare zählen als Aktivität für die Sortierung `updated`", async () => {
    const { api, db, anker, kabine } = await setup();
    db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(anker.id);
    db.$client.prepare("UPDATE assets SET updated_at = 2000 WHERE id = ?").run(kabine.id);
    const names = async () =>
      (await api("GET", "/search?sort=updated")).body.items.map((h: { name: string }) => h.name);
    expect(await names()).toEqual(["Kabine", "Anker"]);
    await api("POST", `/assets/${anker.id}/comments`, { body: "frisch" });
    expect(await names()).toEqual(["Anker", "Kabine"]);
  });
});

describe("Benutzer", () => {
  test("GET /users mit Präfix für die @-Vervollständigung; /auth/me nennt die Art", async () => {
    const { api, user } = await setup();
    const rainer = user("rainer", { isAdmin: true });
    user("comfy-bot", { kind: "agent" });
    user("anna");

    const res = await rainer.request("GET", "/users?prefix=co");
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      {
        id: expect.any(String),
        handle: "comfy-bot",
        name: "comfy-bot",
        kind: "agent",
        lastActiveAt: null,
      },
    ]);
    const handles = async (query: string) =>
      (await api("GET", `/users${query}`)).body.items.map((u: { handle: string }) => u.handle);
    expect(await handles("")).toEqual(["anna", "comfy-bot", "rainer"]);
    expect(await handles("?prefix=%40RA")).toEqual(["rainer"]);
    expect(await handles("?limit=1")).toEqual(["anna"]);

    const me = await rainer.request("GET", "/auth/me");
    expect(me.body.user).toMatchObject({ handle: "rainer", kind: "human", isAdmin: true });
  });
});
