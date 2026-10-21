import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { moveAsset } from "@kiste/core/db";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

/**
 * Offenes Feedback abrufen, eine Millisekunde nach den Änderungen davor: Ein Abruf meldet nur, was sich vor seiner
 * Zeit geändert hat; was in derselben Millisekunde entsteht, kommt mit dem nächsten.
 */
async function poll<T>(
  client: { request: (method: string, path: string) => Promise<T> },
  path: string,
) {
  await sleep(2);
  return client.request("GET", path);
}

/**
 * Projekt Space Boys, der Agent `comfy-bot` mit einem Token (alle Scopes), die Menschen Anna und Ben (Sessions) und
 * ein Bild als Blob.
 */
async function setup(options: { publicUrl?: string } = {}) {
  const t = testApp(options);
  await t.api("POST", "/projects", { name: "Space Boys" });
  const agent = t.agent("comfy-bot");
  const bot = t.token(agent.id);
  const anna = t.user("anna", { projects: { "space-boys": "editor" } });
  const ben = t.user("ben", { projects: { "space-boys": "editor" } });
  const sha256 = await t.upload("png", "image/png");
  const files = [{ path: "anker.png", sha256, role: "main" }];
  /** Asset mit einer Version, angelegt von `client`. */
  async function asset(client: typeof bot | typeof anna, name: string, project = "space-boys") {
    const { status, body } = await client.request("POST", "/assets", {
      project,
      name,
      version: { files },
    });
    expect(status).toBe(201);
    return body as { id: string; slug: string };
  }
  return { ...t, agent, bot, anna, ben, files, asset };
}

describe("GET /feedback/open", () => {
  test("Agent lädt hoch → Mensch kommentiert und verwirft → Agent sieht beides → neue Version und erledigt → leer", async () => {
    const { bot, anna, files, asset } = await setup();
    const anker = await asset(bot, "Anker");
    expect((await poll(bot, "/feedback/open")).body.items).toEqual([]);

    const comment = await anna.request("POST", `/assets/${anker.id}/comments`, {
      body: "Der Rost ist zu **orange**",
    });
    expect(comment.status).toBe(201);
    const rejected = await anna.request("POST", `/assets/${anker.id}/versions/1/status`, {
      status: "rejected",
      reason: "Zu dunkel",
    });
    expect(rejected.status).toBe(200);

    const { status, body } = await poll(bot, "/feedback/open");
    expect(status).toBe(200);
    expect(body.nextCursor).toBeUndefined();
    expect(new Date(body.nextSince).getTime()).toBeLessThanOrEqual(Date.now());
    expect(body.items).toHaveLength(1);
    const [group] = body.items;
    expect(group).toMatchObject({
      kind: "asset",
      assetId: anker.id,
      ref: "space-boys/anker",
      name: "Anker",
      currentVersion: 1,
      status: "rejected",
      url: "http://localhost:3000/p/space-boys/a/anker",
      marks: [],
      rejection: {
        version: 1,
        reason: "Zu dunkel",
        rejectedBy: { handle: "anna", kind: "human" },
        url: "http://localhost:3000/p/space-boys/a/anker?v=1",
      },
      threads: [
        {
          id: comment.body.id,
          version: 1,
          reasons: ["own_version"],
          url: "http://localhost:3000/p/space-boys/a/anker?v=1",
          comments: [
            {
              id: comment.body.id,
              author: { handle: "anna" },
              body: "Der Rost ist zu **orange**",
              editedAt: null,
            },
          ],
        },
      ],
    });

    const next = await bot.request("POST", `/assets/${anker.id}/versions`, { files });
    expect(next.status).toBe(201);
    const resolved = await bot.request("POST", `/comments/${comment.body.id}/resolve`, {
      version: 2,
    });
    expect(resolved.status).toBe(200);
    expect((await poll(bot, "/feedback/open")).body.items).toEqual([]);
  });

  test("verortete Kommentare: der Agent bekommt Anker und Pixel (F-53, ADR 0013)", async () => {
    const { bot, anna, upload, drain } = await setup();
    // Ein ComfyUI-PNG mit ausgelesener Größe (64 × 48 px).
    const png = await upload(
      new Uint8Array(
        readFileSync(
          new URL("../../../../packages/core/test/fixtures/comfyui.png", import.meta.url),
        ),
      ),
      "image/png",
    );
    const { body: bild } = await bot.request("POST", "/assets", {
      project: "space-boys",
      name: "Bild",
      version: { files: [{ path: "konzept.png", sha256: png, role: "main" }] },
    });
    await drain();
    const point = { kind: "point", x: 0.5, y: 0.25 };
    const placed = await anna.request("POST", `/assets/${bild.id}/comments`, {
      body: "Rost zu orange",
      anchor: point,
    });
    expect(placed.status).toBe(201);
    await anna.request("POST", `/assets/${bild.id}/comments`, { body: "Insgesamt zu dunkel" });
    await anna.request("POST", `/assets/${bild.id}/comments`, {
      body: "Antwort",
      parentId: placed.body.id,
    });

    const { status, body } = await poll(bot, "/feedback/open");
    expect(status).toBe(200);
    expect(
      body.items[0].threads.map(
        (t: { comments: { body: string }[]; anchor: unknown; anchorPx: unknown }) => [
          t.comments.map((c) => c.body),
          t.anchor,
          t.anchorPx,
        ],
      ),
    ).toEqual([
      [["Rost zu orange", "Antwort"], point, { x: 32, y: 12 }],
      [["Insgesamt zu dunkel"], null, null],
    ]);
  });

  test("@Erwähnung eines Agenten an einem fremden Asset, auch in einer Antwort", async () => {
    const { bot, anna, ben, asset } = await setup();
    const kabine = await asset(anna, "Kabine");
    const boje = await asset(ben, "Boje");
    await anna.request("POST", `/assets/${kabine.id}/comments`, { body: "@comfy-bot neu rendern" });
    const root = await ben.request("POST", `/assets/${boje.id}/comments`, { body: "Zu groß" });
    await anna.request("POST", `/assets/${boje.id}/comments`, {
      parentId: root.body.id,
      body: "Das kann @comfy-bot machen",
    });

    const { body } = await poll(bot, "/feedback/open");
    expect(
      body.items.map(
        (g: { ref: string; threads: { reasons: string[]; comments: { body: string }[] }[] }) => [
          g.ref,
          g.threads.map((t) => [t.reasons, t.comments.map((c) => c.body)]),
        ],
      ),
    ).toEqual([
      ["space-boys/kabine", [[["mentioned"], ["@comfy-bot neu rendern"]]]],
      ["space-boys/boje", [[["mentioned"], ["Zu groß", "Das kann @comfy-bot machen"]]]],
    ]);
    // Für Menschen geht es genauso, mit der Session.
    await bot.request("POST", `/assets/${boje.id}/comments`, { body: "@anna passt das?" });
    const forAnna = await poll(anna, "/feedback/open");
    expect(forAnna.status).toBe(200);
    expect(forAnna.body.items.map((g: { ref: string }) => g.ref)).toEqual(["space-boys/boje"]);
  });

  test("Sichtung: mit `since` vor der Sichtung Favorit und Verwerfung, mit `nextSince` danach nicht mehr", async () => {
    const { bot, anna, files } = await setup();
    const set = await bot.request("POST", "/projects/space-boys/candidate-sets", {
      name: "Anker-Lauf",
    });
    const added = await bot.request("POST", `/candidate-sets/${set.body.id}/candidates`, {
      candidates: [1, 2, 3].map((seed) => ({
        files,
        provenance: { seed, prompt: "rostiger anker" },
      })),
    });
    expect(added.status).toBe(201);
    const [one, two] = added.body.items as { id: string }[];
    const before = new Date().toISOString();

    await anna.request("PATCH", `/candidate-sets/${set.body.id}/candidates`, {
      ids: [one?.id],
      mark: "favorite",
    });
    await anna.request("PATCH", `/candidate-sets/${set.body.id}/candidates`, {
      ids: [two?.id],
      mark: "rejected",
    });

    const first = await poll(bot, `/feedback/open?since=${encodeURIComponent(before)}`);
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(1);
    expect(first.body.items[0]).toMatchObject({
      kind: "candidate_set",
      ref: "space-boys/anker-lauf",
      currentVersion: null,
      status: null,
      url: "http://localhost:3000/p/space-boys/sets/anker-lauf",
      threads: [],
      rejection: null,
      marks: [
        {
          candidateId: one?.id,
          number: 1,
          mark: "favorite",
          markedBy: { handle: "anna" },
          seed: "1",
          prompt: "rostiger anker",
          promoted: null,
          url: "http://localhost:3000/p/space-boys/sets/anker-lauf?c=1",
        },
        { candidateId: two?.id, number: 2, mark: "rejected", seed: "2" },
      ],
    });

    const next = await poll(
      bot,
      `/feedback/open?since=${encodeURIComponent(first.body.nextSince)}`,
    );
    expect(next.body.items).toEqual([]);

    // Eine Übernahme danach kommt mit dem Ziel.
    const promoted = await anna.request("POST", `/candidate-sets/${set.body.id}/promote`, {
      ids: [one?.id],
      target: { kind: "new-asset", name: "Anker final" },
    });
    expect(promoted.status).toBe(201);
    const after = await poll(
      bot,
      `/feedback/open?since=${encodeURIComponent(first.body.nextSince)}`,
    );
    expect(after.body.items[0]?.marks).toMatchObject([
      {
        number: 1,
        mark: "favorite",
        promoted: {
          ref: "space-boys/anker-final",
          version: 1,
          url: "http://localhost:3000/p/space-boys/a/anker-final?v=1",
        },
      },
    ]);
  });

  test("`promoted` einer Sichtung: null, wenn das Ziel in ein Projekt zog, das der Akteur nicht sieht (ADR 0016)", async () => {
    const { api, anna, files, db, join, user } = await setup();
    const woanders = (await api("POST", "/projects", { name: "Woanders" })).body;
    // Carl legt den Lauf an und ist nur in Space Boys; Anna markiert und übernimmt.
    const carl = user("carl", { projects: { "space-boys": "editor" } });
    const set = await carl.request("POST", "/projects/space-boys/candidate-sets", { name: "Lauf" });
    const added = await carl.request("POST", `/candidate-sets/${set.body.id}/candidates`, {
      candidates: [{ files }],
    });
    const [one] = added.body.items as { id: string }[];
    const before = new Date().toISOString();
    await anna.request("PATCH", `/candidate-sets/${set.body.id}/candidates`, {
      ids: [one?.id],
      mark: "favorite",
    });
    const promoted = await anna.request("POST", `/candidate-sets/${set.body.id}/promote`, {
      ids: [one?.id],
      target: { kind: "new-asset", name: "Anker final" },
    });
    expect(promoted.status).toBe(201);
    const marks = async () =>
      (await poll(carl, `/feedback/open?since=${encodeURIComponent(before)}`)).body.items[0]?.marks;

    // Im selben Projekt: sichtbar.
    expect((await marks())[0].promoted).toMatchObject({ ref: "space-boys/anker-final" });

    moveAsset(db, promoted.body.asset.id, woanders.id);
    const hidden = await marks();
    expect(hidden).toMatchObject([{ number: 1, mark: "favorite", promoted: null }]);
    expect(JSON.stringify(hidden)).not.toContain(promoted.body.asset.id);
    expect(JSON.stringify(hidden)).not.toContain("woanders");

    // Als Mitglied auch des Zielprojekts sieht Carl das Ziel mit Ref und Link von heute.
    join(carl, woanders.id, "viewer");
    expect((await marks())[0].promoted).toMatchObject({
      assetId: promoted.body.asset.id,
      ref: "woanders/anker-final",
      version: 1,
      url: "http://localhost:3000/p/woanders/a/anker-final?v=1",
    });
  });

  test("archivierte Assets und Projekte erscheinen nicht", async () => {
    const { api, join, bot, anna, asset } = await setup();
    await api("POST", "/projects", { name: "Anderes" });
    join(anna, "anderes", "project_admin");
    const anker = await asset(bot, "Anker");
    const boje = await asset(bot, "Boje", "anderes");
    for (const a of [anker, boje]) {
      await anna.request("POST", `/assets/${a.id}/comments`, { body: "Bitte heller" });
    }
    const refs = async () =>
      (await poll(bot, "/feedback/open")).body.items.map((g: { ref: string }) => g.ref);
    expect(await refs()).toEqual(["space-boys/anker", "anderes/boje"]);

    expect((await anna.request("POST", `/assets/${anker.id}/archive`)).status).toBe(200);
    expect(await refs()).toEqual(["anderes/boje"]);
    expect((await anna.request("POST", "/projects/anderes/archive")).status).toBe(200);
    expect(await refs()).toEqual([]);
  });

  test("braucht den Scope `read`; ein beschränktes Token sieht nur seine Projekte, ein fremdes ist unbekannt", async () => {
    const { api, join, agent, anna, asset, token, bot } = await setup();
    await api("POST", "/projects", { name: "Anderes" });
    join(anna, "anderes", "editor");
    const anker = await asset(bot, "Anker");
    const boje = await asset(bot, "Boje", "anderes");
    for (const a of [anker, boje]) {
      await anna.request("POST", `/assets/${a.id}/comments`, { body: "Bitte heller" });
    }

    const writeOnly = await poll(
      token(agent.id, { scopes: ["write", "comment"] }),
      "/feedback/open",
    );
    expect(writeOnly.status).toBe(403);
    expect(writeOnly.body.error.code).toBe("insufficient_scope");
    const readOnly = await poll(token(agent.id, { scopes: ["read"] }), "/feedback/open");
    expect(readOnly.status).toBe(200);
    expect(readOnly.body.items).toHaveLength(2);

    const restricted = token(agent.id, { scopes: ["read"], projects: ["anderes"] });
    const own = await poll(restricted, "/feedback/open");
    expect(own.body.items.map((g: { ref: string }) => g.ref)).toEqual(["anderes/boje"]);
    expect((await poll(restricted, "/feedback/open?project=anderes")).status).toBe(200);
    const foreign = await poll(restricted, "/feedback/open?project=space-boys");
    const unknown = await poll(restricted, "/feedback/open?project=gibts-nicht");
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(unknown.body);
    expect(foreign.body.error.message).toBe("Projekt nicht gefunden");
    // Ohne Beschränkung filtert `project`.
    const filtered = await poll(bot, "/feedback/open?project=space-boys");
    expect(filtered.body.items.map((g: { ref: string }) => g.ref)).toEqual(["space-boys/anker"]);
  });

  test("Links absolut aus KISTE_PUBLIC_URL; Seiten per Cursor; Eingaben werden geprüft", async () => {
    const { bot, anna, asset, token } = await setup({ publicUrl: "https://kiste.example.org/" });
    // Die Session der Tests schickt den Origin von localhost; mit anderer KISTE_PUBLIC_URL kommentiert Anna per Token.
    const annaToken = token(anna.id);
    for (const name of ["Anker", "Boje", "Kabine"]) {
      const a = await asset(bot, name);
      const comment = await annaToken.request("POST", `/assets/${a.id}/comments`, { body: name });
      expect(comment.status).toBe(201);
    }
    const first = await poll(bot, "/feedback/open?limit=2");
    expect(first.body.items.map((g: { url: string }) => g.url)).toEqual([
      "https://kiste.example.org/p/space-boys/a/anker",
      "https://kiste.example.org/p/space-boys/a/boje",
    ]);
    expect(first.body.items[0].threads[0].url).toBe(
      "https://kiste.example.org/p/space-boys/a/anker?v=1",
    );
    const second = await poll(
      bot,
      `/feedback/open?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`,
    );
    expect(second.body.items.map((g: { ref: string }) => g.ref)).toEqual(["space-boys/kabine"]);
    expect(second.body.nextCursor).toBeUndefined();
    expect(second.body.nextSince).toBe(first.body.nextSince);
    // Mit Cursor zählen `since` und `project` der ersten Seite; andere Angaben ändern die zweite Seite nicht.
    const cursor = encodeURIComponent(first.body.nextCursor);
    for (const extra of [
      "since=2099-01-01T00:00:00Z",
      "project=gibts-nicht",
      "since=2000-01-01T00:00:00Z&project=space-boys",
    ]) {
      const same = await poll(bot, `/feedback/open?limit=2&cursor=${cursor}&${extra}`);
      expect(same.status, extra).toBe(200);
      expect(same.body, extra).toEqual(second.body);
    }

    for (const query of ["limit=0", "limit=101", "since=gestern", "since=2026-10-19"]) {
      const { status, body } = await poll(bot, `/feedback/open?${query}`);
      expect(status, query).toBe(400);
      expect(body.error.code, query).toBe("validation_failed");
    }
    const bad = await poll(bot, "/feedback/open?cursor=kaputt");
    expect(bad.status).toBe(422);
    expect(bad.body.error.message).toBe("Ungültiger Cursor");
  });

  test("das Admin-Token hat keinen Benutzer und damit kein Feedback; ohne Anmeldung 401", async () => {
    const { api, app } = await setup();
    const { status, body } = await api("GET", "/feedback/open");
    expect(status).toBe(403);
    expect(body.error.code).toBe("forbidden");
    expect((await app.request("/api/v1/feedback/open")).status).toBe(401);
  });
});
