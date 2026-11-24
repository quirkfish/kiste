import { crc32 } from "node:zlib";
import { CANDIDATES_PER_REQUEST, SET_PREVIEW_SIZE } from "@kiste/core";
import { moveAsset } from "@kiste/core/db";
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

/** Wie `png`, mit einem `workflow`-Textchunk von ~50 KB direkt hinter IHDR, wie ComfyUI ihn speichert. */
async function pngWithWorkflow(i: number) {
  const image = Buffer.from(await png(i));
  const text = Buffer.from(
    `workflow\0${JSON.stringify({ nodes: "x".repeat(50_000), i })}`,
    "latin1",
  );
  const head = Buffer.alloc(8);
  head.writeUInt32BE(text.length, 0);
  head.write("tEXt", 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), text])));
  const afterIhdr = 8 + 12 + image.readUInt32BE(8);
  return new Uint8Array(
    Buffer.concat([image.subarray(0, afterIhdr), head, text, crc, image.subarray(afterIhdr)]),
  );
}

type Item = { id: string; number: number };

/** Projekt Space Boys, ein Agent und ein leeres Set „Anker-Lauf“ mit ComfyUI-Workflow als gemeinsamer Herkunft. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  // Ein Agent arbeitet mit Token (Agenten haben keine Session; ihre hätte keine Reichweite, ADR 0016).
  const bot = t.token(t.agent("comfy-bot").id);
  const { status, body: set } = await bot.request("POST", "/projects/space-boys/candidate-sets", {
    name: "Anker-Lauf",
    description: "41 Seeds",
    provenance: { tool: "comfyui", workflow: "anker.json" },
  });
  expect(status).toBe(201);

  /** Lädt `n` Bilder hoch (ab Nummer `from`) und liefert die Kandidaten-Eingaben mit Seed und Prompt. */
  async function candidates(n: number, from = 1, image = png) {
    return Promise.all(
      Array.from({ length: n }, async (_, k) => {
        const i = from + k;
        const sha256 = await t.upload(await image(i), "image/png");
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
  test("41 Kandidaten, 2 als neue Assets behalten", async () => {
    const { api, bot, set, candidates, drain, blobCount, user, upload } = await setup();
    expect(set).toMatchObject({
      kind: "candidate_set",
      ref: "space-boys/anker-lauf",
      url: "http://localhost:3000/p/space-boys/sets/anker-lauf",
      provenance: { tool: "comfyui", workflow: "anker.json" },
      counts: { total: 0, kept: 0 },
    });

    const added = await bot.request("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(41),
    });
    expect(added.status).toBe(201);
    const all: Item[] = added.body.items;
    expect(all.map((c) => c.number)).toEqual(Array.from({ length: 41 }, (_, i) => i + 1));
    expect(added.body.items[6]).not.toHaveProperty("mark");
    expect(added.body.items[6]).toMatchObject({
      assetId: set.id,
      promoted: null,
      creator: { handle: "comfy-bot", kind: "agent" },
      provenance: { tool: "comfyui", workflow: "anker.json", seed: 1007 },
    });
    await drain(); // Metadaten und Thumbnails der Kandidaten

    const anna = user("anna", { projects: { "space-boys": "editor" } });
    const detail = await api("GET", `/candidate-sets/${set.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.counts).toEqual({ total: 41, kept: 0 });
    expect(detail.body.candidates[6].thumbnailSha256).toMatch(/^[0-9a-f]{64}$/);

    // Ein Asset, das es schon gibt: Behalten legt daneben ein neues an.
    const old = await upload(await png(99), "image/png");
    await api("POST", "/assets", {
      project: "space-boys",
      name: "Anker",
      version: { files: [{ path: "alt.png", sha256: old, role: "main" }] },
    });
    await drain();
    const blobsBefore = blobCount();

    const [first, second] = numbered(all, 7, 12);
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
    const asOther = await anna.request("POST", `/candidate-sets/${set.id}/promote`, {
      ids: [second],
      target: { kind: "new-asset", name: "Anker Kette" },
    });
    expect(asOther.status).toBe(201);
    expect(asOther.body.asset).toMatchObject({ ref: "space-boys/anker-kette", currentVersion: 1 });

    // Seed und Prompt des Kandidaten, Verweis auf Set und Nummer; sofort Thumbnails, ohne neue Blobs.
    for (const [assetId, n, candidate] of [
      [asNew.body.asset.id, 1, 7],
      [asOther.body.asset.id, 1, 12],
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
    expect(after.counts).toEqual({ total: 41, kept: 2 });
    // Behalten ist keine Entscheidung: Das Set bleibt offen.
    expect(after.decision).toBeNull();
    // Wer behalten hat und wann (#185): Anna, zur Zeit der neuen Version.
    expect(after.candidates[6].promoted).toEqual({
      versionId: asNew.body.versions[0].id,
      assetId: asNew.body.asset.id,
      ref: "space-boys/anker-rumpf",
      version: 1,
      by: { id: anna.id, handle: "anna", name: "anna", kind: "human" },
      at: asNew.body.versions[0].createdAt,
    });

    // Sets erscheinen nicht in der Asset-Liste; die Suche nach Sets findet eins über den Prompt eines Kandidaten.
    const list = (await api("GET", "/assets?project=space-boys")).body.items;
    expect(list.map((a: { name: string }) => a.name).sort()).toEqual([
      "Anker",
      "Anker Kette",
      "Anker Rumpf",
    ]);
    const search = (await api("GET", "/search?project=space-boys")).body.items;
    expect(search.map((a: { name: string }) => a.name).sort()).toEqual([
      "Anker",
      "Anker Kette",
      "Anker Rumpf",
    ]);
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

    // „Als aktuell markieren“ ist bei Sets nicht sinnvoll; die Meldung nennt die Wege von heute (ADR 0020).
    const current = await api("POST", `/assets/${set.id}/versions/1/make-current`);
    expect(current.status).toBe(422);
    expect(current.body.error.message).toMatch(
      /als Favorit oder Wahl ins Ziel .* eigenes Asset behalten/,
    );
  });

  test("Tags an Sets: beim Anlegen normalisiert, später über PUT /assets/{id}/tags; Name und Beschreibung über PATCH", async () => {
    const { api, bot } = await setup();
    const created = await bot.request("POST", "/projects/space-boys/candidate-sets", {
      name: "UI-Sounds",
      description: "Bestätigungstöne für das Hauptmenü",
      tags: ["Sound/UI", "arcade", "arcade"],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      kind: "candidate_set",
      description: "Bestätigungstöne für das Hauptmenü",
      tags: ["arcade", "sound/ui"],
    });
    const id = created.body.id;

    const tagged = await bot.request("PUT", `/assets/${id}/tags`, { tags: ["sound/ui", "menü"] });
    expect(tagged.status).toBe(200);
    expect(tagged.body.tags).toEqual(["menü", "sound/ui"]);
    const patched = await bot.request("PATCH", `/assets/${id}`, {
      name: "UI-Sounds Arcade",
      description: "Neu",
    });
    expect(patched.status).toBe(200);
    expect((await api("GET", `/candidate-sets/${id}`)).body).toMatchObject({
      ref: "space-boys/ui-sounds",
      name: "UI-Sounds Arcade",
      description: "Neu",
      tags: ["menü", "sound/ui"],
    });
    // Die Suche findet das Set über seine Tags.
    const found = await api("GET", "/search?kind=candidate_set&tag=menü");
    expect(ids(found.body.items)).toEqual([id]);

    // Ein ungültiger Tag lässt das Anlegen scheitern; es entsteht kein Set.
    const bad = await bot.request("POST", "/projects/space-boys/candidate-sets", {
      name: "Kaputt",
      tags: ["ok", "kaputt?"],
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe("invalid");
    expect((await api("GET", "/assets/by-ref?ref=space-boys/kaputt")).status).toBe(404);
  });

  test("Liste und Detail tragen Ersteller und die Thumbnails der ersten sechs Kandidaten", async () => {
    const { api, bot, set, candidates, drain } = await setup();
    const { body: empty } = await api("POST", "/projects/space-boys/candidate-sets", {
      name: "Kabinen-Lauf",
    });
    expect(empty).toMatchObject({ creator: null, previewSha256s: [], previewPending: false });
    await bot.request("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(6),
    });
    await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(1, 7), // über das Admin-Token: ändert den Ersteller nicht
    });
    // Die Thumbnail-Jobs warten noch: Die Vorschau kann sich ändern, die Web-UI fragt nach.
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.previewPending).toBe(true);
    await drain(); // Thumbnails

    const detail = (await api("GET", `/candidate-sets/${set.id}`)).body;
    const thumbs = detail.candidates.map((c: { thumbnailSha256: string }) => c.thumbnailSha256);
    expect(thumbs).toHaveLength(7);
    expect(detail.creator).toMatchObject({ handle: "comfy-bot", kind: "agent" });
    expect(detail.previewSha256s).toEqual(thumbs.slice(0, SET_PREVIEW_SIZE));

    const list = (await api("GET", "/projects/space-boys/candidate-sets")).body.items;
    expect(list.map((s: { name: string }) => s.name)).toEqual(["Kabinen-Lauf", "Anker-Lauf"]);
    expect(list[0]).toMatchObject({ creator: null, previewSha256s: [], previewPending: false });
    expect(list[1].creator).toMatchObject({ handle: "comfy-bot" });
    expect(list[1].previewSha256s).toEqual(thumbs.slice(0, SET_PREVIEW_SIZE));
    expect(list[1].previewPending).toBe(false);
    // Der Suchfilter `creator` meint denselben Ersteller wie die Karte.
    const byCreator = async (creator: string) =>
      (await api("GET", `/search?kind=candidate_set&creator=${creator}`)).body.items.length;
    expect([await byCreator("comfy-bot"), await byCreator("gibt-es-nicht")]).toEqual([1, 0]);
  });

  test("GET /search?kind=candidate_set ignoriert den Status-Filter, Assets nicht", async () => {
    const { api, set, candidates } = await setup();
    await api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: await candidates(2) });
    const { body: anker } = await api("POST", "/assets", { project: "space-boys", name: "Anker" });
    const search = async (query: string) =>
      (await api("GET", `/search?${query}`)).body.items.map((a: { id: string }) => a.id);

    for (const status of ["draft", "review", "approved", "rejected"]) {
      expect(await search(`kind=candidate_set&status=${status}`), status).toEqual([set.id]);
    }
    // Das Asset hat keine Version und damit keinen Status: Der Filter schließt es aus.
    expect(await search("status=draft")).toEqual([]);
    expect(await search("")).toEqual([anker.id]);
    expect((await api("GET", "/search?kind=candidate_set&status=kaputt")).status).toBe(400);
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
    // Den Filter `mark` gibt es nicht mehr (#295): Er filtert nicht, auch mit einem früher ungültigen Wert.
    const unfiltered = (await api("GET", `/candidate-sets/${set.id}?mark=gut`)).body;
    expect(unfiltered.candidates.map((c: Item) => c.number)).toEqual([1, 2, 3, 4, 5]);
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

    // Strikt (CandidatesCreate, VersionCreate je Kandidat, CandidateSetCreate): unbekannte Felder ergeben 400.
    const strict = [
      { candidates: one, mark: "favorite" },
      { candidates: [{ ...one[0], seed: 42 }] },
    ];
    for (const body of strict) {
      const res = await api("POST", `/candidate-sets/${set.id}/candidates`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(
      (await api("POST", "/projects/space-boys/candidate-sets", { name: "Lauf", kind: "asset" }))
        .status,
    ).toBe(400);
    expect((await api("GET", "/projects/space-boys/candidate-sets")).body.items).toHaveLength(1);
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.counts.total).toBe(0);

    const { body: anker } = await api("POST", "/assets", { project: "space-boys", name: "Anker" });
    expect(
      (await api("POST", `/candidate-sets/${anker.id}/candidates`, { candidates: one })).status,
    ).toBe(404);
    expect((await api("GET", `/candidate-sets/${anker.id}`)).status).toBe(404);
  });

  test("Behalten: nur als neues Asset, jeder Kandidat nur einmal", async () => {
    const { api, set, candidates } = await setup();
    const { body } = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(3),
    });
    const [c1, c2] = ids(body.items);
    const { body: anker } = await api("POST", "/assets", { project: "space-boys", name: "Fremd" });
    const promote = (payload: unknown) => api("POST", `/candidate-sets/${set.id}/promote`, payload);

    // In ein bestehendes Asset kommt ein Kandidat nur als Favorit oder Wahl (ADR 0020).
    const intoAsset = await promote({
      ids: [c1],
      target: { kind: "new-version", assetId: anker.id },
    });
    expect([intoAsset.status, intoAsset.body.error.code]).toEqual([400, "validation_failed"]);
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
    expect(
      (await api("GET", "/assets?project=space-boys")).body.items.map(
        (a: { name: string }) => a.name,
      ),
    ).toEqual(["Anker", "Fremd"]);
    expect((await api("GET", `/assets/${anker.id}`)).body.currentVersion).toBeNull();
  });

  test("Behalten aus einem archivierten Set → 409 mit eigenem Code", async () => {
    const { api, set, candidates } = await setup();
    const { body } = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(1),
    });
    const [c1] = ids(body.items);
    const promote = (target: unknown) =>
      api("POST", `/candidate-sets/${set.id}/promote`, { ids: [c1], target });

    await api("POST", `/assets/${set.id}/archive`);
    const fromArchived = await promote({ kind: "new-asset", name: "Neu" });
    expect([fromArchived.status, fromArchived.body.error.code]).toEqual([409, "set_archived"]);
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.counts.kept).toBe(0);
    await api("POST", `/assets/${set.id}/unarchive`);
    expect((await promote({ kind: "new-asset", name: "Neu" })).status).toBe(201);
  });
});

describe("Verweise in andere Projekte (F-72, ADR 0016)", () => {
  /**
   * Projekte A und B; ein Set in A mit zwei Kandidaten, Kandidat 1 als neues Asset „Anker“ übernommen. Ed ist nur in A
   * Bearbeiter, Bo in beiden Betrachter, Ada in A Bearbeiter und in B Betrachter.
   */
  async function promotedSetup() {
    const t = testApp();
    const a = (await t.api("POST", "/projects", { name: "A" })).body;
    const b = (await t.api("POST", "/projects", { name: "B" })).body;
    const sha = await t.upload("bild", "image/png");
    const files = [{ path: "anker.png", sha256: sha, role: "main" }];
    const set = (await t.api("POST", `/projects/${a.slug}/candidate-sets`, { name: "Lauf" })).body;
    const added = await t.api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [{ files }, { files }],
    });
    const [c1, c2] = ids(added.body.items);
    const promoted = await t.api("POST", `/candidate-sets/${set.id}/promote`, {
      ids: [c1],
      target: { kind: "new-asset", name: "Anker" },
    });
    expect(promoted.status).toBe(201);
    const ed = t.user("ed", { projects: { [a.id]: "editor" } });
    const bo = t.user("bo", { projects: { [a.id]: "viewer", [b.id]: "viewer" } });
    const ada = t.user("ada", { projects: { [a.id]: "editor", [b.id]: "viewer" } });
    const admin = t.user("rainer", { isAdmin: true });
    return { ...t, a, b, files, set, c1, c2, target: promoted.body.asset, ed, bo, ada, admin };
  }

  test("`promoted` nach dem Verschieben des Ziels: null für wen B unsichtbar ist, sonst sichtbar", async () => {
    const s = await promotedSetup();
    const restricted = s.token(s.agent("comfy-bot").id, { projects: [s.a.id] });
    // biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
    type Reader = { request: (m: string, p: string, b?: unknown) => Promise<{ body: any }> };
    const detail = async (who: Reader) =>
      (await who.request("GET", `/candidate-sets/${s.set.id}`)).body.candidates[0].promoted;
    const adminToken = { request: s.api };

    // Im selben Projekt wie das Set: für jeden sichtbar, der das Set sieht.
    // Das Admin-Token hat behalten: kein Urheber.
    const inA = {
      versionId: expect.any(String),
      assetId: s.target.id,
      ref: "a/anker",
      version: 1,
      by: null,
      at: expect.any(String),
    };
    for (const who of [s.ed, s.bo, restricted, s.admin, adminToken]) {
      expect(await detail(who)).toEqual(inA);
    }

    moveAsset(s.db, s.target.id, s.b.id);

    // Wer B nicht sieht, erfährt weder Ref noch ID noch Nummer.
    for (const who of [s.ed, restricted]) {
      expect(await detail(who)).toBeNull();
      const res = await who.request("GET", `/candidate-sets/${s.set.id}`);
      expect(JSON.stringify(res.body)).not.toContain(s.target.id);
      expect(JSON.stringify(res.body)).not.toContain("b/anker");
    }
    // Mitglieder beider Projekte, der globale Admin und das Admin-Token sehen das Ziel in B.
    const inB = { ...inA, ref: "b/anker" };
    for (const who of [s.bo, s.ada, s.admin, adminToken]) expect(await detail(who)).toEqual(inB);

    // Für Ed sieht der Kandidat unbehalten aus; ein erneutes Behalten scheitert trotzdem, die Zähler zählen ihn.
    const again = await s.ed.request("POST", `/candidate-sets/${s.set.id}/promote`, {
      ids: [s.c1],
      target: { kind: "new-asset", name: "Nochmal" },
    });
    expect([again.status, again.body.error.code]).toEqual([409, "conflict"]);
    expect((await s.ed.request("GET", `/candidate-sets/${s.set.id}`)).body.counts.kept).toBe(1);
  });

  test("die rohe `provenance.derivedFrom` eines Sets folgt der sichtbaren Kette; andere Schlüssel bleiben", async () => {
    const s = await promotedSetup();
    const created = await s.api("POST", `/projects/${s.a.slug}/candidate-sets`, {
      name: "Folge",
      provenance: { tool: "comfyui", derivedFrom: [{ ref: "a/lauf", number: 2 }] },
    });
    expect(created.status).toBe(201);
    const next = created.body;
    const read = async () => (await s.api("GET", `/candidate-sets/${next.id}`)).body;

    const before = await read();
    expect(before.derivedFrom.map((d: { assetId: string }) => d.assetId)).toEqual([s.set.id]);
    expect(before.provenance).toEqual({
      tool: "comfyui",
      derivedFrom: [{ ref: "a/lauf", number: 2, set: s.set.id }],
    });

    // Das Folge-Set zieht nach B, der Vorgänger bleibt in A: Kette und rohe Verweise sind leer, der Rest bleibt.
    moveAsset(s.db, next.id, s.b.id);
    const after = await read();
    expect(after.derivedFrom).toEqual([]);
    expect(after.provenance).toEqual({ tool: "comfyui", derivedFrom: [] });
    expect(JSON.stringify(after)).not.toContain("a/lauf");
    // Zieht der Vorgänger nach, ist beides wieder da (heutige Slugs in der Kette, gespeicherter Verweis roh).
    moveAsset(s.db, s.set.id, s.b.id);
    expect((await read()).provenance.derivedFrom).toEqual([
      { ref: "a/lauf", number: 2, set: s.set.id },
    ]);
  });

  test("benannte Restlücke (ADR 0016): die Kopie der Herkunft in einer Kandidaten-Version behält den Verweis", async () => {
    const s = await promotedSetup();
    const next = (
      await s.api("POST", `/projects/${s.a.slug}/candidate-sets`, {
        name: "Folge",
        provenance: { derivedFrom: [{ ref: "a/lauf", number: 2 }] },
      })
    ).body;
    await s.api("POST", `/candidate-sets/${next.id}/candidates`, {
      candidates: [{ files: s.files }],
    });
    moveAsset(s.db, next.id, s.b.id);
    expect((await s.api("GET", `/candidate-sets/${next.id}`)).body.provenance.derivedFrom).toEqual(
      [],
    );
    // Ist-Zustand: Die Version trägt den Slug von damals weiter (nur Projekt- und Set-Slug, nur nach einem Umzug).
    const version = (await s.api("GET", `/assets/${next.id}/versions/1`)).body;
    expect(version.provenance.derivedFrom).toEqual([{ ref: "a/lauf", number: 2, set: s.set.id }]);
  });
});

describe("Listen ohne auto.raw", () => {
  test("41 Kandidaten mit je ~50 KB Workflow: Listen bleiben klein, die einzelne Version trägt ihn", async () => {
    const { api, bot, set, candidates, drain } = await setup();
    const added = await bot.request("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(41, 1, pngWithWorkflow),
    });
    expect(added.status).toBe(201);
    await drain(); // der Metadaten-Job liest die Textchunks nach `metadata.auto.raw`

    // Zum Vergleich: Die einzelne Version hat den ganzen Workflow.
    const single = (await api("GET", `/assets/${set.id}/versions/7`)).body;
    expect(single.metadata.auto.raw.workflow).toHaveLength(
      JSON.stringify({ nodes: "x".repeat(50_000), i: 7 }).length,
    );

    // Set mit Kandidaten und Versionsliste: nichts davon trägt `raw`, die übrigen Auslesewerte schon.
    const detail = await api("GET", `/candidate-sets/${set.id}`);
    const versions = await api("GET", `/assets/${set.id}/versions`);
    for (const [name, list] of [
      ["Set", detail.body.candidates],
      ["Versionen", versions.body.items],
    ] as const) {
      expect(list.length, name).toBeGreaterThan(0);
      for (const item of list) {
        expect(item.metadata.auto?.raw, name).toBeUndefined();
        expect(item.metadata.auto?.image, name).toMatchObject({ width: 64, height: 48 });
      }
      // 41 × 50 KB wären über 2 MB; die Antwort bleibt weit darunter.
      expect(JSON.stringify(list).length, name).toBeLessThan(100_000);
    }
    expect(detail.body.candidates).toHaveLength(41);
    expect(versions.body.items).toHaveLength(41);

    // Behalten liefert seine Versionen wie eine Liste ohne `raw`; die neue Version selbst hat es.
    const promoted = await api("POST", `/candidate-sets/${set.id}/promote`, {
      ids: detail.body.candidates.slice(0, 40).map((c: Item) => c.id),
      target: { kind: "new-asset", name: "Anker" },
    });
    expect(promoted.status).toBe(201);
    expect(promoted.body.versions).toHaveLength(40);
    for (const v of promoted.body.versions) {
      expect(v.metadata.auto.raw).toBeUndefined();
      expect(v.metadata.auto.image).toMatchObject({ width: 64, height: 48 });
    }
    expect(JSON.stringify(promoted.body).length).toBeLessThan(100_000);
    const target = (await api("GET", `/assets/${promoted.body.asset.id}/versions/7`)).body;
    expect(target.metadata.auto.raw.workflow).toBe(single.metadata.auto.raw.workflow);
  });
});

describe("Läufe eines Assets (ADR 0021)", () => {
  /** Projekt Space Boys mit dem Asset „Anker“; ein Agent legt „Anker, Lauf 1“ mit Ziel Anker an und setzt Favorit #2. */
  async function runsSetup() {
    const t = testApp();
    await t.api("POST", "/projects", { name: "Space Boys" });
    const sha = await t.upload("bild", "image/png");
    const files = [{ path: "anker.png", sha256: sha, role: "main" }];
    const anchor = (
      await t.api("POST", "/assets", { project: "space-boys", name: "Anker", version: { files } })
    ).body;
    const bot = t.token(t.agent("comfy-bot").id);
    const set = (
      await bot.request("POST", "/projects/space-boys/candidate-sets", {
        name: "Anker, Lauf 1",
        target: "space-boys/anker",
      })
    ).body;
    await bot.request("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [{ files }, { files }],
    });
    const favorite = await bot.request("PUT", `/candidate-sets/${set.id}/favorite`, { number: 2 });
    expect(favorite.status).toBe(200);
    return { ...t, anchor, set };
  }

  test("ein Betrachter liest die Läufe mit Link aufs Set; ein Set hat keine", async () => {
    const t = await runsSetup();
    const viewer = t.user("vera", { projects: { "space-boys": "viewer" } });
    const res = await viewer.request("GET", `/assets/${t.anchor.id}/runs`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        {
          id: t.set.id,
          ref: "space-boys/anker-lauf-1",
          projectSlug: "space-boys",
          slug: "anker-lauf-1",
          name: "Anker, Lauf 1",
          createdAt: t.set.createdAt,
          candidates: 2,
          favorite: 2,
          pick: 2,
          decision: null,
          raw: false,
          current: true,
          url: "http://localhost:3000/p/space-boys/sets/anker-lauf-1",
        },
      ],
    });
    expect((await viewer.request("GET", `/assets/${t.set.id}/runs`)).body).toEqual({ items: [] });
    expect((await t.api("GET", "/assets/gibt-es-nicht/runs")).status).toBe(404);
  });

  test("ein Token, das auf ein anderes Projekt beschränkt ist, bekommt 404", async () => {
    const t = await runsSetup();
    const other = (await t.api("POST", "/projects", { name: "Andere" })).body;
    const restricted = t.token(t.agent("andere-bot").id, { projects: [other.id] });
    const res = await restricted.request("GET", `/assets/${t.anchor.id}/runs`);
    expect([res.status, res.body.error.code]).toEqual([404, "not_found"]);
    expect(JSON.stringify(res.body)).not.toContain(t.set.id);
  });
});
