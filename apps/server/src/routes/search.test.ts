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
