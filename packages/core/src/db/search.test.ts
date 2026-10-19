import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { normalizeTag } from "../index.ts";
import {
  createAsset,
  createFirstAdmin,
  createProject,
  createVersion,
  type Db,
  getAsset,
  makeVersionCurrent,
  openDb,
  rebuildSearchIndex,
  registerBlob,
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
  }, () => {
    const raw = db.$client;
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
        "INSERT INTO versions (id, asset_id, number, note, status, metadata, provenance, search_prompt, created_at) VALUES (?, ?, ?, '', ?, ?, '{}', ?, ?)",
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
          insVersion.run(
            `${id}v${n}`,
            id,
            n,
            n === 4 && i % 5 === 0 ? "approved" : "draft",
            JSON.stringify(metadata),
            searchPromptOf(metadata, {}),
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
          insVersion.run(
            `${id}v${n}`,
            id,
            n,
            "draft",
            JSON.stringify(metadata),
            searchPromptOf(metadata, {}),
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
    for (const [name, { ms }] of Object.entries(cases)) {
      expect(ms, `${name}: ${ms.toFixed(1)} ms`).toBeLessThan(300);
    }
  });
});
