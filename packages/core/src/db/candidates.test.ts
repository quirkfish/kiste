import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import { CANDIDATES_PER_REQUEST, SET_PREVIEW_SIZE } from "../index.ts";
import {
  addCandidates,
  addGeneratedRendition,
  type Candidate,
  createAgent,
  createAsset,
  createCandidateSet,
  createComment,
  createProject,
  createVersion,
  type Db,
  decideSet,
  enqueueJob,
  finishJob,
  getAsset,
  getAssetByRef,
  getCandidateSet,
  getVersion,
  JOB_TYPES,
  listAssetRuns,
  listAssets,
  listCandidateSets,
  listCandidates,
  listRenditions,
  makeVersionCurrent,
  moveAsset,
  openDb,
  openRejections,
  promoteCandidates,
  rebuildSearchIndex,
  registerBlob,
  schema,
  searchAssets,
  setAssetArchived,
  setAssetTags,
  setAutoMetadata,
  setFavorite,
  setVersionStatus,
  suggestTags,
  updateVersion,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-candidates-")), "data"));
});

/** SHA-256 of a made-up PNG number `i` (the blob record is enough, the content is not read). */
const sha = (i: number) => i.toString(16).padStart(64, "0");
const blobCount = () => db.$client.prepare("SELECT count(*) AS n FROM blobs").get();

/** `n` candidate inputs with seed and prompt; candidate i has the image `sha(i)`. */
function inputs(n: number, from = 1) {
  return Array.from({ length: n }, (_, k) => {
    const i = from + k;
    registerBlob(db, { sha256: sha(i), size: 100 + i, mime: "image/png" });
    return {
      files: [{ path: `anker_${i}.png`, sha256: sha(i), role: "main" as const }],
      provenance: { seed: 1000 + i, prompt: "rusty anchor, lowpoly" },
    };
  });
}

/** Project Moonbase, an agent, a set "Anchor-Run" with `n` candidates (ComfyUI workflow as shared provenance). */
function seed(n = 41) {
  const project = createProject(db, { name: "Moonbase" });
  const bot = addHuman(db, "comfy-bot").id;
  const set = createCandidateSet(db, {
    project: project.id,
    name: "Anchor-Run",
    description: "Seeds 1001–1041",
    provenance: { tool: "comfyui", workflow: "anchor.json", seed: 0 },
  });
  const created = n > 0 ? addCandidates(db, set.id, inputs(n), bot) : [];
  return { project, bot, set, candidates: created };
}

/** Element `i` of a list that must exist. */
function at<T>(list: T[], i: number): T {
  const item = list[i];
  if (item === undefined) throw new Error(`Element ${i} is missing`);
  return item;
}

const byNumber = (list: Candidate[], n: number) => {
  const found = list.find((c) => c.number === n);
  if (!found) throw new Error(`Candidate ${n} is missing`);
  return found;
};

describe("Creating a candidate set", () => {
  test("is an asset of kind candidate_set with shared provenance and empty counters", () => {
    const { project, set } = seed(0);
    expect(set).toMatchObject({
      kind: "candidate_set",
      projectId: project.id,
      projectSlug: "moonbase",
      slug: "anchor-run",
      name: "Anchor-Run",
      description: "Seeds 1001–1041",
      sharedProvenance: { tool: "comfyui", workflow: "anchor.json", seed: 0 },
      currentVersion: null,
      counts: { total: 0, kept: 0 },
    });
    // Detail and reference work for both kinds.
    expect(getAsset(db, set.id).kind).toBe("candidate_set");
    expect(getAssetByRef(db, "moonbase/anchor-run").id).toBe(set.id);
  });

  test("a normal asset is not a set", () => {
    const { project } = seed(0);
    const asset = createAsset(db, { project: project.id, name: "Anchor" });
    expect(asset.kind).toBe("asset");
    expect(() => getCandidateSet(db, asset.id)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => listCandidates(db, "does-not-exist")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("list per project with counters, newest first; normal assets are missing", () => {
    const { project, set, candidates } = seed(3);
    const other = createCandidateSet(db, { project: project.id, name: "Cabins-Run" });
    createAsset(db, { project: project.id, name: "Anchor" });
    // Keeping counts `kept`; the favorite (ADR 0020) does not count there, it lies in the target.
    promoteCandidates(db, { userId: null }, set.id, {
      ids: [at(candidates, 1).id],
      target: { kind: "new-asset", name: "Anchor 2" },
    });

    const { items } = listCandidateSets(db, { project: "moonbase" });
    expect(items.map((s) => s.name)).toEqual(["Cabins-Run", "Anchor-Run"]);
    expect(items[1]?.counts).toEqual({ total: 3, kept: 1 });
    expect(items[0]?.counts).toEqual({ total: 0, kept: 0 });

    const first = listCandidateSets(db, { project: "moonbase", limit: 1 });
    expect(first.items.map((s) => s.id)).toEqual([other.id]);
    expect(
      listCandidateSets(db, { project: "moonbase", cursor: first.nextCursor }).items.map(
        (s) => s.id,
      ),
    ).toEqual([set.id]);
  });
});

describe("Creating candidates", () => {
  test("in batches: numbers 1…n, shared provenance in every candidate, own values win", () => {
    const { set, bot, candidates } = seed(41);
    expect(candidates.map((c) => c.number)).toEqual(Array.from({ length: 41 }, (_, i) => i + 1));
    const c7 = byNumber(candidates, 7);
    expect(c7).not.toHaveProperty("mark");
    expect(c7).toMatchObject({
      assetId: set.id,
      promoted: null,
      targetVersion: null,
      createdBy: bot,
      provenance: {
        tool: "comfyui",
        workflow: "anchor.json",
        seed: 1007, // overrides the set's `seed: 0`
        prompt: "rusty anchor, lowpoly",
      },
      thumbnailSha256: null,
    });
    expect(c7.files).toEqual([
      { path: "anker_7.png", sha256: sha(7), role: "main", size: 107, mime: "image/png" },
    ]);
    expect(getCandidateSet(db, set.id)).toMatchObject({
      type: "image",
      currentVersion: 41,
      counts: { total: 41, kept: 0 },
    });
  });

  test(`at most ${CANDIDATES_PER_REQUEST} per request, at least one`, () => {
    const { set } = seed(0);
    expect(() => addCandidates(db, set.id, inputs(CANDIDATES_PER_REQUEST + 1))).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(() => addCandidates(db, set.id, [])).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(addCandidates(db, set.id, inputs(CANDIDATES_PER_REQUEST))).toHaveLength(100);
    expect(addCandidates(db, set.id, inputs(1, 101))[0]?.number).toBe(101);
  });

  test("missing blobs: the error names all, no candidate is created", () => {
    const { set } = seed(0);
    const batch = inputs(5);
    batch[2] = { ...at(batch, 2), files: [{ path: "x.png", sha256: sha(900), role: "main" }] };
    batch[4] = { ...at(batch, 4), files: [{ path: "y.png", sha256: sha(901), role: "main" }] };
    expect(() => addCandidates(db, set.id, batch)).toThrow(
      expect.objectContaining({
        code: "invalid",
        message: expect.stringMatching(new RegExp(`${sha(900)}.*${sha(901)}`)),
      }),
    );
    expect(getCandidateSet(db, set.id).counts.total).toBe(0);
    expect(listCandidates(db, set.id).items).toEqual([]);
  });

  test("an invalid candidate in the batch discards the whole batch", () => {
    const { set } = seed(0);
    const batch = inputs(3);
    batch[1] = { ...at(batch, 1), files: [{ path: "../x.png", sha256: sha(2), role: "main" }] };
    expect(() => addCandidates(db, set.id, batch)).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(getCandidateSet(db, set.id).counts.total).toBe(0);
  });

  test("no candidates can be attached to a normal asset", () => {
    const { project } = seed(0);
    const asset = createAsset(db, { project: project.id, name: "Anchor" });
    expect(() => addCandidates(db, asset.id, inputs(1))).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("a version via the general path (createVersion) becomes a candidate too", () => {
    const { set } = seed(2);
    const version = createVersion(db, { ...at(inputs(1, 3), 0), assetId: set.id });
    expect(version.provenance).toMatchObject({ workflow: "anchor.json", seed: 1003 });
    expect(listCandidates(db, set.id).items.map((c) => c.number)).toEqual([1, 2, 3]);
  });

  test('"make current" is invalid for sets', () => {
    const { set } = seed(2);
    expect(() => makeVersionCurrent(db, set.id, 1)).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(getAsset(db, set.id).currentVersion).toBe(2);
  });
});

describe("Reading", () => {
  test("cursor pages by number", () => {
    const { set } = seed(41);
    const seen: number[] = [];
    let cursor: string | undefined;
    do {
      const page = listCandidates(db, set.id, { cursor, limit: 10 });
      seen.push(...page.items.map((c) => c.number));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 41 }, (_, i) => i + 1));

    const page = listCandidates(db, set.id, { cursor: "30", limit: 15 });
    expect(page.items.map((c) => c.number)).toEqual([31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41]);
    expect(page.nextCursor).toBeUndefined();

    expect(() => listCandidates(db, set.id, { cursor: "abc" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
  });

  test("the candidate's thumbnail in the list", () => {
    const { set, candidates } = seed(2);
    registerBlob(db, { sha256: sha(500), size: 10, mime: "image/webp" });
    addGeneratedRendition(db, byNumber(candidates, 2).id, "thumb-256", sha(500));
    expect(listCandidates(db, set.id).items.map((c) => c.thumbnailSha256)).toEqual([
      null,
      sha(500),
    ]);
  });
});

describe("Creator and preview of a set", () => {
  /** Thumbnail `sha(1000 + n)` for candidate `n` of a set. */
  const thumb = (candidate: Candidate, n: number) => {
    registerBlob(db, { sha256: sha(1000 + n), size: 10, mime: "image/webp" });
    addGeneratedRendition(db, candidate.id, "thumb-256", sha(1000 + n));
  };

  test("the creator is that of the first candidate, null without candidates or without a user", () => {
    const { project, bot, set } = seed(3);
    const anna = addHuman(db, "anna").id;
    addCandidates(db, set.id, inputs(1, 10), anna);
    const empty = createCandidateSet(db, { project: project.id, name: "Empty" });
    const admin = createCandidateSet(db, { project: project.id, name: "Per Token" });
    addCandidates(db, admin.id, inputs(1, 20));

    const byName = Object.fromEntries(
      listCandidateSets(db, { project: "moonbase" }).items.map((s) => [s.name, s]),
    );
    expect(byName["Anchor-Run"]?.creator).toEqual({
      id: bot,
      handle: "comfy-bot",
      name: "comfy-bot",
      kind: "human",
    });
    expect(byName.Empty?.creator).toBeNull();
    expect(empty.creator).toBeNull();
    expect(byName["Per Token"]?.creator).toBeNull();
    expect(getCandidateSet(db, set.id).creator?.handle).toBe("comfy-bot");
  });

  test(`preview: the first ${SET_PREVIEW_SIZE} thumbnails by number, candidates without a thumbnail do not count`, () => {
    const { project, set, candidates } = seed(8);
    const other = createCandidateSet(db, { project: project.id, name: "Cabins-Run" });
    const [x] = addCandidates(db, other.id, inputs(1, 50));
    thumb(x as Candidate, 50);
    // Candidates 2, 3, 5, 6, 7, 8 have a thumbnail (1 and 4 not yet).
    for (const n of [8, 2, 6, 3, 5, 7]) thumb(byNumber(candidates, n), n);

    const sets = listCandidateSets(db, { project: "moonbase" }).items;
    const preview = (name: string) => sets.find((s) => s.name === name)?.previewSha256s;
    expect(preview("Anchor-Run")).toEqual([2, 3, 5, 6, 7, 8].map((n) => sha(1000 + n)));
    expect(preview("Cabins-Run")).toEqual([sha(1050)]);
    expect(getCandidateSet(db, set.id).previewSha256s).toEqual(preview("Anchor-Run"));
    // A candidate that gets its thumbnail later moves into its place.
    thumb(byNumber(candidates, 1), 1);
    expect(getCandidateSet(db, set.id).previewSha256s).toEqual(
      [1, 2, 3, 5, 6, 7].map((n) => sha(1000 + n)),
    );
    // Without thumbnails: empty.
    expect(
      getCandidateSet(db, createCandidateSet(db, { project: project.id, name: "N" }).id),
    ).toMatchObject({ previewSha256s: [] });
  });

  test("the search filter `creator` means the same creator as the card: that of the first candidate", () => {
    const { project, set } = seed(2);
    const anna = addHuman(db, "anna").id;
    // The newest candidate (the set's current version) is from Anna, the set from the agent.
    addCandidates(db, set.id, inputs(1, 10), anna);
    const annasSet = createCandidateSet(db, { project: project.id, name: "Anna's Run" });
    addCandidates(db, annasSet.id, inputs(1, 20), anna);

    const sets = (creator: string) =>
      searchAssets(db, { kind: "candidate_set", creator }).items.map((s) => s.name);
    expect(getCandidateSet(db, set.id).creator?.handle).toBe("comfy-bot");
    expect(sets("comfy-bot")).toEqual(["Anchor-Run"]);
    expect(sets("anna")).toEqual(["Anna's Run"]);
    // For assets it stays the current version.
    const asset = createAsset(db, { project: project.id, name: "Anchor" });
    createVersion(db, { assetId: asset.id, files: at(inputs(1, 30), 0).files, createdBy: anna });
    expect(searchAssets(db, { creator: "anna" }).items.map((a) => a.name)).toEqual(["Anchor"]);
  });

  test("preview done or not: only waiting thumbnail jobs that belong in the preview keep it open", () => {
    // More candidates than the preview shows (SET_PREVIEW_SIZE), so there is an "outside".
    const { set, candidates } = seed(8);
    const pending = () => getCandidateSet(db, set.id).previewPending;
    const job = (n: number) =>
      enqueueJob(db, {
        type: JOB_TYPES.thumbnail,
        ref: byNumber(candidates, n).id,
        payload: { versionId: byNumber(candidates, n).id },
      });
    // Without a thumbnail job (e.g. 3D models) nothing waits, even if images are missing; a metadata job does not count.
    expect(pending()).toBe(false);
    enqueueJob(db, { type: JOB_TYPES.metadata, ref: byNumber(candidates, 1).id, payload: {} });
    expect(pending()).toBe(false);

    const first = job(1);
    expect(pending()).toBe(true);
    finishJob(db, first.id);
    expect(pending()).toBe(false);

    // Full preview from candidates 2–7: a job of candidate 8 no longer changes it, one of 1 does.
    for (const n of [2, 3, 4, 5, 6, 7]) thumb(byNumber(candidates, n), n);
    job(8);
    expect(pending()).toBe(false);
    job(1);
    expect(listCandidateSets(db, { project: "moonbase" }).items[0]?.previewPending).toBe(true);
  });

  test("a page of sets needs no more queries than a single set", () => {
    const { project, bot, set } = seed(5);
    for (let i = 0; i < 9; i++) {
      const more = createCandidateSet(db, { project: project.id, name: `Run ${i}` });
      addCandidates(db, more.id, inputs(2, 100 + i * 2), bot);
    }
    const prepare = db.$client.prepare.bind(db.$client);
    let statements = 0;
    db.$client.prepare = ((...args: Parameters<typeof prepare>) => {
      statements++;
      return prepare(...args);
    }) as typeof db.$client.prepare;
    const queries = (run: () => void) => {
      statements = 0;
      run();
      return statements;
    };

    const one = queries(() => listCandidateSets(db, { project: "moonbase", limit: 1 }));
    const page = queries(() => listCandidateSets(db, { project: "moonbase", limit: 10 }));
    expect(listCandidateSets(db, { project: "moonbase", limit: 10 }).items).toHaveLength(10);
    expect(page).toBe(one);
    expect(queries(() => getCandidateSet(db, set.id))).toBeLessThanOrEqual(one);
  });
});

describe("Candidate lists without auto.raw", () => {
  /** A ComfyUI workflow of ~50 KB, as PNG text chunks carry it. */
  const workflow = JSON.stringify({ nodes: "x".repeat(50_000) });
  const withRaw = () => {
    const s = seed(41);
    for (const c of s.candidates) {
      setAutoMetadata(db, c.id, {
        image: { width: 1024, height: 1024 },
        generator: { tool: "comfyui", prompt: `anchor ${c.number}` },
        raw: { prompt: "{}", workflow },
      });
    }
    return s;
  };
  const autoOf = (c: Candidate) => c.metadata.auto as Record<string, unknown>;

  test("list and creation return no raw, but the other extracted values", () => {
    const { set } = withRaw();
    const listed = listCandidates(db, set.id, { limit: 100 }).items;

    expect(listed).toHaveLength(41);
    for (const c of listed) {
      expect(autoOf(c)).toEqual({
        image: { width: 1024, height: 1024 },
        generator: { tool: "comfyui", prompt: `anchor ${c.number}` },
      });
    }
    // Otherwise 41 × 50 KB would remain in the response.
    expect(JSON.stringify(listed).length).toBeLessThan(100_000);

    const added = addCandidates(db, set.id, inputs(1, 100));
    expect(JSON.stringify(added).length).toBeLessThan(5_000);
  });

  test("the single version keeps raw; promoting copies it into the new version", () => {
    const { set, candidates } = withRaw();
    const raw = (getVersion(db, set.id, 5).metadata.auto as { raw: { workflow: string } }).raw;
    expect(raw.workflow).toBe(workflow);

    const { versions } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [byNumber(candidates, 5).id],
      target: { kind: "new-asset", name: "Anchor" },
    });
    const promoted = getVersion(db, at(versions, 0).assetId, 1);
    expect((promoted.metadata.auto as { raw: { workflow: string } }).raw.workflow).toBe(workflow);
    // The response itself is a list of versions: without raw, like the version list.
    expect(at(versions, 0).metadata.auto).toEqual({
      image: { width: 1024, height: 1024 },
      generator: { tool: "comfyui", prompt: "anchor 5" },
    });
  });
});

describe("Keeping", () => {
  /** Candidate 7 with thumbnails (one generated, one supplied), auto metadata, note and user metadata. */
  function seedWithRenditions() {
    const s = seed(41);
    const c7 = byNumber(s.candidates, 7);
    registerBlob(db, { sha256: sha(600), size: 10, mime: "image/webp" });
    registerBlob(db, { sha256: sha(601), size: 20, mime: "image/webp" });
    addGeneratedRendition(db, c7.id, "thumb-256", sha(600));
    db.insert(schema.renditions)
      .values({
        versionId: c7.id,
        kind: "thumb-1024",
        blobSha256: sha(601),
        source: "uploaded",
        mime: "image/webp",
      })
      .run();
    setAutoMetadata(db, c7.id, {
      width: 1024,
      height: 1024,
      generator: { tool: "comfyui", prompt: "rusty anchor, lowpoly, vermilion" },
    });
    updateVersion(db, s.set.id, 7, { note: "finest rust", metadata: { palette: "warm" } });
    return { ...s, c7 };
  }

  test("as a new asset: the same blobs, metadata, renditions and provenance with candidate", () => {
    const { project, set, bot, c7 } = seedWithRenditions();
    const blobsBefore = blobCount();

    const { asset, versions } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [c7.id],
      target: { kind: "new-asset", name: "Anchor", description: "from the run" },
    });

    expect(asset).toMatchObject({
      kind: "asset",
      projectId: project.id,
      slug: "anchor",
      name: "Anchor",
      description: "from the run",
      type: "image",
      currentVersion: 1,
    });
    const v1 = at(versions, 0);
    expect(v1).toMatchObject({
      assetId: asset.id,
      number: 1,
      status: "draft",
      createdBy: bot,
      note: "finest rust",
      files: [{ path: "anker_7.png", sha256: sha(7), role: "main" }],
      metadata: {
        palette: "warm",
        auto: { width: 1024, generator: { prompt: "rusty anchor, lowpoly, vermilion" } },
      },
      provenance: {
        tool: "comfyui",
        workflow: "anchor.json",
        seed: 1007,
        prompt: "rusty anchor, lowpoly",
        candidate: { set: set.id, number: 7 },
      },
    });
    expect(listRenditions(db, v1.id)).toEqual([
      { kind: "thumb-1024", sha256: sha(601), source: "uploaded", size: 20, mime: "image/webp" },
      { kind: "thumb-256", sha256: sha(600), source: "generated", size: 10, mime: "image/webp" },
    ]);
    expect(blobCount()).toEqual(blobsBefore);

    const [promoted] = listCandidates(db, set.id, { cursor: "6", limit: 1 }).items;
    expect(promoted?.promoted).toEqual({
      versionId: v1.id,
      assetId: asset.id,
      projectId: project.id,
      ref: "moonbase/anchor",
      version: 1,
      // The admin token leaves no author; the time is that of the new version.
      by: null,
      at: v1.createdAt,
    });
    expect(getCandidateSet(db, set.id).counts).toEqual({ total: 41, kept: 1 });
    // The prompt of the kept version counts for the new asset's search.
    expect(searchAssets(db, { q: "vermilion" }).items.map((a) => a.id)).toEqual([asset.id]);
  });

  test("`promoted_by` and `promoted_at` come from whoever promotes, the same for all candidates of a request", () => {
    const { set, candidates, bot } = seed(5);
    const alex = addHuman(db, "alex");
    const { versions } = promoteCandidates(db, { userId: alex.id }, set.id, {
      ids: [3, 1, 4].map((n) => byNumber(candidates, n).id),
      target: { kind: "new-asset", name: "Anchor" },
    });
    const promoted = listCandidates(db, set.id)
      .items.filter((c) => c.promoted)
      .map((c) => c.promoted);
    expect(promoted).toHaveLength(3);
    const when = promoted[0]?.at;
    expect(when).toBeInstanceOf(Date);
    for (const p of promoted) {
      expect(p?.by).toMatchObject({ id: alex.id, handle: "alex" });
      expect(p?.at).toEqual(when);
    }
    // Also the time of the new versions; their creator stays whoever created the candidate.
    expect(versions.map((v) => v.createdAt)).toEqual([when, when, when]);
    expect(versions.map((v) => v.createdBy)).toEqual([bot, bot, bot]);
    expect(
      db.$client
        .prepare("SELECT DISTINCT promoted_by FROM candidates WHERE promoted_at IS NOT NULL")
        .all(),
    ).toEqual([{ promoted_by: alex.id }]);
  });

  test("several candidates as a new asset: versions 1…n in selection order", () => {
    const { set, candidates } = seed(5);
    const { versions } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [3, 1, 4].map((n) => byNumber(candidates, n).id),
      target: { kind: "new-asset", name: "Anchor" },
    });
    expect(versions.map((v) => [v.number, v.provenance.candidate])).toEqual([
      [1, { set: set.id, number: 3 }],
      [2, { set: set.id, number: 1 }],
      [3, { set: set.id, number: 4 }],
    ]);
  });

  test("target and selection are checked; an error creates nothing", () => {
    const { project, set, candidates } = seed(5);
    const c1 = byNumber(candidates, 1).id;
    const c2 = byNumber(candidates, 2).id;
    const anchor = createAsset(db, { project: project.id, name: "Anchor" });
    const otherSet = createCandidateSet(db, { project: project.id, name: "Second Run" });
    const foreignCandidate = at(addCandidates(db, otherSet.id, inputs(1, 60)), 0);
    const expectError = (code: string, input: Parameters<typeof promoteCandidates>[3]) =>
      expect(() => promoteCandidates(db, { userId: null }, set.id, input)).toThrow(
        expect.objectContaining({ code }),
      );

    // A candidate goes into an existing asset only as favorite or pick (ADR 0020), not via keeping.
    expectError("invalid", {
      ids: [c1],
      target: { kind: "new-version", assetId: anchor.id } as unknown as Parameters<
        typeof promoteCandidates
      >[3]["target"],
    });
    expect(getAsset(db, anchor.id).currentVersion).toBeNull();
    expectError("invalid", { ids: [], target: { kind: "new-asset", name: "X" } });
    expectError("invalid", { ids: [c1, c1], target: { kind: "new-asset", name: "X" } });
    expectError("invalid", {
      ids: [foreignCandidate.id],
      target: { kind: "new-asset", name: "X" },
    });

    promoteCandidates(db, { userId: null }, set.id, {
      ids: [c2],
      target: { kind: "new-asset", name: "Anchor" },
    });
    const assetsBefore = listAssets(db, { project: project.id }).items.length;
    expectError("conflict", { ids: [c1, c2], target: { kind: "new-asset", name: "Cabin" } });
    // Candidate 1 was not kept, the asset "Cabin" not created.
    expect(listAssets(db, { project: project.id }).items).toHaveLength(assetsBefore);
    expect(byNumber(listCandidates(db, set.id).items, 1).promoted).toBeNull();
    expect(() =>
      promoteCandidates(db, { userId: null }, "does-not-exist", {
        ids: [c1],
        target: { kind: "new-asset", name: "X" },
      }),
    ).toThrow(expect.objectContaining({ code: "not_found" }));
  });
});

describe("Keeping, and the asset moves (ADR 0016)", () => {
  test("`promoted` names today's project; keeping again stays conflict, `counts.kept` counts along", () => {
    const { project, set, candidates } = seed(2);
    const c1 = byNumber(candidates, 1).id;
    const { asset } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [c1],
      target: { kind: "new-asset", name: "Anchor" },
    });
    const elsewhere = createProject(db, { name: "Elsewhere" });
    moveAsset(db, asset.id, elsewhere.id);

    // The core returns the target unfiltered, with today's project; the response to the actor has to hide it.
    expect(byNumber(listCandidates(db, set.id).items, 1).promoted).toMatchObject({
      assetId: asset.id,
      projectId: elsewhere.id,
      ref: "elsewhere/anchor",
    });
    expect(() =>
      promoteCandidates(db, { userId: null }, set.id, {
        ids: [c1],
        target: { kind: "new-asset", name: "Once Again" },
      }),
    ).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(getCandidateSet(db, set.id).counts.kept).toBe(1);
    expect(listAssets(db, { project: project.id }).items.map((a) => a.name)).not.toContain(
      "Once Again",
    );
  });
});

describe("Keeping from archived sets", () => {
  test("gives conflict with its own reason and creates nothing; after restoring it works", () => {
    const { project, set, candidates } = seed(2);
    const c1 = byNumber(candidates, 1).id;
    const keep: Parameters<typeof promoteCandidates>[3] = {
      ids: [c1],
      target: { kind: "new-asset", name: "Fresh" },
    };

    setAssetArchived(db, set.id, true);
    expect(() => promoteCandidates(db, { userId: null }, set.id, keep)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "set_archived" }),
    );
    expect(listAssets(db, { project: project.id }).items).toEqual([]);
    expect(byNumber(listCandidates(db, set.id).items, 1).promoted).toBeNull();

    setAssetArchived(db, set.id, false);
    expect(
      promoteCandidates(db, { userId: null }, set.id, keep).versions.map((v) => v.number),
    ).toEqual([1]);
  });
});

describe("Sets in lists, counters and search", () => {
  test("normal lists and search show only assets; kind=candidate_set only sets", () => {
    const { project, set } = seed(2);
    const anchor = createAsset(db, { project: project.id, name: "Anchor" });

    expect(listAssets(db, { project: project.id }).items.map((a) => a.id)).toEqual([anchor.id]);
    expect(listAssets(db).items.map((a) => a.id)).toEqual([anchor.id]);
    expect(listAssets(db, { kind: "candidate_set" }).items.map((a) => a.id)).toEqual([set.id]);

    expect(searchAssets(db).items.map((a) => a.id)).toEqual([anchor.id]);
    expect(searchAssets(db, { q: "anchor" }).items.map((a) => a.id)).toEqual([anchor.id]);
    const sets = searchAssets(db, { kind: "candidate_set" }).items;
    expect(sets.map((a) => [a.id, a.kind])).toEqual([[set.id, "candidate_set"]]);
    expect(searchAssets(db, { q: "anchor" }).items[0]?.kind).toBe("asset");
  });

  test("status filter: applies to assets, no effect on sets (ADR 0006)", () => {
    const { project, set } = seed(2);
    const anchor = createAsset(db, { project: project.id, name: "Anchor" });
    registerBlob(db, { sha256: sha(900), size: 1, mime: "image/png" });
    createVersion(db, {
      assetId: anchor.id,
      files: [{ path: "anchor.png", sha256: sha(900), role: "main" }],
    });
    setVersionStatus(db, { userId: null }, anchor.id, 1, { status: "approved" });

    const ids = (f: Parameters<typeof searchAssets>[1]) =>
      searchAssets(db, f).items.map((a) => a.id);
    expect(ids({ status: "approved" })).toEqual([anchor.id]);
    expect(ids({ status: "review" })).toEqual([]);
    // The newest candidate is `draft`; the filter still changes nothing, also with a search term.
    expect(ids({ kind: "candidate_set", status: "approved" })).toEqual([set.id]);
    expect(ids({ kind: "candidate_set", status: "review" })).toEqual([set.id]);
    expect(ids({ kind: "candidate_set", status: "rejected", q: "anchor" })).toEqual([set.id]);
  });

  test("full text: a set is found by the prompt word of any candidate", () => {
    const { set } = seed(0);
    const batch = inputs(5);
    batch[1] = { ...at(batch, 1), provenance: { seed: 2, prompt: "anchor with barnacles" } };
    addCandidates(db, set.id, batch);
    // Candidate 4 gets its prompt only via a job (auto metadata); it is not the newest version.
    setAutoMetadata(db, byNumber(listCandidates(db, set.id).items, 4).id, {
      generator: { prompt: "anchor in fog" },
    });

    for (const q of ["barnacles", "fog", "lowpoly"]) {
      const { items } = searchAssets(db, { kind: "candidate_set", q });
      expect(
        items.map((a) => a.id),
        q,
      ).toEqual([set.id]);
      expect(items[0]?.highlights?.prompt, q).toContain(`<mark>`);
    }
    expect(searchAssets(db, { q: "barnacles" }).items).toEqual([]);

    // The full rebuild gives the same index.
    rebuildSearchIndex(db);
    expect(searchAssets(db, { kind: "candidate_set", q: "fog" }).items.map((a) => a.id)).toEqual([
      set.id,
    ]);
  });

  test("a set is re-indexed only if it gains or loses a prompt", () => {
    const { set } = seed(0);
    const [c1, c2, c3] = addCandidates(
      db,
      set.id,
      inputs(3).map((input) => ({ ...input, provenance: { seed: input.provenance.seed } })),
    );
    if (!c1 || !c2 || !c3) throw new Error("Candidates are missing");
    const found = (q: string) => searchAssets(db, { kind: "candidate_set", q }).items.length > 0;
    // A name that is only in `assets` and reaches the index only with the next re-indexing: so the search shows
    // whether it was re-indexed.
    const rename = (name: string) =>
      db.$client.prepare("UPDATE assets SET name = ? WHERE id = ?").run(name, set.id);
    const prompt = (c: Candidate, text: string) =>
      setAutoMetadata(db, c.id, { generator: { tool: "comfyui", prompt: text } });

    rename("Firstname");
    prompt(c1, "zeppelin in fog");
    expect(found("zeppelin")).toBe(true);
    expect(found("Firstname")).toBe(true);

    // The same prompt for further candidates (one run, many seeds): no re-indexing.
    rename("Secondname");
    prompt(c2, "zeppelin in fog");
    addCandidates(db, set.id, [
      { ...at(inputs(1, 9), 0), provenance: { prompt: "zeppelin in fog" } },
    ]);
    expect(found("Secondname")).toBe(false);

    // A new prompt goes into the index, also via new candidates.
    prompt(c3, "airship");
    expect(found("Secondname")).toBe(true);
    expect(found("airship")).toBe(true);
    addCandidates(db, set.id, [{ ...at(inputs(1, 10), 0), provenance: { prompt: "balloon" } }]);
    expect(found("balloon")).toBe(true);

    // Likewise via the general path (`POST /assets/{id}/versions`, an upload intent for the set).
    rename("Thirdname");
    const files = (i: number) => at(inputs(1, i), 0).files;
    createVersion(db, { assetId: set.id, files: files(11), provenance: { prompt: "balloon" } });
    expect(found("Thirdname")).toBe(false);
    createVersion(db, { assetId: set.id, files: files(12), provenance: { prompt: "compass" } });
    expect(found("Thirdname")).toBe(true);
    expect(found("compass")).toBe(true);

    // If own auto metadata replaces the last prompt "airship", it drops out.
    updateVersion(db, set.id, c3.number, {
      metadata: { auto: { generator: { prompt: "zeppelin in fog" } } },
    });
    expect(found("airship")).toBe(false);
    expect(found("zeppelin")).toBe(true);
  });

  test("the index reads the prompt from `search_prompt`, not from the metadata including raw", () => {
    const { set, candidates } = seed(1);
    setAutoMetadata(db, at(candidates, 0).id, {
      generator: { prompt: "vermilion" },
      raw: { workflow: JSON.stringify({ text: "workflowwort" }) },
    });
    expect(
      db.$client
        .prepare("SELECT search_prompt FROM versions WHERE id = ?")
        .get(at(candidates, 0).id),
    ).toEqual({ search_prompt: "vermilion rusty anchor, lowpoly" });
    db.$client
      .prepare("UPDATE versions SET search_prompt = 'umbenannt' WHERE asset_id = ?")
      .run(set.id);
    rebuildSearchIndex(db);
    const ids = (q: string) => searchAssets(db, { kind: "candidate_set", q }).items.length;
    expect([ids("umbenannt"), ids("vermilion"), ids("workflowwort")]).toEqual([1, 0, 0]);
  });

  test("tag suggestions count only assets; open rejections only for assets", () => {
    const { project, set } = seed(2);
    const anchor = createAsset(db, { project: project.id, name: "Anchor" });
    setAssetTags(db, anchor.id, ["ship"]);
    setAssetTags(db, set.id, ["ship", "run"]);
    expect(suggestTags(db)).toEqual([{ name: "ship", count: 1 }]);

    // Setting a candidate's status is technically possible but does not become an open rejection.
    setVersionStatus(db, { userId: null }, set.id, 2, { status: "rejected" });
    expect(openRejections(db)).toEqual([]);
  });

  test("comments on a candidate count for the set", () => {
    const { set } = seed(3);
    const comment = createComment(
      db,
      { userId: null, mayModerate: true },
      { assetId: set.id, version: 2, body: "The rust is too orange" },
    );
    expect(comment).toMatchObject({ assetId: set.id, version: 2, state: "open" });
    expect(getCandidateSet(db, set.id).openComments).toBe(1);
    expect(searchAssets(db, { kind: "candidate_set", q: "orange" }).items.map((a) => a.id)).toEqual(
      [set.id],
    );
  });
});

describe("Runs of an asset (ADR 0021)", () => {
  /**
   * Project Moonbase, the agent `comfy-bot`, the human Alex and an asset "Anchor" with one version. `run` creates a set
   * with target Anchor and `n` candidates (images from `from`) and sets the favorite `favorite`, if given.
   */
  function runsSeed() {
    const project = createProject(db, { name: "Moonbase" });
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const alex = addHuman(db, "alex");
    const anchor = createAsset(db, { project: project.id, name: "Anchor" });
    registerBlob(db, { sha256: sha(999), size: 1, mime: "image/png" });
    createVersion(db, {
      assetId: anchor.id,
      files: [{ path: "anchor.png", sha256: sha(999), role: "main" }],
      createdBy: bot.id,
    });
    let from = 1;
    function run(
      name: string,
      options: { n?: number; favorite?: number; raw?: boolean; target?: string } = {},
    ) {
      const n = options.n ?? 2;
      const set = createCandidateSet(db, {
        project: project.id,
        name,
        target: options.target ?? anchor.id,
        ...(options.raw ? { raw: true } : {}),
      });
      if (n > 0) addCandidates(db, set.id, inputs(n, from), bot.id);
      from += n;
      if (options.favorite !== undefined) {
        setFavorite(db, { userId: bot.id }, set.id, options.favorite);
      }
      return set;
    }
    return { project, bot, alex, anchor, run };
  }

  const summary = (assetId: string) =>
    listAssetRuns(db, assetId).map((r) => [r.name, r.current, r.pick]);

  test("the run of the current version first, the others newest first", () => {
    const { anchor, alex, run } = runsSeed();
    const first = run("Anchor, Run 1", { n: 3, favorite: 1 });
    const second = run("Anchor, Run 2", { favorite: 2 });
    run("Anchor, Run 3");
    expect(getAsset(db, anchor.id).currentVersion).toBe(3);

    const runs = listAssetRuns(db, anchor.id);
    expect(runs[0]).toEqual({
      id: second.id,
      projectSlug: "moonbase",
      slug: "anchor-run-2",
      ref: "moonbase/anchor-run-2",
      name: "Anchor, Run 2",
      createdAt: second.createdAt,
      candidates: 2,
      favorite: 2,
      pick: 2,
      decision: null,
      raw: false,
      current: true,
    });
    expect(summary(anchor.id)).toEqual([
      ["Anchor, Run 2", true, 2],
      ["Anchor, Run 3", false, null],
      ["Anchor, Run 1", false, 1],
    ]);

    // Deciding again in the first run: it comes first afterwards, with favorite, pick and decision.
    decideSet(db, { userId: alex.id }, first.id, {
      kind: "picked",
      number: 3,
      makeCurrent: true,
    });
    expect(listAssetRuns(db, anchor.id)[0]).toMatchObject({
      id: first.id,
      candidates: 3,
      favorite: 1,
      pick: 3,
      decision: "picked",
      current: true,
    });
    expect(summary(anchor.id)).toEqual([
      ["Anchor, Run 1", true, 3],
      ["Anchor, Run 3", false, null],
      ["Anchor, Run 2", false, 2],
    ]);
  });

  test("archived, empty and moved sets are missing, as are sets without this target", () => {
    const { project, anchor, run } = runsSeed();
    run("Active");
    setAssetArchived(db, run("Archived").id, true);
    run("Empty", { n: 0 });
    moveAsset(db, run("Moved").id, createProject(db, { name: "Other" }).id);
    const other = createAsset(db, { project: project.id, name: "Chain" });
    run("Other Chain", { target: other.id });
    createCandidateSet(db, { project: project.id, name: "Without Target" });

    expect(listAssetRuns(db, anchor.id).map((r) => r.name)).toEqual(["Active"]);
    expect(listAssetRuns(db, other.id).map((r) => r.name)).toEqual(["Other Chain"]);
  });

  test("a run whose pick is not (or no longer) the current version", () => {
    const { anchor, bot, run } = runsSeed();
    run("Anchor, Run 1", { favorite: 1 });
    const raw = run("Anchor, roh", { raw: true });
    expect(summary(anchor.id)).toEqual([
      ["Anchor, Run 1", true, 1],
      ["Anchor, roh", false, null],
    ]);
    expect(listAssetRuns(db, anchor.id)[1]).toMatchObject({
      id: raw.id,
      raw: true,
      favorite: null,
    });

    // A later upload displaces the pick: no run is the current one, the newest comes first.
    registerBlob(db, { sha256: sha(998), size: 1, mime: "image/png" });
    createVersion(db, {
      assetId: anchor.id,
      files: [{ path: "anker_neu.png", sha256: sha(998), role: "main" }],
      createdBy: bot.id,
    });
    expect(summary(anchor.id)).toEqual([
      ["Anchor, roh", false, null],
      ["Anchor, Run 1", false, 1],
    ]);
    // If the pick's version becomes current again, so does the run.
    makeVersionCurrent(db, anchor.id, 2);
    expect(summary(anchor.id)[0]).toEqual(["Anchor, Run 1", true, 1]);
  });

  test("an asset without runs, a set and an unknown asset", () => {
    const { project, run } = runsSeed();
    const set = run("Anchor, Run 1", { favorite: 1 });
    expect(listAssetRuns(db, createAsset(db, { project: project.id, name: "Chain" }).id)).toEqual(
      [],
    );
    expect(listAssetRuns(db, set.id)).toEqual([]);
    expect(() => listAssetRuns(db, "0199cc1c-797b-7fff-bfff-ffffffffffff")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });
});
