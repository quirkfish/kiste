import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { normalizeTag, type VersionStatus } from "../index.ts";
import {
  addCandidates,
  createAgent,
  createAsset,
  createCandidateSet,
  createComment,
  createFirstAdmin,
  createProject,
  createVersion,
  type Db,
  getAsset,
  getCandidateSet,
  listAssets,
  makeVersionCurrent,
  markCandidates,
  openDb,
  rebuildSearchIndex,
  registerBlob,
  schema,
  searchAssets,
  searchPromptOf,
  setAssetTags,
  setAutoMetadata,
  setVersionStatus,
  suggestTags,
  updateAsset,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(mkdtempSync(join(tmpdir(), "kiste-search-")));
});

const names = (r: { items: { name: string }[] }) => r.items.map((a) => a.name);

describe("normalizeTag", () => {
  test.each([
    ["Stil/LowPoly", "stil/lowpoly"],
    [" stil / low poly ", "stil/low-poly"],
    ["Farbe/Grün", "farbe/grün"],
    ["//a//b/", "a/b"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeTag(input)).toBe(expected);
  });

  test.each(["", "  / ", "a b?", "x".repeat(101)])("„%s“ ist ungültig", (input) => {
    expect(() => normalizeTag(input)).toThrow(expect.objectContaining({ code: "invalid" }));
  });
});

describe("Tags", () => {
  test("setzen, normalisieren, ersetzen und vorschlagen", () => {
    const p = createProject(db, { name: "P" });
    const a = createAsset(db, { project: p.id, name: "A" });
    const b = createAsset(db, { project: p.id, name: "B" });

    expect(setAssetTags(db, a.id, ["Stil/LowPoly", "stil/lowpoly", "held"]).tags).toEqual([
      "held",
      "stil/lowpoly",
    ]);
    setAssetTags(db, b.id, ["stil/realistisch", "held"]);
    expect(getAsset(db, b.id).tags).toEqual(["held", "stil/realistisch"]);

    expect(suggestTags(db, "St")).toEqual([
      { name: "stil/lowpoly", count: 1 },
      { name: "stil/realistisch", count: 1 },
    ]);
    expect(suggestTags(db)[0]).toEqual({ name: "held", count: 2 });

    setAssetTags(db, a.id, []);
    expect(getAsset(db, a.id).tags).toEqual([]);
    expect(suggestTags(db, "stil/l")).toEqual([]);
  });

  test("beim Anlegen: normalisiert wie `setAssetTags`, und der Index kennt sie sofort", () => {
    const p = createProject(db, { name: "P" });
    const created = createAsset(db, {
      project: p.id,
      name: "Wolke",
      tags: ["Stil/Rost", "stil/rost", "Schiff"],
    });
    expect(created.tags).toEqual(["schiff", "stil/rost"]);
    expect(getAsset(db, created.id).tags).toEqual(["schiff", "stil/rost"]);
    // Ein Wort, das nur als Tag vorkommt, trifft; der Tag-Filter ebenso.
    expect(names(searchAssets(db, { q: "rost" }))).toEqual(["Wolke"]);
    expect(names(searchAssets(db, { tag: "stil" }))).toEqual(["Wolke"]);
    // Ohne `tags` oder mit leerer Liste bleibt es wie bisher.
    expect(createAsset(db, { project: p.id, name: "Leer" }).tags).toEqual([]);
    expect(createAsset(db, { project: p.id, name: "Leer", tags: [] }).tags).toEqual([]);
  });

  test("ein ungültiger Tag beim Anlegen: Fehler `invalid`, weder Asset noch Tags noch Indexeintrag", () => {
    const p = createProject(db, { name: "P" });
    expect(() =>
      createAsset(db, { project: p.id, name: "Wolke", tags: ["gut", "kaputt?"] }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(listAssets(db, { project: p.id }).items).toEqual([]);
    expect(db.select().from(schema.tags).all()).toEqual([]);
    expect(searchAssets(db, { q: "wolke" }).items).toEqual([]);
  });
});

describe("searchAssets", () => {
  function seed() {
    const sb = createProject(db, { name: "Space Boys" });
    const other = createProject(db, { name: "Anderes" });
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
    const mk = (
      project: string,
      name: string,
      extra: { description?: string; tags?: string[]; prompt?: string } = {},
    ) => {
      const asset = createAsset(db, { project, name, description: extra.description });
      if (extra.tags) setAssetTags(db, asset.id, extra.tags);
      if (extra.prompt !== undefined) {
        const v = createVersion(db, {
          assetId: asset.id,
          files: [{ path: "a.png", sha256: "a".repeat(64), role: "main" }],
        });
        setAutoMetadata(db, v.id, { generator: { tool: "comfyui", prompt: extra.prompt } });
      }
      return asset;
    };
    return {
      rumpf: mk(sb.id, "Bergeschlepper Rumpf", {
        tags: ["stil/lowpoly", "schiff"],
        prompt: "orange spaceship hull, studio light",
      }),
      anker: mk(sb.id, "Anker", {
        description: "Schwerer Anker aus Eisen",
        tags: ["stil/realistisch"],
        prompt: "rusty anchor",
      }),
      kabine: mk(other.id, "Kabine <b>alt</b>", {
        tags: ["stil"],
        prompt: "cozy cabin, spaceship interior",
      }),
      leer: mk(other.id, "Leer"),
    };
  }

  test("findet Wörter aus dem Prompt, dem Namen, der Beschreibung und den Tags", () => {
    seed();
    expect(names(searchAssets(db, { q: "hull" }))).toEqual(["Bergeschlepper Rumpf"]);
    expect(names(searchAssets(db, { q: "spaceship" }))).toHaveLength(2);
    expect(names(searchAssets(db, { q: "eisen" }))).toEqual(["Anker"]);
    expect(names(searchAssets(db, { q: "lowpoly" }))).toEqual(["Bergeschlepper Rumpf"]);
    expect(names(searchAssets(db, { q: "bergesch" }))).toEqual(["Bergeschlepper Rumpf"]);
    expect(names(searchAssets(db, { q: "spaceship cabin" }))).toEqual(["Kabine <b>alt</b>"]);
    expect(names(searchAssets(db, { q: "gibtsnicht" }))).toEqual([]);
    expect(names(searchAssets(db, { q: "!!!" }))).toEqual([]);
    // Anführungszeichen und Operatoren sind normale Wörter: `OR` wirkt als Präfix `or*` (→ „orange“).
    expect(names(searchAssets(db, { q: 'hull" OR' }))).toEqual(["Bergeschlepper Rumpf"]);
    expect(names(searchAssets(db, { q: "NEAR(spaceship" }))).toEqual([]);
  });

  test("Hervorhebungen sind escaptes HTML mit <mark>", () => {
    seed();
    const [hit] = searchAssets(db, { q: "kabine" }).items;
    expect(hit?.highlights?.name).toBe("<mark>Kabine</mark> &lt;b&gt;alt&lt;/b&gt;");
    const [prompt] = searchAssets(db, { q: "hull" }).items;
    expect(prompt?.highlights?.prompt).toBe("orange spaceship <mark>hull</mark>, studio light");
  });

  test("Tag-Filter trifft Unter-Tags; Filter lassen sich kombinieren", () => {
    seed();
    expect(names(searchAssets(db, { tag: "stil", sort: "name" }))).toEqual([
      "Anker",
      "Bergeschlepper Rumpf",
      "Kabine <b>alt</b>",
    ]);
    expect(names(searchAssets(db, { tag: "stil/lowpoly" }))).toEqual(["Bergeschlepper Rumpf"]);
    expect(names(searchAssets(db, { tag: "sti" }))).toEqual([]);
    expect(names(searchAssets(db, { q: "spaceship", project: "space-boys" }))).toEqual([
      "Bergeschlepper Rumpf",
    ]);
    expect(
      names(
        searchAssets(db, {
          tag: "stil",
          type: "image",
          status: "draft",
          project: "space-boys",
          sort: "name",
        }),
      ),
    ).toEqual(["Anker", "Bergeschlepper Rumpf"]);
    expect(names(searchAssets(db, { from: new Date(Date.now() + 60_000) }))).toEqual([]);
  });

  test("Treffer tragen das Listen-Thumbnail der aktuellen Version", () => {
    const p = createProject(db, { name: "P" });
    const a = createAsset(db, { project: p.id, name: "Bild" });
    const [main, thumb256, thumb1024] = ["a", "b", "c"].map((c) => c.repeat(64)) as [
      string,
      string,
      string,
    ];
    for (const sha256 of [main, thumb256, thumb1024])
      registerBlob(db, { sha256, size: 1, mime: "x/y" });
    const files = [{ path: "a.png", sha256: main, role: "main" as const }];
    const thumbnailOf = () => searchAssets(db).items[0]?.thumbnailSha256;

    expect(thumbnailOf()).toBeNull(); // noch keine Version
    createVersion(db, {
      assetId: a.id,
      files,
      renditions: [
        { kind: "thumb-256", sha256: thumb256 },
        { kind: "thumb-1024", sha256: thumb1024 },
      ],
    });
    expect(thumbnailOf()).toBe(thumb256);
    createVersion(db, { assetId: a.id, files }); // Version 2 hat noch kein Thumbnail
    expect(thumbnailOf()).toBeNull();
    makeVersionCurrent(db, a.id, 1);
    expect(thumbnailOf()).toBe(thumb256);
  });

  test("Ersteller-Filter nimmt Benutzer-ID oder Handle; ein Unbekannter trifft nichts", async () => {
    const user = await createFirstAdmin(db, {
      handle: "rainer",
      name: "Rainer",
      password: "geheimes-passwort",
    });
    const p = createProject(db, { name: "P" });
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
    const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
    const mine = createAsset(db, { project: p.id, name: "Von mir" });
    createVersion(db, { assetId: mine.id, files, createdBy: user.id });
    const other = createAsset(db, { project: p.id, name: "Von Agent" });
    createVersion(db, { assetId: other.id, files });

    expect(names(searchAssets(db, { creator: user.id }))).toEqual(["Von mir"]);
    expect(names(searchAssets(db, { creator: "rainer" }))).toEqual(["Von mir"]);
    expect(names(searchAssets(db, { creator: "Rainer" }))).toEqual(["Von mir"]);
    expect(names(searchAssets(db, { creator: "niemand" }))).toEqual([]);
  });

  test("Index folgt Änderungen: Umbenennen, Status, neue Version", () => {
    const { anker } = seed();
    updateAsset(db, anker.id, { name: "Bootsanker" });
    expect(names(searchAssets(db, { q: "bootsanker" }))).toEqual(["Bootsanker"]);
    setVersionStatus(db, { userId: null }, anker.id, 1, { status: "approved" });
    expect(names(searchAssets(db, { status: "approved" }))).toEqual(["Bootsanker"]);
  });

  test("Cursor-Pagination ohne Doppelte, für Relevanz und Datum", () => {
    const p = createProject(db, { name: "P" });
    for (let i = 0; i < 7; i++)
      createAsset(db, {
        project: p.id,
        name: `Rakete ${i}`,
        description: i % 2 ? "rakete rakete" : "",
      });
    for (const sort of ["relevance", "created", "name", "updated"] as const) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = searchAssets(db, { q: "rakete", sort, limit: 3, cursor });
        seen.push(...names(page));
        cursor = page.nextCursor;
      } while (cursor);
      expect(new Set(seen).size, sort).toBe(7);
      expect(seen, sort).toHaveLength(7);
    }
    expect(() => searchAssets(db, { cursor: "kaputt" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
  });

  test("100.000 Versionen, 10.000 Kommentare, 50 Kandidaten-Sets: Suchen und Filtern unter 300 ms", {
    timeout: 120_000,
  }, async () => {
    const raw = db.$client;
    // Ersteller (F-47): Mensch und Agent wechseln sich ab, damit jede Seite beide Arten nachschlägt.
    const human = await createFirstAdmin(db, {
      handle: "rainer",
      name: "Rainer",
      password: "geheimes-passwort",
    });
    const agent = createAgent(db, { handle: "comfy-bot", name: "ComfyUI Bot" });
    const words = [
      "orange",
      "rusty",
      "spaceship",
      "cabin",
      "forest",
      "hull",
      "anchor",
      "robot",
      "castle",
      "dragon",
    ];
    const tagNames = Array.from({ length: 40 }, (_, i) => `stil/variante-${i}`);
    const now = Date.now();
    raw.transaction(() => {
      const project = createProject(db, { name: "Last" });
      const insTag = raw.prepare("INSERT INTO tags (id, name) VALUES (?, ?)");
      for (const [i, name] of tagNames.entries()) insTag.run(`t${i}`, name);
      const insAsset = raw.prepare(
        "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, created_at, updated_at) VALUES (?, ?, ?, ?, '', ?, 1, ?, ?)",
      );
      const insVersion = raw.prepare(
        "INSERT INTO versions (id, asset_id, number, note, status, metadata, provenance, search_prompt, created_by, created_at) VALUES (?, ?, ?, '', ?, ?, '{}', ?, ?, ?)",
      );
      const setCurrent = raw.prepare("UPDATE assets SET current_version_id = ? WHERE id = ?");
      const insAssetTag = raw.prepare("INSERT INTO asset_tags (asset_id, tag_id) VALUES (?, ?)");
      const insComment = raw.prepare(
        "INSERT INTO comments (id, asset_id, version_id, parent_id, body, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      // 24.500 Assets mit je 4 Versionen und 50 Sets mit je 40 Kandidaten: zusammen 100.000 Versionen.
      for (let i = 0; i < 24_500; i++) {
        const id = `a${String(i).padStart(6, "0")}`;
        insAsset.run(
          id,
          project.id,
          id,
          `Asset ${i}`,
          i % 3 ? "image" : "model",
          now - i * 1000,
          now - i * 500,
        );
        for (let n = 1; n <= 4; n++) {
          const prompt = `${words[(i + n) % 10]} ${words[(i * 7 + n) % 10]} ${i === 4242 ? "zeppelin" : ""}`;
          const metadata = { auto: { generator: { tool: "comfyui", prompt } } };
          // Die aktuelle Version (4) stammt bei geraden `i` vom Agenten, bei ungeraden vom Menschen; die früheren umgekehrt.
          const byCurrent = i % 2 === 0 ? agent.id : human.id;
          insVersion.run(
            `${id}v${n}`,
            id,
            n,
            n === 4 && i % 5 === 0 ? "approved" : "draft",
            JSON.stringify(metadata),
            searchPromptOf(metadata, {}),
            n === 4 ? byCurrent : byCurrent === agent.id ? human.id : agent.id,
            now - i * 1000,
          );
        }
        setCurrent.run(`${id}v4`, id);
        insAssetTag.run(id, `t${i % 40}`);
        // Jedes fünfte Asset hat einen Thread aus Kommentar und Antwort; jeder zweite Thread ist offen.
        if (i % 5 === 0) {
          const body = `bitte ${words[i % 10]} heller ${i === 775 ? "kompassrose" : ""}`;
          const state = i % 10 === 0 ? "open" : "resolved";
          insComment.run(`${id}c1`, id, `${id}v4`, null, body, state, now - i * 1000);
          insComment.run(`${id}c2`, id, `${id}v4`, `${id}c1`, "erledigt", null, now - i * 1000);
        }
      }
      const insSet = raw.prepare(
        "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, kind, shared_provenance, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'image', 1, 'candidate_set', '{}', ?, ?)",
      );
      const insCandidate = raw.prepare("INSERT INTO candidates (version_id) VALUES (?)");
      for (let i = 0; i < 50; i++) {
        const id = `s${String(i).padStart(6, "0")}`;
        insSet.run(id, project.id, id, `Lauf ${i}`, now - i * 1000, now - i * 500);
        for (let n = 1; n <= 40; n++) {
          // Häufige Wörter wie bei den Assets; „luftschiff“ nur in einem Kandidaten mitten im Set.
          const prompt = `${words[(i + n) % 10]} ${i === 33 && n === 17 ? "luftschiff" : ""}`;
          const metadata = { auto: { generator: { tool: "comfyui", prompt } } };
          // Der erste Kandidat vom Agenten, die übrigen vom Menschen: Ersteller des Sets ist der Agent.
          insVersion.run(
            `${id}v${n}`,
            id,
            n,
            "draft",
            JSON.stringify(metadata),
            searchPromptOf(metadata, {}),
            n === 1 ? agent.id : human.id,
            now - i * 1000,
          );
          insCandidate.run(`${id}v${n}`);
        }
        setCurrent.run(`${id}v40`, id);
        // Je Set zwei Threads an Kandidaten, einer offen: zusammen wieder 10.000 Kommentare.
        for (const n of [5, 25]) {
          const state = n === 5 ? "open" : "resolved";
          insComment.run(`${id}c${n}`, id, `${id}v${n}`, null, "seed passt", state, now - i * 1000);
          insComment.run(`${id}r${n}`, id, `${id}v${n}`, `${id}c${n}`, "ok", null, now - i * 1000);
        }
      }
    })();
    rebuildSearchIndex(db);
    expect(raw.prepare("SELECT count(*) AS n FROM versions").get()).toEqual({ n: 100_000 });
    expect(raw.prepare("SELECT count(*) AS n FROM comments").get()).toEqual({ n: 10_000 });

    const timed = (filter: Parameters<typeof searchAssets>[1]) => {
      searchAssets(db, filter); // Aufwärmen (Statements, Seiten-Cache)
      const start = performance.now();
      const result = searchAssets(db, filter);
      return { ms: performance.now() - start, result };
    };
    // Suche nach Bedarf (F-46): ODER mit vielen Treffern, „Freigegebene zuerst“ samt zweiter Seite, Assets und Sets.
    const bedarf = { q: "spaceship rusty dragon", match: "any", sort: "approved" } as const;
    const bedarfSeite1 = timed(bedarf);
    const cases = {
      seltenesWort: timed({ q: "zeppelin" }),
      haeufigesWort: timed({ q: "spaceship" }),
      zweiWoerter: timed({ q: "rusty dragon", type: "image" }),
      tagFilter: timed({ tag: "stil/variante-7", status: "approved" }),
      tagHierarchie: timed({ tag: "stil", sort: "name" }),
      ohneSuche: timed({ type: "model", sort: "updated" }),
      kommentarWort: timed({ q: "kompassrose" }),
      offeneKommentare: timed({ openComments: true, sort: "updated" }),
      offeneKommentareMitSuche: timed({ q: "spaceship", openComments: true }),
      setPromptWort: timed({ kind: "candidate_set", q: "luftschiff" }),
      setsHaeufigesWort: timed({ kind: "candidate_set", q: "spaceship" }),
      setsOhneSuche: timed({ kind: "candidate_set", sort: "updated" }),
      oderDreiWoerter: timed({ q: "spaceship rusty dragon", match: "any" }),
      oderAchtWoerter: timed({
        q: "spaceship rusty dragon hull castle forest robot cabin",
        match: "any",
      }),
      freigegebeneZuerst: bedarfSeite1,
      freigegebeneZuerstSeite2: timed({ ...bedarf, cursor: bedarfSeite1.result.nextCursor }),
      freigegebeneZuerstMitFilter: timed({ ...bedarf, type: "image", tag: "stil" }),
      freigegebeneOhneSuche: timed({ sort: "approved" }),
      setsUndAssets: timed({ kind: "any", q: "spaceship", match: "any", sort: "updated" }),
      setsUndAssetsFreigegebeneZuerst: timed({ kind: "any", q: "spaceship", sort: "approved" }),
    };
    expect(names(cases.seltenesWort.result)).toEqual(["Asset 4242"]);
    expect(cases.haeufigesWort.result.items).toHaveLength(50);
    expect(cases.haeufigesWort.result.items.every((a) => a.kind === "asset")).toBe(true);
    expect(names(cases.setPromptWort.result)).toEqual(["Lauf 33"]);
    expect(searchAssets(db, { q: "luftschiff" }).items).toEqual([]);
    expect(cases.setsHaeufigesWort.result.items).toHaveLength(50);
    expect(cases.setsOhneSuche.result.items).toHaveLength(50);
    expect(cases.setsOhneSuche.result.items.every((a) => a.kind === "candidate_set")).toBe(true);
    expect(names(cases.kommentarWort.result)).toEqual(["Asset 775"]);
    expect(cases.offeneKommentare.result.items).toHaveLength(50);
    expect(cases.offeneKommentare.result.items.every((a) => a.openComments === 1)).toBe(true);
    expect(cases.offeneKommentare.result.items.every((a) => a.kind === "asset")).toBe(true);
    expect(cases.oderDreiWoerter.result.items).toHaveLength(50);
    expect(cases.oderAchtWoerter.result.items).toHaveLength(50);
    expect(cases.freigegebeneZuerst.result.items.every((a) => a.status === "approved")).toBe(true);
    expect(cases.freigegebeneZuerstSeite2.result.items).toHaveLength(50);
    expect(cases.freigegebeneZuerstMitFilter.result.items).toHaveLength(50);
    expect(names(cases.freigegebeneOhneSuche.result).slice(0, 3)).toEqual([
      "Asset 0",
      "Asset 5",
      "Asset 10",
    ]);
    const kinds = (r: typeof cases.setsUndAssets.result) => new Set(r.items.map((a) => a.kind));
    expect(kinds(cases.setsUndAssets.result)).toEqual(new Set(["asset", "candidate_set"]));
    // Sets zählen wie Entwürfe: Auf der ersten Seite stehen noch Freigegebene.
    expect(kinds(cases.setsUndAssetsFreigegebeneZuerst.result)).toEqual(new Set(["asset"]));
    // Ersteller und Zähler (F-47) gehören zu jeder Antwort, also auch zu den Messungen: bei Assets der Ersteller der
    // aktuellen Version ohne Zähler, bei Sets der des ersten Kandidaten mit den Zählern aller 40.
    const assetCreator = (a: { name: string }) =>
      Number(a.name.slice("Asset ".length)) % 2 === 0 ? "comfy-bot" : "rainer";
    expect(
      cases.haeufigesWort.result.items.every(
        (a) => a.creator?.handle === assetCreator(a) && a.counts === null,
      ),
    ).toBe(true);
    expect(
      cases.setsOhneSuche.result.items.every(
        (s) => s.creator?.handle === "comfy-bot" && s.counts?.total === 40 && s.counts.none === 40,
      ),
    ).toBe(true);
    expect(
      cases.setsUndAssets.result.items.every((h) =>
        h.kind === "asset"
          ? h.creator?.handle === assetCreator(h) && h.counts === null
          : h.creator?.handle === "comfy-bot" && h.counts?.total === 40,
      ),
    ).toBe(true);
    for (const [name, { ms }] of Object.entries(cases)) {
      expect(ms, `${name}: ${ms.toFixed(1)} ms`).toBeLessThan(300);
    }
  });
});

describe("Suche nach Bedarf (F-46)", () => {
  const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
  beforeEach(() => {
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  });

  /** Asset mit einer Version im gewünschten Status (`userId: null`: ein Mensch, der auch freigeben darf). */
  function mk(
    project: string,
    name: string,
    extra: { description?: string; tags?: string[]; status?: VersionStatus } = {},
  ) {
    const asset = createAsset(db, { project, name, description: extra.description });
    if (extra.tags) setAssetTags(db, asset.id, extra.tags);
    const version = createVersion(db, { assetId: asset.id, files });
    if (extra.status && extra.status !== "draft") {
      setVersionStatus(db, { userId: null }, asset.id, version.number, { status: extra.status });
    }
    return asset;
  }
  const setCreatedAt = (id: string, at: number) =>
    db.$client.prepare("UPDATE assets SET created_at = ? WHERE id = ?").run(at, id);

  /** Alle Seiten nacheinander; `limit` klein, damit der Cursor mehrfach gebraucht wird. */
  function pages(filter: Parameters<typeof searchAssets>[1], limit: number) {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = searchAssets(db, { ...filter, limit, cursor });
      seen.push(...names(page));
      cursor = page.nextCursor;
    } while (cursor);
    return seen;
  }

  const need = "hintergrundmusik ruhig weltraum";
  /** Drei Beschreibungen mit allen, mit zwei und mit einem Wort des Bedarfs; die Füller geben `bm25` Wörter zum Gewichten. */
  function seedNeed() {
    const p = createProject(db, { name: "Musik" });
    const alle = mk(p.id, "Weite", {
      description: "Ruhige Hintergrundmusik für das Weltraum-Level",
    });
    const zwei = mk(p.id, "Nebel", { description: "Ruhig und weit, wie im Weltraum" });
    const eins = mk(p.id, "Kneipe", { description: "Hintergrundmusik für die Kneipe" });
    for (let i = 0; i < 12; i++) {
      mk(p.id, `Füller ${i}`, { description: "Explosion, Schwert und Brücke" });
    }
    return { p, alle, zwei, eins };
  }

  describe("match", () => {
    test("`all` ist der Standard und verlangt alle Wörter, `any` genügt eines", () => {
      seedNeed();
      expect(names(searchAssets(db, { q: need }))).toEqual(["Weite"]);
      expect(names(searchAssets(db, { q: need, match: "all" }))).toEqual(["Weite"]);
      expect(names(searchAssets(db, { q: need, match: "any" })).sort()).toEqual([
        "Kneipe",
        "Nebel",
        "Weite",
      ]);
      expect(names(searchAssets(db, { q: "gibtsnicht", match: "any" }))).toEqual([]);
      expect(names(searchAssets(db, { q: "!!!", match: "any" }))).toEqual([]);
    });

    test("mehr getroffene Wörter ranken höher: alle drei vor zwei vor einem", () => {
      seedNeed();
      expect(names(searchAssets(db, { q: need, match: "any" }))).toEqual([
        "Weite",
        "Nebel",
        "Kneipe",
      ]);
      // Die Reihenfolge der Wörter in der Anfrage ändert die Rangfolge nicht.
      expect(
        names(searchAssets(db, { q: "weltraum ruhig hintergrundmusik", match: "any" })),
      ).toEqual(["Weite", "Nebel", "Kneipe"]);
    });

    test("mehr getroffene Wörter ranken höher, auch gegen kürzere Texte und Treffer im Namen", () => {
      // `bm25` allein stellte das kurze Asset mit Treffern im Namen (Gewicht 10) vor den langen Text mit allen Wörtern.
      const p = createProject(db, { name: "Musik" });
      mk(p.id, "Weltraum ruhig");
      mk(p.id, "Track 7", {
        description:
          "Lange Beschreibung über viele Dinge, die mit Spiel, Musik und Level zu tun haben: ruhig gespielte Hintergrundmusik für den Weltraum",
      });
      for (let i = 0; i < 12; i++) mk(p.id, `Füller ${i}`, { description: "Explosion, Schwert" });
      expect(names(searchAssets(db, { q: need, match: "any" }))).toEqual([
        "Track 7",
        "Weltraum ruhig",
      ]);
    });

    test("ein wiederholtes Wort zählt nicht mehrfach", () => {
      const p = createProject(db, { name: "Musik" });
      mk(p.id, "Eins", { description: "Ruhig" });
      mk(p.id, "Zwei", { description: "Weltraum Hintergrundmusik" });
      for (let i = 0; i < 12; i++) mk(p.id, `Füller ${i}`, { description: "Explosion, Schwert" });
      expect(
        names(searchAssets(db, { q: "ruhig RUHIG ruhig weltraum hintergrundmusik", match: "any" })),
      ).toEqual(["Zwei", "Eins"]);
    });

    test("jedes Wort gilt auch als Wortanfang", () => {
      seedNeed();
      expect(names(searchAssets(db, { q: "hintergrund ruh weltr", match: "any" }))).toEqual([
        "Weite",
        "Nebel",
        "Kneipe",
      ]);
    });

    test("ein einzelnes Wort sucht mit `any` wie mit `all`", () => {
      seedNeed();
      for (const q of ["weltraum", "ruh"]) {
        expect(searchAssets(db, { q, match: "any" })).toEqual(searchAssets(db, { q }));
      }
    });

    test("Operatoren und Anführungszeichen bleiben normale Wörter", () => {
      seedNeed();
      // `NOT` und `NEAR` würden in FTS5 etwas bedeuten; hier sind es Wörter wie „weltraum“.
      expect(names(searchAssets(db, { q: "weltraum NOT kneipe", match: "any" })).sort()).toEqual([
        "Kneipe",
        "Nebel",
        "Weite",
      ]);
      expect(names(searchAssets(db, { q: 'NEAR(weltraum" OR', match: "any" })).sort()).toEqual([
        "Nebel",
        "Weite",
      ]);
    });

    test("Hervorhebungen markieren jedes getroffene Wort", () => {
      seedNeed();
      const [alle, zwei] = searchAssets(db, { q: need, match: "any" }).items;
      expect(alle?.highlights?.description).toBe(
        "<mark>Ruhige</mark> <mark>Hintergrundmusik</mark> für das <mark>Weltraum</mark>-Level",
      );
      expect(zwei?.highlights?.description).toBe(
        "<mark>Ruhig</mark> und weit, wie im <mark>Weltraum</mark>",
      );
    });

    test("Filter, Sortierung und Cursor wirken wie bei `all`", () => {
      const { p } = seedNeed();
      const hit = mk(p.id, "Wald", {
        description: "Ruhiger Wald",
        tags: ["natur"],
        status: "approved",
      });
      const filter = { q: need, match: "any" } as const;
      expect(names(searchAssets(db, { ...filter, status: "approved" }))).toEqual(["Wald"]);
      expect(names(searchAssets(db, { ...filter, tag: "natur" }))).toEqual(["Wald"]);
      expect(names(searchAssets(db, { ...filter, sort: "name" }))).toEqual([
        "Kneipe",
        "Nebel",
        "Wald",
        "Weite",
      ]);
      for (const sort of ["relevance", "created", "updated", "name"] as const) {
        const all = names(searchAssets(db, { ...filter, sort }));
        expect(pages({ ...filter, sort }, 1), sort).toEqual(all);
        expect(pages({ ...filter, sort }, 3), sort).toEqual(all);
      }
      expect(hit.name).toBe("Wald");
    });
  });

  describe("matchedTerms", () => {
    test("nennen je Feld die Suchwörter, die dort getroffen haben, in der Reihenfolge der Anfrage", () => {
      const p = createProject(db, { name: "Musik" });
      mk(p.id, "Weltraum", { description: "Ruhige Musik", tags: ["ruhig", "natur"] });
      for (let i = 0; i < 6; i++) mk(p.id, `Füller ${i}`, { description: "Explosion" });
      const [hit] = searchAssets(db, { q: "Ruhig weltraum musik", match: "any" }).items;
      expect(hit?.matchedTerms).toEqual({
        name: ["weltraum"],
        description: ["Ruhig", "musik"],
        tags: ["Ruhig"],
      });
    });

    test("auch bei `all`; jedes Wort steht nur einmal, auch wenn die Anfrage es wiederholt", () => {
      const { alle } = seedNeed();
      const [hit] = searchAssets(db, { q: "weltraum Weltraum ruhig" }).items;
      expect(hit?.id).toBe(alle.id);
      expect(hit?.matchedTerms).toEqual({ description: ["weltraum", "ruhig"] });
    });

    test("auch aus dem Prompt der aktuellen Version und aus Kommentaren", () => {
      const p = createProject(db, { name: "P" });
      const asset = createAsset(db, { project: p.id, name: "Rumpf" });
      const version = createVersion(db, { assetId: asset.id, files });
      setAutoMetadata(db, version.id, {
        generator: { tool: "comfyui", prompt: "orange spaceship hull, studio light" },
      });
      createComment(
        db,
        { userId: null, mayModerate: true },
        { assetId: asset.id, body: "Mehr Licht am hull" },
      );
      for (let i = 0; i < 6; i++) mk(p.id, `Füller ${i}`, { description: "Explosion" });
      const [hit] = searchAssets(db, { q: "hull studio licht orange", match: "any" }).items;
      expect(hit?.matchedTerms).toEqual({
        prompt: ["hull", "studio", "orange"],
        comments: ["hull", "licht"],
      });
    });

    test("geprüft werden höchstens die ersten 32 verschiedenen Wörter; die Suche selbst findet auch das 33.", () => {
      seedNeed();
      const hits = (unknown: number) =>
        searchAssets(db, {
          q: `${Array.from({ length: unknown }, (_, i) => `unbekannt${i}`).join(" ")} weltraum`,
          match: "any",
        }).items;
      expect(hits(31).map((h) => h.matchedTerms)).toEqual([
        { description: ["weltraum"] },
        { description: ["weltraum"] },
      ]);
      expect(hits(32).map((h) => h.matchedTerms)).toEqual([{}, {}]);
    });

    test("ohne Suchwort gibt es keine", () => {
      seedNeed();
      for (const hit of searchAssets(db).items) expect(hit.matchedTerms).toBeUndefined();
    });
  });

  describe("sort=approved („Freigegebene zuerst“)", () => {
    /** Je Status Treffer mit hoher (Name), mittlerer (Tag) und niedriger (Beschreibung) Relevanz für „anker“. */
    function seedStatuses() {
      const p = createProject(db, { name: "P" });
      mk(p.id, "Anker verworfen", { status: "rejected" });
      mk(p.id, "Anker Entwurf", { status: "draft" });
      mk(p.id, "Teil Tag", { tags: ["anker"], status: "draft" });
      mk(p.id, "Anker Prüfung", { status: "review" });
      mk(p.id, "Teil Text", { description: "ein Anker aus Eisen", status: "approved" });
      mk(p.id, "Anker frei", { status: "approved" });
      for (let i = 0; i < 8; i++) mk(p.id, `Füller ${i}`, { description: "Schwert und Brücke" });
      return p;
    }

    test("Freigegebene vor allen anderen, dann nach Relevanz; Verworfene stehen zuletzt, bleiben aber sichtbar", () => {
      seedStatuses();
      expect(names(searchAssets(db, { q: "anker", sort: "approved" }))).toEqual([
        "Anker frei",
        "Teil Text",
        "Anker Prüfung",
        "Anker Entwurf",
        "Teil Tag",
        "Anker verworfen",
      ]);
      // Nach Relevanz allein stünde das schwächere Freigegebene hinter den Namenstreffern.
      const byRelevance = names(searchAssets(db, { q: "anker" }));
      expect(byRelevance.indexOf("Teil Text")).toBeGreaterThan(
        byRelevance.indexOf("Anker verworfen"),
      );
    });

    test("mit `any` zählt erst der Rang, dann die Zahl der getroffenen Wörter", () => {
      const p = createProject(db, { name: "P" });
      mk(p.id, "Eins frei", { description: "Hintergrundmusik", status: "approved" });
      mk(p.id, "Alle Prüfung", {
        description: "Ruhige Hintergrundmusik für das Weltraum-Level",
        status: "review",
      });
      mk(p.id, "Zwei frei", { description: "Ruhig, wie im Weltraum", status: "approved" });
      mk(p.id, "Alle frei", {
        description: "Ruhige Hintergrundmusik für das Weltraum-Level",
        status: "approved",
      });
      for (let i = 0; i < 10; i++) mk(p.id, `Füller ${i}`, { description: "Explosion, Schwert" });
      expect(names(searchAssets(db, { q: need, match: "any", sort: "approved" }))).toEqual([
        "Alle frei",
        "Zwei frei",
        "Eins frei",
        "Alle Prüfung",
      ]);
    });

    test("ohne Suchwort: Rang des Status, innerhalb der Gruppe die neuesten zuerst", () => {
      const p = createProject(db, { name: "P" });
      const statuses: VersionStatus[] = [
        "draft",
        "approved",
        "rejected",
        "review",
        "approved",
        "draft",
      ];
      const list = statuses.map((status, i) => {
        const asset = mk(p.id, `A${i}`, { status });
        setCreatedAt(asset.id, 1_700_000_000_000 + i * 1000);
        return asset;
      });
      expect(names(searchAssets(db, { sort: "approved" }))).toEqual([
        "A4",
        "A1",
        "A3",
        "A5",
        "A0",
        "A2",
      ]);
      expect(list).toHaveLength(6);
    });

    test("Blättern per Cursor über mehrere Seiten verliert und doppelt nichts", () => {
      const p = createProject(db, { name: "P" });
      const order: VersionStatus[] = ["rejected", "draft", "approved", "review"];
      const rank = new Map<string, number>();
      for (let i = 0; i < 16; i++) {
        const status = order[i % 4] ?? "draft";
        const asset = mk(p.id, `Anker ${i}`, {
          description: i % 3 === 0 ? "anker anker" : i % 3 === 1 ? "ein anker" : "",
          tags: i % 2 ? ["anker"] : [],
          status,
        });
        setCreatedAt(asset.id, 1_700_000_000_000 + i * 1000);
        rank.set(asset.name, ["approved", "review", "draft", "rejected"].indexOf(status));
      }
      for (let i = 0; i < 8; i++) {
        rank.set(mk(p.id, `Füller ${i}`, { description: "Schwert und Brücke" }).name, 2);
      }

      for (const filter of [
        { q: "anker" },
        { q: "anker", match: "any" as const },
        { q: "ein anker aus eisen", match: "any" as const },
        {},
      ]) {
        const label = JSON.stringify(filter);
        const all = names(searchAssets(db, { ...filter, sort: "approved", limit: 100 }));
        expect(new Set(all).size, label).toBe(all.length);
        // Der Rang des Status wächst über die ganze Liste, auch über Seitengrenzen hinweg.
        const ranks = all.map((name) => rank.get(name));
        expect(ranks, label).toEqual([...ranks].sort((a, b) => (a ?? 0) - (b ?? 0)));
        for (const limit of [1, 2, 3, 5, 7]) {
          expect(pages({ ...filter, sort: "approved" }, limit), `${label} ${limit}`).toEqual(all);
        }
      }
    });
  });

  describe("kind=any", () => {
    function seedKinds() {
      const p = createProject(db, { name: "P" });
      const frei = mk(p.id, "Anker frei", { status: "approved" });
      const entwurf = mk(p.id, "Anker Entwurf");
      const verworfen = mk(p.id, "Anker verworfen", { status: "rejected" });
      const set = createCandidateSet(db, { project: p.id, name: "Anker-Lauf" });
      registerBlob(db, { sha256: "b".repeat(64), size: 1, mime: "image/png" });
      addCandidates(db, set.id, [
        {
          files: [{ path: "b.png", sha256: "b".repeat(64), role: "main" }],
          provenance: { prompt: "rostiger anker" },
        },
      ]);
      for (let i = 0; i < 6; i++) mk(p.id, `Füller ${i}`, { description: "Schwert und Brücke" });
      return { p, frei, entwurf, verworfen, set };
    }

    test("Assets und Sets stehen in einer Liste; ohne `kind` bleibt es bei Assets", () => {
      const { set } = seedKinds();
      expect(names(searchAssets(db, { q: "anker", sort: "name" }))).toEqual([
        "Anker Entwurf",
        "Anker frei",
        "Anker verworfen",
      ]);
      const both = searchAssets(db, { q: "anker", kind: "any", sort: "name" });
      expect(names(both)).toEqual(["Anker Entwurf", "Anker frei", "Anker verworfen", "Anker-Lauf"]);
      expect(both.items.map((a) => a.kind)).toEqual(["asset", "asset", "asset", "candidate_set"]);
      expect(names(searchAssets(db, { q: "anker", kind: "candidate_set" }))).toEqual([
        "Anker-Lauf",
      ]);
      // Der Prompt der Kandidaten gehört zum Set.
      expect(names(searchAssets(db, { q: "rostiger", kind: "any" }))).toEqual(["Anker-Lauf"]);
      expect(searchAssets(db, { q: "rostiger", kind: "any" }).items[0]?.id).toBe(set.id);
    });

    test("ohne Suchwort listet `any` alle, Filter und Cursor wirken auf beide Arten", () => {
      seedKinds();
      expect(searchAssets(db, { kind: "any", limit: 100 }).items).toHaveLength(10);
      expect(names(searchAssets(db, { kind: "any", type: "other", q: "lauf" }))).toEqual([]);
      for (const sort of ["created", "updated", "name", "approved"] as const) {
        const all = names(searchAssets(db, { kind: "any", sort, limit: 100 }));
        expect(all, sort).toHaveLength(10);
        expect(pages({ kind: "any", sort }, 3), sort).toEqual(all);
      }
    });

    test("ein Statusfilter schließt Sets aus; bei `kind=candidate_set` bleibt er ohne Wirkung", () => {
      seedKinds();
      expect(names(searchAssets(db, { q: "anker", kind: "any", status: "draft" }))).toEqual([
        "Anker Entwurf",
      ]);
      expect(names(searchAssets(db, { q: "anker", kind: "any", status: "approved" }))).toEqual([
        "Anker frei",
      ]);
      expect(
        names(searchAssets(db, { q: "anker", kind: "candidate_set", status: "approved" })),
      ).toEqual(["Anker-Lauf"]);
    });

    test("ein Set zählt beim Rang wie ein Entwurf", () => {
      seedKinds();
      const order = names(searchAssets(db, { q: "anker", kind: "any", sort: "approved" }));
      expect(order[0]).toBe("Anker frei");
      expect(order.at(-1)).toBe("Anker verworfen");
      expect(order.slice(1, 3).sort()).toEqual(["Anker Entwurf", "Anker-Lauf"]);
    });

    test("Ersteller: bei Assets der der aktuellen Version, bei Sets der des ersten Kandidaten", async () => {
      const user = await createFirstAdmin(db, {
        handle: "rainer",
        name: "Rainer",
        password: "geheimes-passwort",
      });
      const p = createProject(db, { name: "P" });
      const mine = createAsset(db, { project: p.id, name: "Mein Asset" });
      createVersion(db, { assetId: mine.id, files, createdBy: user.id });
      mk(p.id, "Fremdes Asset");
      const set = createCandidateSet(db, { project: p.id, name: "Mein Set" });
      addCandidates(db, set.id, [{ files }], user.id);
      createCandidateSet(db, { project: p.id, name: "Fremdes Set" });

      expect(names(searchAssets(db, { kind: "any", creator: "rainer", sort: "name" }))).toEqual([
        "Mein Asset",
        "Mein Set",
      ]);
      expect(names(searchAssets(db, { kind: "any", creator: "niemand" }))).toEqual([]);
    });
  });
});

describe("Ersteller und Zähler am Treffer (F-47)", () => {
  const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
  beforeEach(() => {
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  });

  /** Ein Mensch, ein Agent und ein Projekt. */
  async function people() {
    const rainer = await createFirstAdmin(db, {
      handle: "rainer",
      name: "Rainer",
      password: "geheimes-passwort",
    });
    const bot = createAgent(db, { handle: "comfy-bot", name: "ComfyUI Bot" });
    return { rainer, bot, p: createProject(db, { name: "P" }) };
  }
  const refOf = (u: { id: string; handle: string; name: string }, kind: "human" | "agent") => ({
    id: u.id,
    handle: u.handle,
    name: u.name,
    kind,
  });
  /** Die Treffer einer Seite nach Name. */
  const byName = (filter: Parameters<typeof searchAssets>[1]) =>
    Object.fromEntries(searchAssets(db, { limit: 100, ...filter }).items.map((h) => [h.name, h]));

  test("Asset: Ersteller der aktuellen Version, `null` ohne Version oder ohne Benutzer; Zähler gibt es nur bei Sets", async () => {
    const { rainer, bot, p } = await people();
    const wechsel = createAsset(db, { project: p.id, name: "Wechsel" });
    createVersion(db, { assetId: wechsel.id, files, createdBy: rainer.id });
    createVersion(db, { assetId: wechsel.id, files, createdBy: bot.id });
    createAsset(db, { project: p.id, name: "Ohne Version" });
    // Das Admin-Token handelt ohne Benutzer.
    createVersion(db, { assetId: createAsset(db, { project: p.id, name: "Vom Token" }).id, files });
    createCandidateSet(db, { project: p.id, name: "Ein Set" }); // eine gemischte Seite

    // Mit `kind: any` und ohne Suchwort stehen Asset und Set auf einer Seite.
    let hits = byName({ kind: "any" });
    expect(hits.Wechsel?.creator).toEqual(refOf(bot, "agent")); // die aktuelle Version, nicht die erste
    expect(hits["Ohne Version"]?.creator).toBeNull();
    expect(hits["Vom Token"]?.creator).toBeNull();
    for (const name of ["Wechsel", "Ohne Version", "Vom Token"]) {
      expect(hits[name]?.counts, name).toBeNull();
    }
    expect(hits["Ein Set"]?.counts).not.toBeNull();

    // Wer die aktuelle Version ist, entscheidet.
    makeVersionCurrent(db, wechsel.id, 1);
    hits = byName({ kind: "any" });
    expect(hits.Wechsel?.creator).toEqual(refOf(rainer, "human"));
  });

  test("Set: Ersteller des ersten Kandidaten und die Zähler, wie `getCandidateSet` sie nennt", async () => {
    const { rainer, bot, p } = await people();
    const lauf = createCandidateSet(db, { project: p.id, name: "Lauf" });
    // Der erste Kandidat stammt vom Agenten, die späteren von Rainer: Ersteller des Sets ist der erste.
    addCandidates(db, lauf.id, [{ files }, { files }], bot.id);
    const later = addCandidates(db, lauf.id, [{ files }, { files }], rainer.id);
    markCandidates(db, { userId: rainer.id }, lauf.id, {
      ids: [later[0]?.id ?? ""],
      mark: "favorite",
    });
    markCandidates(db, { userId: rainer.id }, lauf.id, {
      ids: [later[1]?.id ?? ""],
      mark: "rejected",
    });
    createCandidateSet(db, { project: p.id, name: "Leer" });
    // Der erste Kandidat ohne Benutzer (Admin-Token), spätere mit: Das Set hat keinen Ersteller.
    const vomToken = createCandidateSet(db, { project: p.id, name: "Vom Token" });
    addCandidates(db, vomToken.id, [{ files }]);
    addCandidates(db, vomToken.id, [{ files }], rainer.id);

    const { items } = searchAssets(db, { kind: "candidate_set", limit: 100 });
    expect(items).toHaveLength(3);
    for (const hit of items) {
      const set = getCandidateSet(db, hit.id);
      expect({ creator: hit.creator, counts: hit.counts }, hit.name).toEqual({
        creator: set.creator,
        counts: set.counts,
      });
    }
    const sets = byName({ kind: "candidate_set" });
    expect(sets.Lauf).toMatchObject({
      creator: refOf(bot, "agent"),
      counts: { none: 2, favorite: 1, rejected: 1, total: 4, promoted: 0 },
    });
    // Ein Set ohne Kandidaten hat Zähler (alle null), aber keinen Ersteller.
    expect(sets.Leer).toMatchObject({
      creator: null,
      counts: { none: 0, favorite: 0, rejected: 0, total: 0, promoted: 0 },
    });
    expect(sets["Vom Token"]).toMatchObject({ creator: null, counts: { none: 2, total: 2 } });
  });

  test("mit Ersteller und Zählern kostet eine Seite gleich viele Abfragen, ob vier oder dreißig Treffer", async () => {
    const { rainer, bot, p } = await people();
    for (let i = 0; i < 15; i++) {
      const n = String(i).padStart(2, "0");
      createVersion(db, {
        assetId: createAsset(db, { project: p.id, name: `Anker ${n} Asset` }).id,
        files,
        createdBy: i % 2 ? rainer.id : bot.id,
      });
      const set = createCandidateSet(db, { project: p.id, name: `Anker ${n} Set` });
      addCandidates(db, set.id, [{ files }, { files }], i % 2 ? bot.id : rainer.id);
    }
    // Nach Name stehen Asset und Set abwechselnd: Beide Seiten enthalten beide Arten.
    const filter = { kind: "any", sort: "name" } as const;
    const prepare = vi.spyOn(db.$client, "prepare");
    const queries = (limit: number) => {
      prepare.mockClear();
      const { items } = searchAssets(db, { ...filter, limit });
      expect(items).toHaveLength(limit);
      for (const hit of items) {
        expect(hit.creator, hit.name).not.toBeNull();
        expect(hit.counts === null, hit.name).toBe(hit.kind === "asset");
      }
      return prepare.mock.calls.length;
    };
    const few = queries(4);
    const many = queries(30);
    prepare.mockRestore();
    expect(few).toBeGreaterThan(0);
    expect(many).toBe(few);
  });
});
