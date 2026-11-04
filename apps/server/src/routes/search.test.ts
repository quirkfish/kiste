import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

const comfyPng = new Uint8Array(
  readFileSync(new URL("../../../../packages/core/test/fixtures/comfyui.png", import.meta.url)),
);
const names = (body: { items: { name: string }[] }) => body.items.map((a) => a.name);

async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  await t.api("POST", "/projects", { name: "Anderes" });
  const png = await t.upload(comfyPng, "image/png");
  const txt = await t.upload("notiz", "text/plain");
  const create = async (project: string, name: string, sha: string, tags: string[]) => {
    const { body } = await t.api("POST", "/assets", {
      project,
      name,
      version: { files: [{ path: "datei", sha256: sha, role: "main" }] },
    });
    await t.api("PUT", `/assets/${body.id}/tags`, { tags });
    return body;
  };
  const rumpf = await create("space-boys", "Rumpf", png, ["Stil/LowPoly", "schiff"]);
  const notiz = await create("space-boys", "Notiz", txt, ["stil/realistisch"]);
  const fremd = await create("anderes", "Fremdes Bild", png, ["stil"]);
  await t.drain(); // Metadaten-Jobs liefern den Prompt
  return { ...t, rumpf, notiz, fremd };
}

describe("Tags", () => {
  test("PUT normalisiert, GET /tags schlägt mit Anzahl vor", async () => {
    const { api, rumpf } = await setup();
    expect((await api("GET", `/assets/${rumpf.id}`)).body.tags).toEqual(["schiff", "stil/lowpoly"]);
    expect((await api("GET", "/tags?prefix=stil")).body.items).toEqual([
      { name: "stil", count: 1 },
      { name: "stil/lowpoly", count: 1 },
      { name: "stil/realistisch", count: 1 },
    ]);
    expect((await api("PUT", `/assets/${rumpf.id}/tags`, { tags: ["a b?"] })).status).toBe(422);
  });
});

describe("GET /search", () => {
  test("Wort aus dem ComfyUI-Prompt findet das Asset, mit Hervorhebung", async () => {
    const { api } = await setup();
    const { body } = await api("GET", "/search?q=spaceship&project=space-boys");
    expect(names(body)).toEqual(["Rumpf"]);
    expect(body.items[0].highlights.prompt).toContain("<mark>spaceship</mark>");
    expect(body.items[0]).toMatchObject({
      ref: "space-boys/rumpf",
      tags: ["schiff", "stil/lowpoly"],
    });
  });

  test("Treffer nennen das Thumbnail der aktuellen Version, das sich laden lässt", async () => {
    const { api, app, rumpf } = await setup();
    const { body } = await api("GET", "/search?sort=name");
    const hit = (name: string) => body.items.find((a: { name: string }) => a.name === name);

    expect(hit("Notiz").thumbnailSha256).toBeNull(); // Text: kein Thumbnail
    const sha = hit("Rumpf").thumbnailSha256;
    const renditions = (await api("GET", `/assets/${rumpf.id}/versions/1/renditions`)).body;
    expect(sha).toBe(renditions.items.find((r: { kind: string }) => r.kind === "thumb-256").sha256);
    const blob = await app.request(`/api/v1/blobs/${sha}`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(blob.headers.get("content-type")).toBe("image/webp");
  });

  test("kombinierte Filter: Tag-Hierarchie, Typ, Status, Projekt, Zeitraum, Sortierung", async () => {
    const { api, notiz } = await setup();
    const search = async (query: string) => names((await api("GET", `/search?${query}`)).body);

    expect(await search("tag=stil&sort=name")).toEqual(["Fremdes Bild", "Notiz", "Rumpf"]);
    expect(await search("tag=stil&type=image&sort=name")).toEqual(["Fremdes Bild", "Rumpf"]);
    expect(await search("tag=stil&type=image&project=space-boys")).toEqual(["Rumpf"]);
    expect(await search("q=orange&tag=stil/lowpoly")).toEqual(["Rumpf"]);

    await api("POST", `/assets/${notiz.id}/versions/1/status`, { status: "approved" });
    expect(await search("status=approved")).toEqual(["Notiz"]);
    expect(await search("tag=stil&status=draft&sort=name")).toEqual(["Fremdes Bild", "Rumpf"]);

    const today = new Date().toISOString().slice(0, 10);
    expect(await search(`from=${today}&to=${today}&sort=name`)).toEqual([
      "Fremdes Bild",
      "Notiz",
      "Rumpf",
    ]);
    expect(await search("to=2000-01-01")).toEqual([]);
  });

  test("match=any findet Teiltreffer und nennt, welche Wörter in welchem Feld getroffen haben", async () => {
    const { api } = await setup();
    // Standard und `all`: Alle Wörter müssen vorkommen, kein Asset heißt „Rumpf“ und „Notiz“.
    expect(names((await api("GET", "/search?q=rumpf+notiz")).body)).toEqual([]);
    expect(names((await api("GET", "/search?q=rumpf+notiz&match=all")).body)).toEqual([]);
    const { body } = await api("GET", "/search?q=rumpf+notiz&match=any&sort=name");
    expect(names(body)).toEqual(["Notiz", "Rumpf"]);
    expect(
      body.items.map((a: { name: string; matchedTerms: unknown }) => [a.name, a.matchedTerms]),
    ).toEqual([
      ["Notiz", { name: ["notiz"] }],
      ["Rumpf", { name: ["rumpf"] }],
    ]);
    // Auch ohne `match=any` nennt die Antwort die Felder.
    expect((await api("GET", "/search?q=spaceship")).body.items[0].matchedTerms).toEqual({
      prompt: ["spaceship"],
    });
    expect((await api("GET", "/search")).body.items[0].matchedTerms).toBeUndefined();
  });

  test("sort=approved: Freigegebene zuerst, Verworfene zuletzt, Blättern per Cursor", async () => {
    const { api, rumpf, notiz } = await setup();
    await api("POST", `/assets/${notiz.id}/versions/1/status`, { status: "approved" });
    await api("POST", `/assets/${rumpf.id}/versions/1/status`, { status: "rejected" });
    const expected = ["Notiz", "Fremdes Bild", "Rumpf"];
    expect(names((await api("GET", "/search?sort=approved")).body)).toEqual(expected);
    // Auch mit Suchwort: Alle drei tragen einen Tag „stil…“, der Rang entscheidet.
    expect(names((await api("GET", "/search?q=stil&sort=approved")).body)).toEqual(expected);

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = (
        await api("GET", `/search?sort=approved&limit=1${cursor ? `&cursor=${cursor}` : ""}`)
      ).body;
      seen.push(...names(page));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(expected);
  });

  test("kind=any listet Assets und Sets zusammen, ohne kind bleibt es bei Assets", async () => {
    const { api } = await setup();
    const set = await api("POST", "/projects/space-boys/candidate-sets", { name: "Rumpf-Lauf" });
    expect(set.status).toBe(201);
    expect(names((await api("GET", "/search?q=rumpf")).body)).toEqual(["Rumpf"]);
    const { body } = await api("GET", "/search?q=rumpf&kind=any&sort=name");
    expect(names(body)).toEqual(["Rumpf", "Rumpf-Lauf"]);
    expect(body.items.map((a: { kind: string }) => a.kind)).toEqual(["asset", "candidate_set"]);
    expect(names((await api("GET", "/search?q=rumpf&kind=any&status=draft")).body)).toEqual([
      "Rumpf",
    ]);
  });

  test("Treffer nennen den Ersteller und, bei Sets, die Zähler von GET /candidate-sets/{id}", async () => {
    const t = testApp();
    await t.api("POST", "/projects", { name: "Space Boys" });
    const bot = t.token(t.agent("comfy-bot").id);
    const rainer = t.user("rainer", { projects: { "space-boys": "editor" } });
    const sha256 = await t.upload("png", "image/png");
    const files = [{ path: "anker.png", sha256, role: "main" }];
    const asset = (name: string) => ({ project: "space-boys", name, version: { files } });
    expect((await bot.request("POST", "/assets", asset("Anker Agent"))).status).toBe(201);
    expect((await rainer.request("POST", "/assets", asset("Anker Mensch"))).status).toBe(201);
    // Das Admin-Token handelt ohne Benutzer.
    expect((await t.api("POST", "/assets", asset("Anker Token"))).status).toBe(201);
    const set = await bot.request("POST", "/projects/space-boys/candidate-sets", {
      name: "Anker-Lauf",
    });
    const added = await bot.request("POST", `/candidate-sets/${set.body.id}/candidates`, {
      candidates: [1, 2, 3].map((seed) => ({ files, provenance: { seed } })),
    });
    expect(added.status).toBe(201);
    const [first, second] = added.body.items as { id: string }[];
    for (const [candidate, mark] of [
      [first, "favorite"],
      [second, "rejected"],
    ] as const) {
      const marked = await rainer.request("PATCH", `/candidate-sets/${set.body.id}/candidates`, {
        ids: [candidate?.id],
        mark,
      });
      expect(marked.status).toBe(200);
    }
    await t.api("POST", "/projects/space-boys/candidate-sets", { name: "Leerer Lauf" });
    // Der Favorit des Agenten ist die Wahl (ADR 0020): Der Treffer nennt sie.
    expect(
      (await bot.request("PUT", `/candidate-sets/${set.body.id}/favorite`, { number: 3 })).status,
    ).toBe(200);

    const { status, body } = await rainer.request("GET", "/search?kind=any&sort=name");
    expect(status).toBe(200);
    const hit = (name: string) => body.items.find((a: { name: string }) => a.name === name);
    expect(hit("Anker Agent")).toMatchObject({
      creator: { handle: "comfy-bot", kind: "agent" },
      counts: null,
      pick: null,
    });
    expect(hit("Anker Mensch")).toMatchObject({
      creator: { handle: "rainer", kind: "human" },
      counts: null,
    });
    expect(hit("Anker Token")).toMatchObject({ creator: null, counts: null });
    // Ein Set trägt Ersteller und Zähler wie sein Detail; ohne Kandidaten gibt es Zähler, aber keinen Ersteller.
    expect(hit("Anker-Lauf")).toMatchObject({
      creator: { handle: "comfy-bot", kind: "agent" },
      counts: { none: 1, favorite: 1, rejected: 1, total: 3, promoted: 0 },
      pick: 3,
      decision: null,
    });
    expect(hit("Leerer Lauf")).toMatchObject({
      creator: null,
      counts: { none: 0, favorite: 0, rejected: 0, total: 0, promoted: 0 },
      pick: null,
      decision: null,
    });
    expect(hit("Anker Agent")).toMatchObject({ decision: null });

    // „Keiner passt“: Die Wahl bleibt gespeichert, ihre Version ist verworfen; der Treffer sagt es mit der Art.
    expect(
      (
        await rainer.request("PUT", `/candidate-sets/${set.body.id}/decision`, {
          kind: "none",
          reasons: ["style"],
        })
      ).status,
    ).toBe(200);
    const after = await rainer.request("GET", "/search?kind=any&sort=name");
    expect(after.body.items.find((a: { name: string }) => a.name === "Anker-Lauf")).toMatchObject({
      pick: 3,
      decision: "none",
    });
    for (const found of after.body.items.filter(
      (a: { kind: string }) => a.kind === "candidate_set",
    )) {
      const detail = await rainer.request("GET", `/candidate-sets/${found.id}`);
      expect(
        {
          creator: found.creator,
          counts: found.counts,
          pick: found.pick,
          decision: found.decision,
        },
        found.name,
      ).toEqual({
        creator: detail.body.creator,
        counts: detail.body.counts,
        pick: detail.body.pick,
        decision: detail.body.decision?.kind ?? null,
      });
    }
  });

  test("Blättern per Cursor, Fehler bei ungültigen Angaben", async () => {
    const { api } = await setup();
    const first = await api("GET", "/search?sort=name&limit=2");
    expect(names(first.body)).toEqual(["Fremdes Bild", "Notiz"]);
    const second = await api("GET", `/search?sort=name&limit=2&cursor=${first.body.nextCursor}`);
    expect(names(second.body)).toEqual(["Rumpf"]);
    expect(second.body.nextCursor).toBeUndefined();

    expect((await api("GET", "/search?sort=relevance")).status).toBe(422);
    expect((await api("GET", "/search?cursor=kaputt")).status).toBe(422);
    expect((await api("GET", "/search?project=nix")).status).toBe(404);
    expect((await api("GET", "/search?from=gestern")).status).toBe(400);
    expect((await api("GET", "/search?match=vielleicht")).status).toBe(400);
    expect((await api("GET", "/search?kind=alles")).status).toBe(400);
    expect((await api("GET", "/search?sort=beste")).status).toBe(400);
  });
});
