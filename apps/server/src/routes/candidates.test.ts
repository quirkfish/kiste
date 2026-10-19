import { CANDIDATES_PER_REQUEST } from "@kiste/core";
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

/** Kleines PNG in einer eigenen Farbe je `i`, damit jeder Kandidat einen eigenen Blob hat. */
const png = (i: number) =>
  sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: i * 5, g: 128, b: 255 - i } },
  })
    .png()
    .toBuffer()
    .then((b) => new Uint8Array(b));

type Item = { id: string; number: number };

/** Projekt Space Boys, ein Agent und ein leeres Set „Anker-Lauf“ mit ComfyUI-Workflow als gemeinsamer Herkunft. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  const bot = t.user("comfy-bot", { kind: "agent" });
  const { status, body: set } = await bot.request("POST", "/projects/space-boys/candidate-sets", {
    name: "Anker-Lauf",
    description: "41 Seeds",
    provenance: { tool: "comfyui", workflow: "anker.json" },
  });
  expect(status).toBe(201);

  /** Lädt `n` Bilder hoch (ab Nummer `from`) und liefert die Kandidaten-Eingaben mit Seed und Prompt. */
  async function candidates(n: number, from = 1) {
    return Promise.all(
      Array.from({ length: n }, async (_, k) => {
        const i = from + k;
        const sha256 = await t.upload(await png(i), "image/png");
        return {
          files: [{ path: `anker_${i}.png`, sha256, role: "main" }],
          provenance: {
            seed: 1000 + i,
            prompt: `rostiger anker lowpoly${i === 23 ? " seepocken" : ""}`,
          },
        };
      }),
    );
  }
  const blobCount = () =>
    (t.db.$client.prepare("SELECT count(*) AS n FROM blobs").get() as { n: number }).n;
  return { ...t, bot, set, candidates, blobCount };
}

const ids = (items: { id: string }[]) => items.map((i) => i.id);
const numbered = (items: Item[], ...numbers: number[]) =>
  numbers.map((n) => {
    const found = items.find((c) => c.number === n);
    if (!found) throw new Error(`Kandidat ${n} fehlt`);
    return found.id;
  });

describe("Kandidaten-Sets", () => {
  test("41 Kandidaten, 3 Favoriten, 1 als neues Asset und 1 als neue Version übernommen", async () => {
    const { api, bot, set, candidates, drain, blobCount, user, upload } = await setup();
    expect(set).toMatchObject({
      kind: "candidate_set",
      ref: "space-boys/anker-lauf",
      provenance: { tool: "comfyui", workflow: "anker.json" },
      counts: { none: 0, favorite: 0, rejected: 0, total: 0, promoted: 0 },
    });

    const added = await bot.request("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(41),
    });
    expect(added.status).toBe(201);
    const all: Item[] = added.body.items;
    expect(all.map((c) => c.number)).toEqual(Array.from({ length: 41 }, (_, i) => i + 1));
    expect(added.body.items[6]).toMatchObject({
      assetId: set.id,
      mark: "none",
      promoted: null,
      creator: { handle: "comfy-bot", kind: "agent" },
      provenance: { tool: "comfyui", workflow: "anker.json", seed: 1007 },
    });
    await drain(); // Metadaten und Thumbnails der Kandidaten

    const anna = user("anna");
    const favorites = numbered(all, 7, 12, 30);
    const marked = await anna.request("PATCH", `/candidate-sets/${set.id}/candidates`, {
      ids: favorites,
      mark: "favorite",
    });
    expect(marked.status).toBe(200);
    expect(
      marked.body.items.map((c: { mark: string; markedBy: { handle: string } }) => [
        c.mark,
        c.markedBy.handle,
      ]),
    ).toEqual([
      ["favorite", "anna"],
      ["favorite", "anna"],
      ["favorite", "anna"],
    ]);

    const detail = await api("GET", `/candidate-sets/${set.id}?mark=favorite`);
    expect(detail.status).toBe(200);
    expect(detail.body.counts).toEqual({
      none: 38,
      favorite: 3,
      rejected: 0,
      total: 41,
      promoted: 0,
    });
    expect(detail.body.candidates.map((c: Item) => c.number)).toEqual([7, 12, 30]);
    expect(detail.body.candidates[0].thumbnailSha256).toMatch(/^[0-9a-f]{64}$/);

    // Bestehendes Asset für die Übernahme als neue Version.
    const old = await upload(await png(99), "image/png");
    const { body: anker } = await api("POST", "/assets", {
      project: "space-boys",
      name: "Anker",
      version: { files: [{ path: "alt.png", sha256: old, role: "main" }] },
    });
    await drain();
    const blobsBefore = blobCount();

    const [first, second] = favorites;
    const asNew = await anna.request("POST", `/candidate-sets/${set.id}/promote`, {
      ids: [first],
      target: { kind: "new-asset", name: "Anker Rumpf" },
    });
    expect(asNew.status).toBe(201);
    expect(asNew.body.asset).toMatchObject({
      kind: "asset",
      ref: "space-boys/anker-rumpf",
      type: "image",
      currentVersion: 1,
    });
    const asVersion = await anna.request("POST", `/candidate-sets/${set.id}/promote`, {
      ids: [second],
      target: { kind: "new-version", assetId: anker.id },
    });
    expect(asVersion.status).toBe(201);
    expect(asVersion.body.asset).toMatchObject({ id: anker.id, currentVersion: 2 });

    // Seed und Prompt des Kandidaten, Verweis auf Set und Nummer; sofort Thumbnails, ohne neue Blobs.
    for (const [assetId, n, candidate] of [
      [asNew.body.asset.id, 1, 7],
      [anker.id, 2, 12],
    ] as const) {
      const version = (await api("GET", `/assets/${assetId}/versions/${n}`)).body;
      expect(version.provenance).toEqual({
        tool: "comfyui",
        workflow: "anker.json",
        seed: 1000 + candidate,
        prompt: "rostiger anker lowpoly",
        candidate: { set: set.id, number: candidate },
      });
      expect(version.creator).toMatchObject({ handle: "comfy-bot" });
      expect(version.files[0]).toMatchObject({ path: `anker_${candidate}.png` });
      expect(version.metadata.auto).toMatchObject({ image: { width: 64, height: 48 } });
      const renditions = (await api("GET", `/assets/${assetId}/versions/${n}/renditions`)).body;
      expect(renditions.status).toBe("done");
      expect(renditions.items.map((r: { kind: string }) => r.kind)).toEqual([
        "thumb-1024",
        "thumb-256",
      ]);
    }
    expect(blobCount()).toBe(blobsBefore);
    await drain();
    expect(blobCount()).toBe(blobsBefore);

    const after = (await api("GET", `/candidate-sets/${set.id}`)).body;
    expect(after.counts).toMatchObject({ favorite: 3, total: 41, promoted: 2 });
    expect(after.candidates[6].promoted).toEqual({
      versionId: asNew.body.versions[0].id,
      assetId: asNew.body.asset.id,
      ref: "space-boys/anker-rumpf",
      version: 1,
    });

    // Sets erscheinen nicht in der Asset-Liste; die Suche nach Sets findet eins über den Prompt eines Kandidaten.
    const list = (await api("GET", "/assets?project=space-boys")).body.items;
    expect(list.map((a: { name: string }) => a.name).sort()).toEqual(["Anker", "Anker Rumpf"]);
    const search = (await api("GET", "/search?project=space-boys")).body.items;
    expect(search.map((a: { name: string }) => a.name).sort()).toEqual(["Anker", "Anker Rumpf"]);
    expect((await api("GET", "/search?q=seepocken")).body.items).toEqual([]);
    const found = (await api("GET", "/search?kind=candidate_set&q=seepocken")).body.items;
    expect(found.map((a: { id: string; kind: string }) => [a.id, a.kind])).toEqual([
      [set.id, "candidate_set"],
    ]);
    expect(found[0].highlights.prompt).toContain("<mark>seepocken</mark>");

    // Kommentar an einem Kandidaten über die Kommentar-API (#44).
    const comment = await anna.request("POST", `/assets/${set.id}/comments`, {
      version: 12,
      body: "Der Rost ist schön, @comfy-bot bitte mehr davon",
    });
    expect(comment.status).toBe(201);
    expect(comment.body).toMatchObject({ assetId: set.id, version: 12, mentions: ["comfy-bot"] });
    const comments = (await api("GET", `/assets/${set.id}/comments?version=12`)).body.items;
    expect(ids(comments)).toEqual([comment.body.id]);
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.openComments).toBe(1);
  });

  test("Liste je Projekt mit Zählern; Detail- und Versions-Routen gelten auch für Sets", async () => {
    const { api, set, candidates } = await setup();
    await api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: await candidates(3) });
    const { body: second } = await api("POST", "/projects/space-boys/candidate-sets", {
      name: "Kabinen-Lauf",
    });
    expect(second.provenance).toEqual({});

    const sets = await api("GET", "/projects/space-boys/candidate-sets");
    expect(sets.status).toBe(200);
    expect(
      sets.body.items.map((s: { name: string; counts: { total: number } }) => [
        s.name,
        s.counts.total,
      ]),
    ).toEqual([
      ["Kabinen-Lauf", 0],
      ["Anker-Lauf", 3],
    ]);
    expect((await api("GET", "/projects/gibt-es-nicht/candidate-sets")).status).toBe(404);

    expect((await api("GET", `/assets/${set.id}`)).body).toMatchObject({
      kind: "candidate_set",
      currentVersion: 3,
    });
    expect((await api("GET", "/assets/by-ref?ref=space-boys/anker-lauf")).body.id).toBe(set.id);
    expect((await api("GET", `/assets/${set.id}/versions`)).body.items).toHaveLength(3);
    expect(ids((await api("GET", "/assets?kind=candidate_set")).body.items)).toEqual([
      second.id,
      set.id,
    ]);

    // Eine Version über die allgemeine Route ist ebenfalls ein Kandidat, mit gemeinsamer Herkunft.
    const [input] = await candidates(1, 4);
    const version = await api("POST", `/assets/${set.id}/versions`, input);
    expect(version.status).toBe(201);
    expect(version.body.provenance).toMatchObject({ workflow: "anker.json", seed: 1004 });
    const detail = (await api("GET", `/candidate-sets/${set.id}`)).body;
    expect(detail.candidates.map((c: Item) => c.number)).toEqual([1, 2, 3, 4]);

    // „Als aktuell markieren“ ist bei Sets nicht sinnvoll.
    const current = await api("POST", `/assets/${set.id}/versions/1/make-current`);
    expect(current.status).toBe(422);
  });

  test("Cursor und Grenzen beim Lesen", async () => {
    const { api, set, candidates } = await setup();
    await api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: await candidates(5) });
    const page = (await api("GET", `/candidate-sets/${set.id}?limit=2`)).body;
    expect(page.candidates.map((c: Item) => c.number)).toEqual([1, 2]);
    expect(page.nextCursor).toBe("2");
    const next = (await api("GET", `/candidate-sets/${set.id}?limit=2&cursor=${page.nextCursor}`))
      .body;
    expect(next.candidates.map((c: Item) => c.number)).toEqual([3, 4]);
    expect((await api("GET", `/candidate-sets/${set.id}?cursor=abc`)).status).toBe(422);
    expect((await api("GET", `/candidate-sets/${set.id}?mark=gut`)).status).toBe(400);
  });

  test("Anlegen: höchstens 100 je Request, unbekannte Blobs 422, kein normales Asset", async () => {
    const { api, set, candidates } = await setup();
    const one = await candidates(1);
    const tooMany = Array.from({ length: CANDIDATES_PER_REQUEST + 1 }, () => one[0]);
    expect(
      (await api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: tooMany })).status,
    ).toBe(400);
    expect(
      (await api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: [] })).status,
    ).toBe(400);

    const unknown = "e".repeat(64);
    const missing = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [...one, { files: [{ path: "x.png", sha256: unknown, role: "main" }] }],
    });
    expect(missing.status).toBe(422);
    expect(missing.body.error.message).toContain(unknown);
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.counts.total).toBe(0);

    const { body: anker } = await api("POST", "/assets", { project: "space-boys", name: "Anker" });
    expect(
      (await api("POST", `/candidate-sets/${anker.id}/candidates`, { candidates: one })).status,
    ).toBe(404);
    expect((await api("GET", `/candidate-sets/${anker.id}`)).status).toBe(404);
  });

  test("Markieren: unbekannte Kandidaten 422, ungültige Markierung 400, Admin-Token ohne Urheber", async () => {
    const { api, set, candidates } = await setup();
    const { body } = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(2),
    });
    const [c1] = ids(body.items);
    const path = `/candidate-sets/${set.id}/candidates`;
    expect(
      (await api("PATCH", path, { ids: [c1, "gibt-es-nicht"], mark: "rejected" })).status,
    ).toBe(422);
    expect((await api("PATCH", path, { ids: [c1], mark: "gut" })).status).toBe(400);
    expect((await api("PATCH", path, { ids: [], mark: "rejected" })).status).toBe(400);
    const rejected = await api("PATCH", path, { ids: [c1], mark: "rejected" });
    expect(rejected.body.items[0]).toMatchObject({ mark: "rejected", markedBy: null });
    expect(rejected.body.items[0].markedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  test("Übernehmen: Ziel im selben Projekt, nur Assets, jeder Kandidat nur einmal", async () => {
    const { api, set, candidates } = await setup();
    const { body } = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(3),
    });
    const [c1, c2] = ids(body.items);
    await api("POST", "/projects", { name: "Woanders" });
    const { body: foreign } = await api("POST", "/assets", { project: "woanders", name: "Fremd" });
    const promote = (payload: unknown) => api("POST", `/candidate-sets/${set.id}/promote`, payload);

    expect(
      (await promote({ ids: [c1], target: { kind: "new-version", assetId: foreign.id } })).status,
    ).toBe(422);
    expect(
      (await promote({ ids: [c1], target: { kind: "new-version", assetId: set.id } })).status,
    ).toBe(422);
    expect((await promote({ ids: [c1], target: { kind: "elsewhere" } })).status).toBe(400);
    expect((await promote({ ids: [c1], target: { kind: "new-asset" } })).status).toBe(400);
    expect(
      (await promote({ ids: [c1, c1], target: { kind: "new-asset", name: "X" } })).status,
    ).toBe(422);

    const ok = await promote({ ids: [c2, c1], target: { kind: "new-asset", name: "Anker" } });
    expect(ok.status).toBe(201);
    expect(
      ok.body.versions.map((v: { provenance: { candidate: unknown } }) => v.provenance.candidate),
    ).toEqual([
      { set: set.id, number: 2 },
      { set: set.id, number: 1 },
    ]);
    const again = await promote({ ids: [c1], target: { kind: "new-asset", name: "Nochmal" } });
    expect(again.status).toBe(409);
    expect((await api("GET", "/assets?project=space-boys")).body.items).toHaveLength(1);
  });
});
