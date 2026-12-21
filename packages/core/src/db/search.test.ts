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
  openDb,
  promoteCandidates,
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
    ["Style/LowPoly", "style/lowpoly"],
    [" style / low poly ", "style/low-poly"],
    ["Color/Grün", "color/grün"], // non-ASCII letters stay
    ["//a//b/", "a/b"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeTag(input)).toBe(expected);
  });

  test.each(["", "  / ", "a b?", "x".repeat(101)])('"%s" is invalid', (input) => {
    expect(() => normalizeTag(input)).toThrow(expect.objectContaining({ code: "invalid" }));
  });
});

describe("Tags", () => {
  test("sets, normalizes, replaces and suggests", () => {
    const p = createProject(db, { name: "P" });
    const a = createAsset(db, { project: p.id, name: "A" });
    const b = createAsset(db, { project: p.id, name: "B" });

    expect(setAssetTags(db, a.id, ["Style/LowPoly", "style/lowpoly", "hero"]).tags).toEqual([
      "hero",
      "style/lowpoly",
    ]);
    setAssetTags(db, b.id, ["style/realistic", "hero"]);
    expect(getAsset(db, b.id).tags).toEqual(["hero", "style/realistic"]);

    expect(suggestTags(db, "St")).toEqual([
      { name: "style/lowpoly", count: 1 },
      { name: "style/realistic", count: 1 },
    ]);
    expect(suggestTags(db)[0]).toEqual({ name: "hero", count: 2 });

    setAssetTags(db, a.id, []);
    expect(getAsset(db, a.id).tags).toEqual([]);
    expect(suggestTags(db, "style/l")).toEqual([]);
  });

  test("on creation: normalized like `setAssetTags`, and the index knows them at once", () => {
    const p = createProject(db, { name: "P" });
    const created = createAsset(db, {
      project: p.id,
      name: "Cloud",
      tags: ["Style/Rust", "style/rust", "Ship"],
    });
    expect(created.tags).toEqual(["ship", "style/rust"]);
    expect(getAsset(db, created.id).tags).toEqual(["ship", "style/rust"]);
    // A word that occurs only as a tag hits; so does the tag filter.
    expect(names(searchAssets(db, { q: "rust" }))).toEqual(["Cloud"]);
    expect(names(searchAssets(db, { tag: "style" }))).toEqual(["Cloud"]);
    // Without `tags` or with an empty list it stays as before.
    expect(createAsset(db, { project: p.id, name: "Empty" }).tags).toEqual([]);
    expect(createAsset(db, { project: p.id, name: "Empty", tags: [] }).tags).toEqual([]);
  });

  test("an invalid tag on creation: error `invalid`, neither asset nor tags nor index entry", () => {
    const p = createProject(db, { name: "P" });
    expect(() =>
      createAsset(db, { project: p.id, name: "Cloud", tags: ["good", "broken?"] }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(listAssets(db, { project: p.id }).items).toEqual([]);
    expect(db.select().from(schema.tags).all()).toEqual([]);
    expect(searchAssets(db, { q: "cloud" }).items).toEqual([]);
  });
});

describe("searchAssets", () => {
  function seed() {
    const sb = createProject(db, { name: "Moonbase" });
    const other = createProject(db, { name: "Another" });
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
      hull: mk(sb.id, "Salvage Tug Hull", {
        tags: ["style/lowpoly", "ship"],
        prompt: "orange spaceship hull, studio light",
      }),
      anchor: mk(sb.id, "Anchor", {
        description: "Heavy anchor made of iron",
        tags: ["style/realistic"],
        prompt: "rusty anchor",
      }),
      cabin: mk(other.id, "Cabin <b>old</b>", {
        tags: ["style"],
        prompt: "cozy cabin, spaceship interior",
      }),
      empty: mk(other.id, "Empty"),
    };
  }

  test("finds words from the prompt, the name, the description and the tags", () => {
    seed();
    expect(names(searchAssets(db, { q: "hull" }))).toEqual(["Salvage Tug Hull"]);
    expect(names(searchAssets(db, { q: "spaceship" }))).toHaveLength(2);
    expect(names(searchAssets(db, { q: "iron" }))).toEqual(["Anchor"]);
    expect(names(searchAssets(db, { q: "lowpoly" }))).toEqual(["Salvage Tug Hull"]);
    expect(names(searchAssets(db, { q: "salvag" }))).toEqual(["Salvage Tug Hull"]);
    expect(names(searchAssets(db, { q: "spaceship cabin" }))).toEqual(["Cabin <b>old</b>"]);
    expect(names(searchAssets(db, { q: "nothinghere" }))).toEqual([]);
    expect(names(searchAssets(db, { q: "!!!" }))).toEqual([]);
    // Quotes and operators are normal words: `OR` acts as the prefix `or*` (→ "orange").
    expect(names(searchAssets(db, { q: 'hull" OR' }))).toEqual(["Salvage Tug Hull"]);
    expect(names(searchAssets(db, { q: "NEAR(spaceship" }))).toEqual([]);
  });

  test("highlights are escaped HTML with <mark>", () => {
    seed();
    const [hit] = searchAssets(db, { q: "cabin" }).items;
    expect(hit?.highlights?.name).toBe("<mark>Cabin</mark> &lt;b&gt;old&lt;/b&gt;");
    const [prompt] = searchAssets(db, { q: "hull" }).items;
    expect(prompt?.highlights?.prompt).toBe("orange spaceship <mark>hull</mark>, studio light");
  });

  test("the tag filter hits sub-tags; filters can be combined", () => {
    seed();
    expect(names(searchAssets(db, { tag: "style", sort: "name" }))).toEqual([
      "Anchor",
      "Cabin <b>old</b>",
      "Salvage Tug Hull",
    ]);
    expect(names(searchAssets(db, { tag: "style/lowpoly" }))).toEqual(["Salvage Tug Hull"]);
    expect(names(searchAssets(db, { tag: "sty" }))).toEqual([]);
    expect(names(searchAssets(db, { q: "spaceship", project: "moonbase" }))).toEqual([
      "Salvage Tug Hull",
    ]);
    expect(
      names(
        searchAssets(db, {
          tag: "style",
          type: "image",
          status: "draft",
          project: "moonbase",
          sort: "name",
        }),
      ),
    ).toEqual(["Anchor", "Salvage Tug Hull"]);
    expect(names(searchAssets(db, { from: new Date(Date.now() + 60_000) }))).toEqual([]);
  });

  test("hits carry the list thumbnail of the current version", () => {
    const p = createProject(db, { name: "P" });
    const a = createAsset(db, { project: p.id, name: "Image" });
    const [main, thumb256, thumb1024] = ["a", "b", "c"].map((c) => c.repeat(64)) as [
      string,
      string,
      string,
    ];
    for (const sha256 of [main, thumb256, thumb1024])
      registerBlob(db, { sha256, size: 1, mime: "x/y" });
    const files = [{ path: "a.png", sha256: main, role: "main" as const }];
    const thumbnailOf = () => searchAssets(db).items[0]?.thumbnailSha256;

    expect(thumbnailOf()).toBeNull(); // no version yet
    createVersion(db, {
      assetId: a.id,
      files,
      renditions: [
        { kind: "thumb-256", sha256: thumb256 },
        { kind: "thumb-1024", sha256: thumb1024 },
      ],
    });
    expect(thumbnailOf()).toBe(thumb256);
    createVersion(db, { assetId: a.id, files }); // version 2 has no thumbnail yet
    expect(thumbnailOf()).toBeNull();
    makeVersionCurrent(db, a.id, 1);
    expect(thumbnailOf()).toBe(thumb256);
  });

  test("the creator filter takes a user ID or handle; an unknown one hits nothing", async () => {
    const user = await createFirstAdmin(db, {
      handle: "alex",
      name: "Alex",
      password: "secret-password",
    });
    const p = createProject(db, { name: "P" });
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
    const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
    const mine = createAsset(db, { project: p.id, name: "Mine" });
    createVersion(db, { assetId: mine.id, files, createdBy: user.id });
    const other = createAsset(db, { project: p.id, name: "By agent" });
    createVersion(db, { assetId: other.id, files });

    expect(names(searchAssets(db, { creator: user.id }))).toEqual(["Mine"]);
    expect(names(searchAssets(db, { creator: "alex" }))).toEqual(["Mine"]);
    expect(names(searchAssets(db, { creator: "Alex" }))).toEqual(["Mine"]);
    expect(names(searchAssets(db, { creator: "nobody" }))).toEqual([]);
  });

  test("the index follows changes: renaming, status, new version", () => {
    const { anchor } = seed();
    updateAsset(db, anchor.id, { name: "Boat Anchor" });
    expect(names(searchAssets(db, { q: "boat" }))).toEqual(["Boat Anchor"]);
    setVersionStatus(db, { userId: null }, anchor.id, 1, { status: "approved" });
    expect(names(searchAssets(db, { status: "approved" }))).toEqual(["Boat Anchor"]);
  });

  test("cursor pagination without duplicates, for relevance and date", () => {
    const p = createProject(db, { name: "P" });
    for (let i = 0; i < 7; i++)
      createAsset(db, {
        project: p.id,
        name: `Rocket ${i}`,
        description: i % 2 ? "rocket rocket" : "",
      });
    for (const sort of ["relevance", "created", "version", "name", "updated"] as const) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = searchAssets(db, { q: "rocket", sort, limit: 3, cursor });
        seen.push(...names(page));
        cursor = page.nextCursor;
      } while (cursor);
      expect(new Set(seen).size, sort).toBe(7);
      expect(seen, sort).toHaveLength(7);
    }
    expect(() => searchAssets(db, { cursor: "broken" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
  });

  test("sorting by `version`: upload time of the current version, for sets of the newest candidate, without one the creation date", () => {
    const p = createProject(db, { name: "P" });
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
    const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
    const raw = db.$client;
    const setAsset = raw.prepare("UPDATE assets SET created_at = ? WHERE id = ?");
    const setVersion = raw.prepare(
      "UPDATE versions SET created_at = ? WHERE asset_id = ? AND number = ?",
    );
    const make = (name: string, created: number, uploads: number[]) => {
      const a = createAsset(db, { project: p.id, name });
      for (const [i, at] of uploads.entries()) {
        createVersion(db, { assetId: a.id, files });
        setVersion.run(at, a.id, i + 1);
      }
      setAsset.run(created, a.id);
      return a;
    };
    make("Old asset, new version", 100, [100, 900]);
    make("New asset", 500, [500]);
    make("Without version", 700, []);
    const back = make("Back to v1", 200, [200, 950]);
    makeVersionCurrent(db, back.id, 1);
    // Three with the same time: the ID decides, also across a page boundary.
    for (const n of [1, 2, 3]) make(`Same ${n}`, 300, [300]);
    const set = createCandidateSet(db, { project: p.id, name: "Run" });
    for (const [i, at] of [400, 800].entries()) {
      addCandidates(db, set.id, [{ files }]);
      setVersion.run(at, set.id, i + 1);
    }
    setAsset.run(400, set.id);

    const all = searchAssets(db, { kind: "any", sort: "version" });
    expect(all.items.map((a) => [a.name, a.currentVersionCreatedAt?.getTime() ?? null])).toEqual([
      ["Old asset, new version", 900],
      ["Run", 800],
      ["Without version", null],
      ["New asset", 500],
      ...["Same 1", "Same 2", "Same 3"]
        .map((name) => all.items.find((a) => a.name === name))
        .sort((a, b) => ((a?.id ?? "") < (b?.id ?? "") ? 1 : -1))
        .map((a) => [a?.name, 300]),
      ["Back to v1", 200],
    ]);

    for (const limit of [1, 2, 3]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = searchAssets(db, { kind: "any", sort: "version", limit, cursor });
        seen.push(...names(page));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen, `limit ${limit}`).toEqual(names(all));
    }
    // The default stays "newest first" by creation.
    expect(names(searchAssets(db, { kind: "any" }))[0]).toBe("Without version");
  });

  test("100,000 versions, 10,000 comments, 50 candidate sets: search and filter under 300 ms", {
    timeout: 120_000,
  }, async () => {
    const raw = db.$client;
    // Creators (F-47): human and agent alternate, so every page looks up both kinds.
    const human = await createFirstAdmin(db, {
      handle: "alex",
      name: "Alex",
      password: "secret-password",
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
    const tagNames = Array.from({ length: 40 }, (_, i) => `style/variant-${i}`);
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
      // 24,500 assets with 4 versions each and 50 sets with 40 candidates each: 100,000 versions in total.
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
          // The current version (4) comes from the agent for even `i`, from the human for odd ones; the earlier ones the other way round.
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
        // Every fifth asset has a thread of comment and reply; every second thread is open.
        if (i % 5 === 0) {
          const body = `please ${words[i % 10]} brighter ${i === 775 ? "compassrose" : ""}`;
          const state = i % 10 === 0 ? "open" : "resolved";
          insComment.run(`${id}c1`, id, `${id}v4`, null, body, state, now - i * 1000);
          insComment.run(`${id}c2`, id, `${id}v4`, `${id}c1`, "done", null, now - i * 1000);
        }
      }
      const insSet = raw.prepare(
        "INSERT INTO assets (id, project_id, slug, name, description, type, type_auto, kind, shared_provenance, created_at, updated_at) VALUES (?, ?, ?, ?, '', 'image', 1, 'candidate_set', '{}', ?, ?)",
      );
      const insCandidate = raw.prepare("INSERT INTO candidates (version_id) VALUES (?)");
      for (let i = 0; i < 50; i++) {
        const id = `s${String(i).padStart(6, "0")}`;
        insSet.run(id, project.id, id, `Run ${i}`, now - i * 1000, now - i * 500);
        for (let n = 1; n <= 40; n++) {
          // Common words as with the assets; "airship" only in one candidate in the middle of the set.
          const prompt = `${words[(i + n) % 10]} ${i === 33 && n === 17 ? "airship" : ""}`;
          const metadata = { auto: { generator: { tool: "comfyui", prompt } } };
          // The first candidate from the agent, the others from the human: the set's creator is the agent.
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
        // Two threads on candidates per set, one open: 10,000 comments in total again.
        for (const n of [5, 25]) {
          const state = n === 5 ? "open" : "resolved";
          insComment.run(`${id}c${n}`, id, `${id}v${n}`, null, "seed fits", state, now - i * 1000);
          insComment.run(`${id}r${n}`, id, `${id}v${n}`, `${id}c${n}`, "ok", null, now - i * 1000);
        }
      }
    })();
    rebuildSearchIndex(db);
    expect(raw.prepare("SELECT count(*) AS n FROM versions").get()).toEqual({ n: 100_000 });
    expect(raw.prepare("SELECT count(*) AS n FROM comments").get()).toEqual({ n: 10_000 });

    const timed = (filter: Parameters<typeof searchAssets>[1]) => {
      searchAssets(db, filter); // warm-up (statements, page cache)
      const start = performance.now();
      const result = searchAssets(db, filter);
      return { ms: performance.now() - start, result };
    };
    // Search by need (F-46): OR with many hits, "Approved first" including a second page, assets and sets.
    const demand = { q: "spaceship rusty dragon", match: "any", sort: "approved" } as const;
    const demandPage1 = timed(demand);
    // The library's lists: assets and sets by time, including a later page.
    const versionPage1 = timed({ kind: "any", sort: "version" });
    const cases = {
      rareWord: timed({ q: "zeppelin" }),
      commonWord: timed({ q: "spaceship" }),
      twoWords: timed({ q: "rusty dragon", type: "image" }),
      tagFilter: timed({ tag: "style/variant-7", status: "approved" }),
      tagHierarchy: timed({ tag: "style", sort: "name" }),
      noSearch: timed({ type: "model", sort: "updated" }),
      newest: timed({ kind: "any", sort: "created" }),
      newestVersion: versionPage1,
      newestVersionPage2: timed({
        kind: "any",
        sort: "version",
        cursor: versionPage1.result.nextCursor,
      }),
      commentWord: timed({ q: "compassrose" }),
      openComments: timed({ openComments: true, sort: "updated" }),
      openCommentsWithSearch: timed({ q: "spaceship", openComments: true }),
      setPromptWord: timed({ kind: "candidate_set", q: "airship" }),
      setsCommonWord: timed({ kind: "candidate_set", q: "spaceship" }),
      setsNoSearch: timed({ kind: "candidate_set", sort: "updated" }),
      orThreeWords: timed({ q: "spaceship rusty dragon", match: "any" }),
      orEightWords: timed({
        q: "spaceship rusty dragon hull castle forest robot cabin",
        match: "any",
      }),
      approvedFirst: demandPage1,
      approvedFirstPage2: timed({ ...demand, cursor: demandPage1.result.nextCursor }),
      approvedFirstWithFilter: timed({ ...demand, type: "image", tag: "style" }),
      approvedNoSearch: timed({ sort: "approved" }),
      setsAndAssets: timed({ kind: "any", q: "spaceship", match: "any", sort: "updated" }),
      setsAndAssetsApprovedFirst: timed({ kind: "any", q: "spaceship", sort: "approved" }),
    };
    expect(names(cases.rareWord.result)).toEqual(["Asset 4242"]);
    expect(cases.commonWord.result.items).toHaveLength(50);
    expect(cases.commonWord.result.items.every((a) => a.kind === "asset")).toBe(true);
    expect(names(cases.setPromptWord.result)).toEqual(["Run 33"]);
    expect(searchAssets(db, { q: "airship" }).items).toEqual([]);
    expect(cases.setsCommonWord.result.items).toHaveLength(50);
    expect(cases.setsNoSearch.result.items).toHaveLength(50);
    expect(cases.setsNoSearch.result.items.every((a) => a.kind === "candidate_set")).toBe(true);
    expect(names(cases.commentWord.result)).toEqual(["Asset 775"]);
    expect(cases.openComments.result.items).toHaveLength(50);
    expect(cases.openComments.result.items.every((a) => a.openComments === 1)).toBe(true);
    expect(cases.openComments.result.items.every((a) => a.kind === "asset")).toBe(true);
    expect(cases.orThreeWords.result.items).toHaveLength(50);
    expect(cases.orEightWords.result.items).toHaveLength(50);
    expect(cases.approvedFirst.result.items.every((a) => a.status === "approved")).toBe(true);
    expect(cases.approvedFirstPage2.result.items).toHaveLength(50);
    expect(cases.approvedFirstWithFilter.result.items).toHaveLength(50);
    expect(names(cases.approvedNoSearch.result).slice(0, 3)).toEqual([
      "Asset 0",
      "Asset 5",
      "Asset 10",
    ]);
    const kinds = (r: typeof cases.setsAndAssets.result) => new Set(r.items.map((a) => a.kind));
    expect(kinds(cases.setsAndAssets.result)).toEqual(new Set(["asset", "candidate_set"]));
    // Sets rank like drafts: the first page still has approved ones.
    expect(kinds(cases.setsAndAssetsApprovedFirst.result)).toEqual(new Set(["asset"]));
    // Creator and counters (F-47) belong to every response, so to the measurements too: for assets the creator of the
    // current version without counters, for sets that of the first candidate with the counters of all 40.
    const assetCreator = (a: { name: string }) =>
      Number(a.name.slice("Asset ".length)) % 2 === 0 ? "comfy-bot" : "alex";
    expect(
      cases.commonWord.result.items.every(
        (a) => a.creator?.handle === assetCreator(a) && a.counts === null,
      ),
    ).toBe(true);
    expect(
      cases.setsNoSearch.result.items.every(
        (s) => s.creator?.handle === "comfy-bot" && s.counts?.total === 40 && s.counts.kept === 0,
      ),
    ).toBe(true);
    expect(
      cases.setsAndAssets.result.items.every((h) =>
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

describe("Search by need (F-46)", () => {
  const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
  beforeEach(() => {
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  });

  /** Asset with one version in the wanted status (`userId: null`: a human who may also approve). */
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

  /** All pages one after another; `limit` small, so the cursor is needed several times. */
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

  const need = "soundtrack calm space";
  /** Three descriptions with all, two and one word of the need; the fillers give `bm25` words to weigh. */
  function seedNeed() {
    const p = createProject(db, { name: "Music" });
    const all = mk(p.id, "Expanse", {
      description: "Calm soundtrack for the space level",
    });
    const two = mk(p.id, "Nebula", { description: "Calm and wide, like in space" });
    const one = mk(p.id, "Tavern", { description: "Soundtrack for the tavern" });
    for (let i = 0; i < 12; i++) {
      mk(p.id, `Filler ${i}`, { description: "Explosion, sword and bridge" });
    }
    return { p, all, two, one };
  }

  describe("match", () => {
    test("`all` is the default and requires all words, `any` needs one", () => {
      seedNeed();
      expect(names(searchAssets(db, { q: need }))).toEqual(["Expanse"]);
      expect(names(searchAssets(db, { q: need, match: "all" }))).toEqual(["Expanse"]);
      expect(names(searchAssets(db, { q: need, match: "any" })).sort()).toEqual([
        "Expanse",
        "Nebula",
        "Tavern",
      ]);
      expect(names(searchAssets(db, { q: "nothinghere", match: "any" }))).toEqual([]);
      expect(names(searchAssets(db, { q: "!!!", match: "any" }))).toEqual([]);
    });

    test("more matched words rank higher: all three before two before one", () => {
      seedNeed();
      expect(names(searchAssets(db, { q: need, match: "any" }))).toEqual([
        "Expanse",
        "Nebula",
        "Tavern",
      ]);
      // The order of the words in the query does not change the ranking.
      expect(names(searchAssets(db, { q: "space calm soundtrack", match: "any" }))).toEqual([
        "Expanse",
        "Nebula",
        "Tavern",
      ]);
    });

    test("more matched words rank higher, also against shorter texts and hits in the name", () => {
      // `bm25` alone put the short asset with hits in the name (weight 10) before the long text with all words.
      const p = createProject(db, { name: "Music" });
      mk(p.id, "Space calm");
      mk(p.id, "Track 7", {
        description:
          "A long description of many things to do with game, music and level: a calmly played soundtrack for space",
      });
      for (let i = 0; i < 12; i++) mk(p.id, `Filler ${i}`, { description: "Explosion, sword" });
      expect(names(searchAssets(db, { q: need, match: "any" }))).toEqual(["Track 7", "Space calm"]);
    });

    test("a repeated word does not count several times", () => {
      const p = createProject(db, { name: "Music" });
      mk(p.id, "One", { description: "Calm" });
      mk(p.id, "Two", { description: "Space soundtrack" });
      for (let i = 0; i < 12; i++) mk(p.id, `Filler ${i}`, { description: "Explosion, sword" });
      expect(
        names(searchAssets(db, { q: "calm CALM calm space soundtrack", match: "any" })),
      ).toEqual(["Two", "One"]);
    });

    test("every word also counts as a word start", () => {
      seedNeed();
      expect(names(searchAssets(db, { q: "soundt cal spa", match: "any" }))).toEqual([
        "Expanse",
        "Nebula",
        "Tavern",
      ]);
    });

    test("a single word searches the same with `any` as with `all`", () => {
      seedNeed();
      for (const q of ["space", "cal"]) {
        expect(searchAssets(db, { q, match: "any" })).toEqual(searchAssets(db, { q }));
      }
    });

    test("operators and quotes stay normal words", () => {
      seedNeed();
      // `NOT` and `NEAR` would mean something in FTS5; here they are words like "space".
      expect(names(searchAssets(db, { q: "space NOT tavern", match: "any" })).sort()).toEqual([
        "Expanse",
        "Nebula",
        "Tavern",
      ]);
      expect(names(searchAssets(db, { q: 'NEAR(space" OR', match: "any" })).sort()).toEqual([
        "Expanse",
        "Nebula",
      ]);
    });

    test("highlights mark every matched word", () => {
      seedNeed();
      const [all, two] = searchAssets(db, { q: need, match: "any" }).items;
      expect(all?.highlights?.description).toBe(
        "<mark>Calm</mark> <mark>soundtrack</mark> for the <mark>space</mark> level",
      );
      expect(two?.highlights?.description).toBe(
        "<mark>Calm</mark> and wide, like in <mark>space</mark>",
      );
    });

    test("filters, sorting and cursor work as with `all`", () => {
      const { p } = seedNeed();
      const hit = mk(p.id, "Forest", {
        description: "Calm forest",
        tags: ["nature"],
        status: "approved",
      });
      const filter = { q: need, match: "any" } as const;
      expect(names(searchAssets(db, { ...filter, status: "approved" }))).toEqual(["Forest"]);
      expect(names(searchAssets(db, { ...filter, tag: "nature" }))).toEqual(["Forest"]);
      expect(names(searchAssets(db, { ...filter, sort: "name" }))).toEqual([
        "Expanse",
        "Forest",
        "Nebula",
        "Tavern",
      ]);
      for (const sort of ["relevance", "created", "updated", "name"] as const) {
        const all = names(searchAssets(db, { ...filter, sort }));
        expect(pages({ ...filter, sort }, 1), sort).toEqual(all);
        expect(pages({ ...filter, sort }, 3), sort).toEqual(all);
      }
      expect(hit.name).toBe("Forest");
    });
  });

  describe("matchedTerms", () => {
    test("name per field the search words that matched there, in the order of the query", () => {
      const p = createProject(db, { name: "Music" });
      mk(p.id, "Space", { description: "Calm music", tags: ["calm", "nature"] });
      for (let i = 0; i < 6; i++) mk(p.id, `Filler ${i}`, { description: "Explosion" });
      const [hit] = searchAssets(db, { q: "Calm space music", match: "any" }).items;
      expect(hit?.matchedTerms).toEqual({
        name: ["space"],
        description: ["Calm", "music"],
        tags: ["Calm"],
      });
    });

    test("also with `all`; each word appears only once, even if the query repeats it", () => {
      const { all } = seedNeed();
      const [hit] = searchAssets(db, { q: "space Space calm" }).items;
      expect(hit?.id).toBe(all.id);
      expect(hit?.matchedTerms).toEqual({ description: ["space", "calm"] });
    });

    test("also from the prompt of the current version and from comments", () => {
      const p = createProject(db, { name: "P" });
      const asset = createAsset(db, { project: p.id, name: "Tug" });
      const version = createVersion(db, { assetId: asset.id, files });
      setAutoMetadata(db, version.id, {
        generator: { tool: "comfyui", prompt: "orange spaceship hull, studio light" },
      });
      createComment(
        db,
        { userId: null, mayModerate: true },
        { assetId: asset.id, body: "Brighter lamps at the hull" },
      );
      for (let i = 0; i < 6; i++) mk(p.id, `Filler ${i}`, { description: "Explosion" });
      const [hit] = searchAssets(db, { q: "hull studio lamp orange", match: "any" }).items;
      expect(hit?.matchedTerms).toEqual({
        prompt: ["hull", "studio", "orange"],
        comments: ["hull", "lamp"],
      });
    });

    test("at most the first 32 distinct words are checked; the search itself also finds the 33rd", () => {
      seedNeed();
      const hits = (unknown: number) =>
        searchAssets(db, {
          q: `${Array.from({ length: unknown }, (_, i) => `unknown${i}`).join(" ")} space`,
          match: "any",
        }).items;
      expect(hits(31).map((h) => h.matchedTerms)).toEqual([
        { description: ["space"] },
        { description: ["space"] },
      ]);
      expect(hits(32).map((h) => h.matchedTerms)).toEqual([{}, {}]);
    });

    test("without a search word there are none", () => {
      seedNeed();
      for (const hit of searchAssets(db).items) expect(hit.matchedTerms).toBeUndefined();
    });
  });

  describe('sort=approved ("Approved first")', () => {
    /** Per status hits with high (name), medium (tag) and low (description) relevance for "anchor". */
    function seedStatuses() {
      const p = createProject(db, { name: "P" });
      mk(p.id, "Anchor rejected", { status: "rejected" });
      mk(p.id, "Anchor draft", { status: "draft" });
      mk(p.id, "Part tag", { tags: ["anchor"], status: "draft" });
      mk(p.id, "Anchor review", { status: "review" });
      mk(p.id, "Part text", { description: "an anchor made of iron", status: "approved" });
      mk(p.id, "Anchor approved", { status: "approved" });
      for (let i = 0; i < 8; i++) mk(p.id, `Filler ${i}`, { description: "Sword and bridge" });
      return p;
    }

    test("approved before all others, then by relevance; rejected ones come last but stay visible", () => {
      seedStatuses();
      expect(names(searchAssets(db, { q: "anchor", sort: "approved" }))).toEqual([
        "Anchor approved",
        "Part text",
        "Anchor review",
        "Anchor draft",
        "Part tag",
        "Anchor rejected",
      ]);
      // By relevance alone the weaker approved one would come after the name hits.
      const byRelevance = names(searchAssets(db, { q: "anchor" }));
      expect(byRelevance.indexOf("Part text")).toBeGreaterThan(
        byRelevance.indexOf("Anchor rejected"),
      );
    });

    test("with `any` the rank counts first, then the number of matched words", () => {
      const p = createProject(db, { name: "P" });
      mk(p.id, "One approved", { description: "Soundtrack", status: "approved" });
      mk(p.id, "All review", {
        description: "Calm soundtrack for the space level",
        status: "review",
      });
      mk(p.id, "Two approved", { description: "Calm, like in space", status: "approved" });
      mk(p.id, "All approved", {
        description: "Calm soundtrack for the space level",
        status: "approved",
      });
      for (let i = 0; i < 10; i++) mk(p.id, `Filler ${i}`, { description: "Explosion, sword" });
      expect(names(searchAssets(db, { q: need, match: "any", sort: "approved" }))).toEqual([
        "All approved",
        "Two approved",
        "One approved",
        "All review",
      ]);
    });

    test("without a search word: rank of the status, newest first within the group", () => {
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

    test("paging by cursor over several pages loses and duplicates nothing", () => {
      const p = createProject(db, { name: "P" });
      const order: VersionStatus[] = ["rejected", "draft", "approved", "review"];
      const rank = new Map<string, number>();
      for (let i = 0; i < 16; i++) {
        const status = order[i % 4] ?? "draft";
        const asset = mk(p.id, `Anchor ${i}`, {
          description: i % 3 === 0 ? "anchor anchor" : i % 3 === 1 ? "an anchor" : "",
          tags: i % 2 ? ["anchor"] : [],
          status,
        });
        setCreatedAt(asset.id, 1_700_000_000_000 + i * 1000);
        rank.set(asset.name, ["approved", "review", "draft", "rejected"].indexOf(status));
      }
      for (let i = 0; i < 8; i++) {
        rank.set(mk(p.id, `Filler ${i}`, { description: "Sword and bridge" }).name, 2);
      }

      for (const filter of [
        { q: "anchor" },
        { q: "anchor", match: "any" as const },
        { q: "an anchor made of iron", match: "any" as const },
        {},
      ]) {
        const label = JSON.stringify(filter);
        const all = names(searchAssets(db, { ...filter, sort: "approved", limit: 100 }));
        expect(new Set(all).size, label).toBe(all.length);
        // The rank of the status grows over the whole list, also across page boundaries.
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
      const approved = mk(p.id, "Anchor approved", { status: "approved" });
      const draft = mk(p.id, "Anchor draft");
      const rejected = mk(p.id, "Anchor rejected", { status: "rejected" });
      const set = createCandidateSet(db, { project: p.id, name: "Anchor-Run" });
      registerBlob(db, { sha256: "b".repeat(64), size: 1, mime: "image/png" });
      addCandidates(db, set.id, [
        {
          files: [{ path: "b.png", sha256: "b".repeat(64), role: "main" }],
          provenance: { prompt: "rusty anchor" },
        },
      ]);
      for (let i = 0; i < 6; i++) mk(p.id, `Filler ${i}`, { description: "Sword and bridge" });
      return { p, approved, draft, rejected, set };
    }

    test("assets and sets are in one list; without `kind` it stays with assets", () => {
      const { set } = seedKinds();
      expect(names(searchAssets(db, { q: "anchor", sort: "name" }))).toEqual([
        "Anchor approved",
        "Anchor draft",
        "Anchor rejected",
      ]);
      const both = searchAssets(db, { q: "anchor", kind: "any", sort: "name" });
      expect(names(both)).toEqual([
        "Anchor approved",
        "Anchor draft",
        "Anchor rejected",
        "Anchor-Run",
      ]);
      expect(both.items.map((a) => a.kind)).toEqual(["asset", "asset", "asset", "candidate_set"]);
      expect(names(searchAssets(db, { q: "anchor", kind: "candidate_set" }))).toEqual([
        "Anchor-Run",
      ]);
      // The candidates' prompt belongs to the set.
      expect(names(searchAssets(db, { q: "rusty", kind: "any" }))).toEqual(["Anchor-Run"]);
      expect(searchAssets(db, { q: "rusty", kind: "any" }).items[0]?.id).toBe(set.id);
    });

    test("without a search word `any` lists all, filters and cursor work on both kinds", () => {
      seedKinds();
      expect(searchAssets(db, { kind: "any", limit: 100 }).items).toHaveLength(10);
      expect(names(searchAssets(db, { kind: "any", type: "other", q: "run" }))).toEqual([]);
      for (const sort of ["created", "updated", "name", "approved"] as const) {
        const all = names(searchAssets(db, { kind: "any", sort, limit: 100 }));
        expect(all, sort).toHaveLength(10);
        expect(pages({ kind: "any", sort }, 3), sort).toEqual(all);
      }
    });

    test("a status filter excludes sets; with `kind=candidate_set` it has no effect", () => {
      seedKinds();
      expect(names(searchAssets(db, { q: "anchor", kind: "any", status: "draft" }))).toEqual([
        "Anchor draft",
      ]);
      expect(names(searchAssets(db, { q: "anchor", kind: "any", status: "approved" }))).toEqual([
        "Anchor approved",
      ]);
      expect(
        names(searchAssets(db, { q: "anchor", kind: "candidate_set", status: "approved" })),
      ).toEqual(["Anchor-Run"]);
    });

    test("a set ranks like a draft", () => {
      seedKinds();
      const order = names(searchAssets(db, { q: "anchor", kind: "any", sort: "approved" }));
      expect(order[0]).toBe("Anchor approved");
      expect(order.at(-1)).toBe("Anchor rejected");
      expect(order.slice(1, 3).sort()).toEqual(["Anchor draft", "Anchor-Run"]);
    });

    test("creator: for assets that of the current version, for sets that of the first candidate", async () => {
      const user = await createFirstAdmin(db, {
        handle: "alex",
        name: "Alex",
        password: "secret-password",
      });
      const p = createProject(db, { name: "P" });
      const mine = createAsset(db, { project: p.id, name: "My asset" });
      createVersion(db, { assetId: mine.id, files, createdBy: user.id });
      mk(p.id, "Other asset");
      const set = createCandidateSet(db, { project: p.id, name: "My set" });
      addCandidates(db, set.id, [{ files }], user.id);
      createCandidateSet(db, { project: p.id, name: "Other set" });

      expect(names(searchAssets(db, { kind: "any", creator: "alex", sort: "name" }))).toEqual([
        "My asset",
        "My set",
      ]);
      expect(names(searchAssets(db, { kind: "any", creator: "nobody" }))).toEqual([]);
    });
  });
});

describe("Creator and counters on the hit (F-47)", () => {
  const files = [{ path: "a.png", sha256: "a".repeat(64), role: "main" as const }];
  beforeEach(() => {
    registerBlob(db, { sha256: "a".repeat(64), size: 1, mime: "image/png" });
  });

  /** A human, an agent and a project. */
  async function people() {
    const alex = await createFirstAdmin(db, {
      handle: "alex",
      name: "Alex",
      password: "secret-password",
    });
    const bot = createAgent(db, { handle: "comfy-bot", name: "ComfyUI Bot" });
    return { alex, bot, p: createProject(db, { name: "P" }) };
  }
  const refOf = (u: { id: string; handle: string; name: string }, kind: "human" | "agent") => ({
    id: u.id,
    handle: u.handle,
    name: u.name,
    kind,
  });
  /** The hits of a page by name. */
  const byName = (filter: Parameters<typeof searchAssets>[1]) =>
    Object.fromEntries(searchAssets(db, { limit: 100, ...filter }).items.map((h) => [h.name, h]));

  test("asset: creator of the current version, `null` without a version or without a user; only sets have counters", async () => {
    const { alex, bot, p } = await people();
    const switched = createAsset(db, { project: p.id, name: "Switched" });
    createVersion(db, { assetId: switched.id, files, createdBy: alex.id });
    createVersion(db, { assetId: switched.id, files, createdBy: bot.id });
    createAsset(db, { project: p.id, name: "Without version" });
    // The admin token acts without a user.
    createVersion(db, { assetId: createAsset(db, { project: p.id, name: "By token" }).id, files });
    createCandidateSet(db, { project: p.id, name: "A set" }); // a mixed page

    // With `kind: any` and without a search word, asset and set are on one page.
    let hits = byName({ kind: "any" });
    expect(hits.Switched?.creator).toEqual(refOf(bot, "agent")); // the current version, not the first
    expect(hits["Without version"]?.creator).toBeNull();
    expect(hits["By token"]?.creator).toBeNull();
    for (const name of ["Switched", "Without version", "By token"]) {
      expect(hits[name]?.counts, name).toBeNull();
    }
    expect(hits["A set"]?.counts).not.toBeNull();

    // Whichever is the current version decides.
    makeVersionCurrent(db, switched.id, 1);
    hits = byName({ kind: "any" });
    expect(hits.Switched?.creator).toEqual(refOf(alex, "human"));
  });

  test("set: creator of the first candidate and the counters as `getCandidateSet` names them", async () => {
    const { alex, bot, p } = await people();
    const run = createCandidateSet(db, { project: p.id, name: "Run" });
    // The first candidate comes from the agent, the later ones from Alex: the set's creator is the first.
    addCandidates(db, run.id, [{ files }, { files }], bot.id);
    const later = addCandidates(db, run.id, [{ files }, { files }], alex.id);
    // Alex keeps a candidate as an asset of its own: `kept` counts it.
    promoteCandidates(db, { userId: alex.id }, run.id, {
      ids: [later[0]?.id ?? ""],
      target: { kind: "new-asset", name: "Kept" },
    });
    createCandidateSet(db, { project: p.id, name: "Empty" });
    // The first candidate without a user (admin token), later ones with: the set has no creator.
    const byToken = createCandidateSet(db, { project: p.id, name: "By token" });
    addCandidates(db, byToken.id, [{ files }]);
    addCandidates(db, byToken.id, [{ files }], alex.id);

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
    expect(sets.Run).toMatchObject({
      creator: refOf(bot, "agent"),
      counts: { total: 4, kept: 1 },
    });
    // A set without candidates has counters (both zero), but no creator.
    expect(sets.Empty).toMatchObject({
      creator: null,
      counts: { total: 0, kept: 0 },
    });
    expect(sets["By token"]).toMatchObject({ creator: null, counts: { total: 2, kept: 0 } });
  });

  test("with creator and counters a page costs the same number of queries, whether four or thirty hits", async () => {
    const { alex, bot, p } = await people();
    for (let i = 0; i < 15; i++) {
      const n = String(i).padStart(2, "0");
      createVersion(db, {
        assetId: createAsset(db, { project: p.id, name: `Anchor ${n} Asset` }).id,
        files,
        createdBy: i % 2 ? alex.id : bot.id,
      });
      const set = createCandidateSet(db, { project: p.id, name: `Anchor ${n} Set` });
      addCandidates(db, set.id, [{ files }, { files }], i % 2 ? bot.id : alex.id);
    }
    // By name, asset and set alternate: both pages contain both kinds.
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
