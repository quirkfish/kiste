import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(new URL(`../../../../packages/core/test/fixtures/${name}`, import.meta.url)),
  );

/** Anker mit zwei Versionen, Kabine mit drei; Benutzer legen die Tests mit `user` an und lassen Menschen beitreten. */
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

  return { ...t, anker, kabine };
}

describe("Kommentare", () => {
  test("anlegen, antworten, auflisten, filtern; Admin-Token ohne Autor", async () => {
    const { api, anker, user } = await setup();
    const anna = user("anna", { projects: { "space-boys": "editor" } });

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
    const anna = user("anna", { projects: { "space-boys": "editor" } });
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

  test("ohne Echo (#184): fremdes Mitglied, unbekannter Handle und deaktiviertes Konto antworten gleich; Wirksame im Eingang", async () => {
    const { api, db, anker, user, agent, token } = await setup();
    await api("POST", "/projects", { name: "Anderes" });
    const anna = user("anna", { projects: { "space-boys": "commenter" } });
    user("fremd", { projects: { anderes: "editor" } });
    const weg = user("weg", { projects: { "space-boys": "editor" } });
    db.$client.prepare("UPDATE users SET disabled_at = 1 WHERE id = ?").run(weg.id);

    const post = (body: string) => anna.request("POST", `/assets/${anker.id}/comments`, { body });
    const neutral = (res: { status: number; body: Record<string, unknown> }) => ({
      status: res.status,
      body: { ...res.body, id: "<id>", body: "<text>", createdAt: "<zeit>" },
    });
    const answers = [await post("@fremd"), await post("@niemand"), await post("@weg")];
    for (const res of answers) expect(res.body.mentions).toEqual([]);
    expect(neutral(answers[1] as never)).toEqual(neutral(answers[0] as never));
    expect(neutral(answers[2] as never)).toEqual(neutral(answers[0] as never));

    // Wirksam: ein Mitglied (Betrachterin), ein globaler Admin ohne Mitgliedschaft und ein Agent.
    const vera = user("vera", { projects: { "space-boys": "viewer" } });
    const rainer = user("rainer", { isAdmin: true });
    const bot = token(agent("comfy-bot").id);
    const created = await post("@vera @rainer @comfy-bot bitte");
    expect(created.body.mentions).toEqual(["comfy-bot", "rainer", "vera"]);
    for (const client of [vera, rainer, bot]) {
      const { body } = await client.request("GET", "/inbox?side=me");
      expect(body.items.map((e: { assetId: string }) => e.assetId)).toEqual([anker.id]);
      expect(body.items[0].reasons).toContain("mentioned");
    }

    // Bearbeiten löst nach derselben Regel neu auf: ein neues Mitglied wirkt nach der Änderung, fremd bleibt Text.
    const first = answers[0]?.body.id as string;
    user("fremd2", { projects: { "space-boys": "editor" } });
    const edited = await anna.request("PATCH", `/comments/${first}`, { body: "@fremd @fremd2" });
    expect(edited.body.mentions).toEqual(["fremd2"]);
  });

  test("fremde Kommentare bearbeiten/löschen → 403; Admin darf löschen", async () => {
    const { api, anker, user } = await setup();
    const anna = user("anna", { projects: { "space-boys": "editor" } });
    const bert = user("bert", { projects: { "space-boys": "editor" } });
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

  test("`editedBy` (#185): wer den Text ändert, auch ein Admin bei einem fremden; Admin-Token und unveränderter Text setzen nichts", async () => {
    const { api, anker, user } = await setup();
    const anna = user("anna", { projects: { "space-boys": "editor" } });
    const rainer = user("rainer", { isAdmin: true });
    const { body: created } = await anna.request("POST", `/assets/${anker.id}/comments`, {
      body: "von Anna",
    });
    expect(created).toMatchObject({ editedAt: null, editedBy: null });

    const same = await rainer.request("PATCH", `/comments/${created.id}`, { body: "von Anna" });
    expect(same.body).toMatchObject({ editedAt: null, editedBy: null });

    const byAdmin = await rainer.request("PATCH", `/comments/${created.id}`, {
      body: "von Anna, korrigiert",
    });
    expect(byAdmin.status).toBe(200);
    expect(byAdmin.body).toMatchObject({
      author: { id: anna.id, handle: "anna" },
      editedBy: { id: rainer.id, handle: "rainer", name: "rainer", kind: "human" },
    });
    expect(byAdmin.body.editedAt).not.toBeNull();
    expect((await api("GET", `/comments/${created.id}`)).body.editedBy).toMatchObject({
      handle: "rainer",
    });
    expect((await api("GET", `/assets/${anker.id}/comments`)).body.items[0].editedBy).toMatchObject(
      { handle: "rainer" },
    );

    const own = await anna.request("PATCH", `/comments/${created.id}`, { body: "wieder Anna" });
    expect(own.body.editedBy).toMatchObject({ handle: "anna" });

    const byToken = await api("PATCH", `/comments/${created.id}`, { body: "vom Skript" });
    expect(byToken.body).toMatchObject({ author: { handle: "anna" }, editedBy: null });
    expect(byToken.body.editedAt).not.toBeNull();
  });

  test("Wiederöffnen merkt sich, wer es war (#185); ein offener Kommentar bleibt unverändert", async () => {
    const { api, db, anker, user } = await setup();
    const anna = user("anna", { projects: { "space-boys": "editor" } });
    const { body: c } = await api("POST", `/assets/${anker.id}/comments`, { body: "Kette fehlt" });
    // `reopened_by` bleibt intern (nicht im DTO).
    const stored = () =>
      db.$client.prepare("SELECT reopened_by, reopened_at FROM comments WHERE id = ?").get(c.id);

    expect((await anna.request("POST", `/comments/${c.id}/reopen`)).status).toBe(200);
    expect(stored()).toEqual({ reopened_by: null, reopened_at: null });

    await api("POST", `/comments/${c.id}/resolve`, {});
    const reopened = await anna.request("POST", `/comments/${c.id}/reopen`);
    expect(reopened.body.state).toBe("open");
    expect(reopened.body).not.toHaveProperty("reopenedBy");
    expect(stored()).toEqual({ reopened_by: anna.id, reopened_at: expect.any(Number) });

    await api("POST", `/comments/${c.id}/resolve`, {});
    await api("POST", `/comments/${c.id}/reopen`);
    expect(stored()).toMatchObject({ reopened_by: null });
  });

  test("eigener Wurzelkommentar mit fremder Antwort → 409, Admin löscht samt Antworten", async () => {
    const { api, anker, user } = await setup();
    const anna = user("anna", { projects: { "space-boys": "editor" } });
    const bert = user("bert", { projects: { "space-boys": "editor" } });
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
    const { api, anker, agent, token } = await setup();
    // Agenten arbeiten mit Token; eine Session eines Agenten hätte keine Reichweite (ADR 0016).
    const bot = token(agent("comfy-bot").id);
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

  test("Kandidaten-Set: die Kommentare der Kandidaten, `version` ist die Kandidatennummer, `state` filtert Threads (#169)", async () => {
    const { api, upload, user } = await setup();
    const anna = user("anna", { projects: { "space-boys": "editor" } });
    const sha = await upload("png", "image/png");
    const { body: set } = await api("POST", "/projects/space-boys/candidate-sets", {
      name: "Lauf",
    });
    const added = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [1, 2, 3].map((n) => ({
        files: [{ path: `${n}.png`, sha256: sha, role: "main" }],
      })),
    });
    expect(added.status).toBe(201);
    const comment = (body: string, version: number, parentId?: string) =>
      anna.request("POST", `/assets/${set.id}/comments`, { body, version, parentId });

    const first = (await comment("Kandidat 1: Kante", 1)).body;
    const reply = (await comment("Antwort", 1, first.id)).body;
    const third = (await comment("Kandidat 3: Farbe", 3)).body;
    expect((await anna.request("POST", `/comments/${third.id}/resolve`, {})).status).toBe(200);

    const bodies = async (query = "") => {
      const { status, body } = await api("GET", `/assets/${set.id}/comments${query}`);
      expect(status).toBe(200);
      return body.items.map((c: { body: string; version: number }) => [c.version, c.body]);
    };
    expect(await bodies()).toEqual([
      [1, "Kandidat 1: Kante"],
      [1, "Antwort"],
      [3, "Kandidat 3: Farbe"],
    ]);
    // `version` ist die Kandidatennummer.
    expect(await bodies("?version=3")).toEqual([[3, "Kandidat 3: Farbe"]]);
    expect(await bodies("?version=2")).toEqual([]);
    // `state` filtert Threads: Die Antwort folgt ihrer offenen Wurzel.
    expect(await bodies("?state=open")).toEqual([
      [1, "Kandidat 1: Kante"],
      [1, "Antwort"],
    ]);
    expect(await bodies("?state=resolved")).toEqual([[3, "Kandidat 3: Farbe"]]);
    expect(reply.parentId).toBe(first.id);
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

describe("Verortete Kommentare (F-53, ADR 0013)", () => {
  /** Ein ComfyUI-PNG (64 × 48 px) mit ausgelesener Größe, ein Modell und eine .blend mit und ohne Vorschau. */
  async function setupAnchors() {
    const t = await setup();
    const png = await t.upload(fixture("comfyui.png"), "image/png");
    const glb = await t.upload(fixture("box.glb"), "model/gltf-binary");
    const blend = await t.upload("blend", "application/octet-stream");
    const create = async (
      name: string,
      path: string,
      sha256: string,
      renditions: unknown[] = [],
    ) => {
      const { status, body } = await t.api("POST", "/assets", {
        project: "space-boys",
        name,
        version: { files: [{ path, sha256, role: "main" }], renditions },
      });
      expect(status).toBe(201);
      return body.id as string;
    };
    const ids = {
      bild: await create("Bild", "konzept.png", png),
      modell: await create("Modell", "rumpf.glb", glb),
      schiff: await create("Schiff", "schiff.blend", blend, [{ kind: "preview-glb", sha256: glb }]),
      kahn: await create("Kahn", "kahn.blend", blend),
    };
    await t.drain();
    return { ...t, ids };
  }
  const point = { kind: "point", x: 0.5, y: 0.25 };
  const surface = {
    kind: "surface",
    position: [1.24, 0.31, -0.4],
    camera: { position: [3, 2, 5], target: [0, 0, 0], fov: 45 },
  };

  test("Punkt im Bild: Anker und Pixel in Antwort, Abruf und Liste; Text ändern lässt den Ort", async () => {
    const { api, ids } = await setupAnchors();
    const created = await api("POST", `/assets/${ids.bild}/comments`, {
      body: "Rost zu orange",
      anchor: point,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ anchor: point, anchorPx: { x: 32, y: 12 } });

    const plain = await api("POST", `/assets/${ids.bild}/comments`, {
      body: "Insgesamt zu dunkel",
    });
    expect(plain.body).toMatchObject({ anchor: null, anchorPx: null });

    expect((await api("GET", `/comments/${created.body.id}`)).body).toEqual(created.body);
    const list = await api("GET", `/assets/${ids.bild}/comments`);
    expect(list.body.items.map((c: { anchor: unknown }) => c.anchor)).toEqual([point, null]);

    const edited = await api("PATCH", `/comments/${created.body.id}`, { body: "Viel zu orange" });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({
      body: "Viel zu orange",
      anchor: point,
      anchorPx: { x: 32, y: 12 },
    });
    // Ein Anker lässt sich nicht nachträglich ändern; ein mitgeschickter wird nicht übernommen.
    const moved = await api("PATCH", `/comments/${created.body.id}`, {
      body: "Viel zu orange",
      anchor: { kind: "point", x: 0.9, y: 0.9 },
    });
    expect(moved.body.anchor).toEqual(point);
  });

  test("Fläche am Modell; an einer .blend nur mit der Rendition preview-glb", async () => {
    const { api, ids } = await setupAnchors();
    const post = (asset: string, anchor: unknown) =>
      api("POST", `/assets/${asset}/comments`, { body: "Heck zu schmal", anchor });

    expect((await post(ids.modell, surface)).body.anchor).toEqual(surface);
    const onBlend = await post(ids.schiff, surface);
    expect(onBlend.status).toBe(201);
    expect(onBlend.body.anchor).toEqual(surface);
    expect((await post(ids.schiff, { ...surface, on: "preview-glb" })).status).toBe(201);

    const without = await post(ids.kahn, surface);
    expect(without.status).toBe(422);
    expect(without.body.error).toMatchObject({ code: "anchor_invalid" });
    expect(without.body.error.message).toContain("preview-glb");
    expect((await post(ids.kahn, { ...surface, on: "preview-glb" })).status).toBe(422);
  });

  test("Zeilen am Text, Zeiten an Audio: nur passende Arten", async () => {
    const { api, upload } = await setupAnchors();
    const note = await upload("# Notizen\nzweite Zeile", "text/markdown");
    const wav = await upload("RIFF", "audio/wav");
    const make = async (name: string, path: string, sha256: string) =>
      (
        await api("POST", "/assets", {
          project: "space-boys",
          name,
          version: { files: [{ path, sha256, role: "main" }] },
        })
      ).body.id as string;
    const text = await make("Notizen", "notizen.md", note);
    const audio = await make("Motor", "motor.wav", wav);
    const lines = { kind: "lines", from: 2, to: 2, quote: "zweite Zeile" };
    const time = { kind: "time", from: 42, to: 48 };
    const post = (asset: string, anchor: unknown) =>
      api("POST", `/assets/${asset}/comments`, { body: "x", anchor });

    expect((await post(text, lines)).body).toMatchObject({ anchor: lines, anchorPx: null });
    expect((await post(audio, time)).body).toMatchObject({ anchor: time, anchorPx: null });
    expect((await post(text, time)).status).toBe(422);
    expect((await post(audio, lines)).status).toBe(422);
  });

  test("Fehler: 422 anchor_invalid mit Hinweis bei falscher Art, Bereich, Größe, Antwort; sonst unverändert 400", async () => {
    const { api, ids } = await setupAnchors();
    const post = (body: unknown) => api("POST", `/assets/${ids.bild}/comments`, body);
    const root = await post({ body: "Wurzel", anchor: point });

    const invalid = [
      { kind: "lines", from: 1 }, // falsche Art für ein Bild
      { kind: "point", x: 1.5, y: 0.5 }, // außerhalb 0–1
      { kind: "point", x: 0.5, y: -0.1 },
      { kind: "point", x: 0.5, y: 0.5, on: "n".repeat(3000) }, // größer als 2 KiB
      { kind: "point", x: 0.5, y: 0.5, on: "depth-map" }, // Rendition gibt es nicht (Thumbnails schon)
      { kind: "point", x: 0.5 }, // y fehlt
      { kind: "point", x: 0.5, y: 0.5, z: 1 }, // unbekanntes Feld
      { kind: "circle", x: 0.5, y: 0.5 }, // unbekannte Art
      "oben links",
      null,
    ];
    for (const anchor of invalid) {
      const res = await post({ body: "x", anchor });
      expect(res.status, JSON.stringify(anchor)?.slice(0, 80)).toBe(422);
      expect(res.body.error.code).toBe("anchor_invalid");
      expect(res.body.error.message).toEqual(expect.any(String));
    }
    expect(
      (await post({ body: "x", anchor: { kind: "point", x: 1.5, y: 0.5 } })).body.error.message,
    ).toContain("x muss zwischen 0 und 1");

    // Antworten tragen keinen Anker
    const reply = await post({ body: "Antwort", parentId: root.body.id, anchor: point });
    expect(reply.status).toBe(422);
    expect(reply.body.error.code).toBe("anchor_invalid");

    // Nichts davon ist gespeichert.
    expect((await api("GET", `/assets/${ids.bild}/comments`)).body.items).toHaveLength(1);

    // Ein Fehler im Anker zusammen mit einem anderen bleibt eine ungültige Anfrage (400 mit allen Einzelheiten).
    const both = await post({ body: "", anchor: { kind: "point", x: 2, y: 0 } });
    expect(both.status).toBe(400);
    expect(both.body.error.code).toBe("validation_failed");
    // Auch der Rest ist unverändert: unbekannte Felder (strict) und Bodies ohne Anker.
    expect((await post({ body: "x", ort: point })).status).toBe(400);
    expect((await post({ body: "x" })).status).toBe(201);
  });

  test("der OpenAPI-Vertrag beschreibt den Anker und seine Pixel", async () => {
    const { app } = await setupAnchors();
    const doc = (await (await app.request("/api/v1/openapi.json")).json()) as {
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    expect(Object.keys(doc.components.schemas.CommentCreate?.properties ?? {})).toContain("anchor");
    expect(Object.keys(doc.components.schemas.Comment?.properties ?? {})).toEqual(
      expect.arrayContaining(["anchor", "anchorPx"]),
    );
    expect(Object.keys(doc.components.schemas.FeedbackThread?.properties ?? {})).toEqual(
      expect.arrayContaining(["anchor", "anchorPx"]),
    );
    expect(JSON.stringify(doc.components.schemas.Anchor)).toContain("surface");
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
    user("anna"); // ohne Mitgliedschaft: Sie steht nur in der Liste, ihr Konto berührt kein Projekt.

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
