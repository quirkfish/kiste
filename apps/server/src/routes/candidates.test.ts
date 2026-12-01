import { crc32 } from "node:zlib";
import { CANDIDATES_PER_REQUEST, SET_PREVIEW_SIZE } from "@kiste/core";
import { moveAsset } from "@kiste/core/db";
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

/** Small PNG in its own color per `i`, so every candidate has its own blob. */
const png = (i: number) =>
  sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: i * 5, g: 128, b: 255 - i } },
  })
    .png()
    .toBuffer()
    .then((b) => new Uint8Array(b));

/** Like `png`, with a `workflow` text chunk of ~50 KB right after IHDR, as ComfyUI stores it. */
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

/** Project Moonbase, an agent and an empty set "Anchor-Run" with a ComfyUI workflow as common provenance. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  // An agent works with a token (agents have no session; theirs would have no reach, ADR 0016).
  const bot = t.token(t.agent("comfy-bot").id);
  const { status, body: set } = await bot.request("POST", "/projects/moonbase/candidate-sets", {
    name: "Anchor-Run",
    description: "41 Seeds",
    provenance: { tool: "comfyui", workflow: "anchor.json" },
  });
  expect(status).toBe(201);

  /** Uploads `n` images (from number `from`) and returns the candidate inputs with seed and prompt. */
  async function candidates(n: number, from = 1, image = png) {
    return Promise.all(
      Array.from({ length: n }, async (_, k) => {
        const i = from + k;
        const sha256 = await t.upload(await image(i), "image/png");
        return {
          files: [{ path: `anchor_${i}.png`, sha256, role: "main" }],
          provenance: {
            seed: 1000 + i,
            prompt: `rusty anchor lowpoly${i === 23 ? " barnacles" : ""}`,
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
    if (!found) throw new Error(`candidate ${n} is missing`);
    return found.id;
  });

describe("candidate sets", () => {
  test("41 candidates, 2 kept as new assets", async () => {
    const { api, bot, set, candidates, drain, blobCount, user, upload } = await setup();
    expect(set).toMatchObject({
      kind: "candidate_set",
      ref: "moonbase/anchor-run",
      url: "http://localhost:3000/p/moonbase/sets/anchor-run",
      provenance: { tool: "comfyui", workflow: "anchor.json" },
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
      provenance: { tool: "comfyui", workflow: "anchor.json", seed: 1007 },
    });
    await drain(); // metadata and thumbnails of the candidates

    const anna = user("anna", { projects: { moonbase: "editor" } });
    const detail = await api("GET", `/candidate-sets/${set.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.counts).toEqual({ total: 41, kept: 0 });
    expect(detail.body.candidates[6].thumbnailSha256).toMatch(/^[0-9a-f]{64}$/);

    // An asset that already exists: keeping creates a new one next to it.
    const old = await upload(await png(99), "image/png");
    await api("POST", "/assets", {
      project: "moonbase",
      name: "Anchor",
      version: { files: [{ path: "old.png", sha256: old, role: "main" }] },
    });
    await drain();
    const blobsBefore = blobCount();

    const [first, second] = numbered(all, 7, 12);
    const asNew = await anna.request("POST", `/candidate-sets/${set.id}/promote`, {
      ids: [first],
      target: { kind: "new-asset", name: "Anchor Hull" },
    });
    expect(asNew.status).toBe(201);
    expect(asNew.body.asset).toMatchObject({
      kind: "asset",
      ref: "moonbase/anchor-hull",
      type: "image",
      currentVersion: 1,
    });
    const asOther = await anna.request("POST", `/candidate-sets/${set.id}/promote`, {
      ids: [second],
      target: { kind: "new-asset", name: "Anchor Chain" },
    });
    expect(asOther.status).toBe(201);
    expect(asOther.body.asset).toMatchObject({ ref: "moonbase/anchor-chain", currentVersion: 1 });

    // Seed and prompt of the candidate, reference to set and number; thumbnails right away, without new blobs.
    for (const [assetId, n, candidate] of [
      [asNew.body.asset.id, 1, 7],
      [asOther.body.asset.id, 1, 12],
    ] as const) {
      const version = (await api("GET", `/assets/${assetId}/versions/${n}`)).body;
      expect(version.provenance).toEqual({
        tool: "comfyui",
        workflow: "anchor.json",
        seed: 1000 + candidate,
        prompt: "rusty anchor lowpoly",
        candidate: { set: set.id, number: candidate },
      });
      expect(version.creator).toMatchObject({ handle: "comfy-bot" });
      expect(version.files[0]).toMatchObject({ path: `anchor_${candidate}.png` });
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
    // Keeping is not a decision: the set stays open.
    expect(after.decision).toBeNull();
    // Who kept and when: Anna, at the time of the new version.
    expect(after.candidates[6].promoted).toEqual({
      versionId: asNew.body.versions[0].id,
      assetId: asNew.body.asset.id,
      ref: "moonbase/anchor-hull",
      version: 1,
      by: { id: anna.id, handle: "anna", name: "anna", kind: "human" },
      at: asNew.body.versions[0].createdAt,
    });

    // Sets do not appear in the asset list; the search for sets finds one via a candidate's prompt.
    const list = (await api("GET", "/assets?project=moonbase")).body.items;
    expect(list.map((a: { name: string }) => a.name).sort()).toEqual([
      "Anchor",
      "Anchor Chain",
      "Anchor Hull",
    ]);
    const search = (await api("GET", "/search?project=moonbase")).body.items;
    expect(search.map((a: { name: string }) => a.name).sort()).toEqual([
      "Anchor",
      "Anchor Chain",
      "Anchor Hull",
    ]);
    expect((await api("GET", "/search?q=barnacles")).body.items).toEqual([]);
    const found = (await api("GET", "/search?kind=candidate_set&q=barnacles")).body.items;
    expect(found.map((a: { id: string; kind: string }) => [a.id, a.kind])).toEqual([
      [set.id, "candidate_set"],
    ]);
    expect(found[0].highlights.prompt).toContain("<mark>barnacles</mark>");

    // Comment on a candidate via the comment API.
    const comment = await anna.request("POST", `/assets/${set.id}/comments`, {
      version: 12,
      body: "The rust is nice, @comfy-bot more of that please",
    });
    expect(comment.status).toBe(201);
    expect(comment.body).toMatchObject({ assetId: set.id, version: 12, mentions: ["comfy-bot"] });
    const comments = (await api("GET", `/assets/${set.id}/comments?version=12`)).body.items;
    expect(ids(comments)).toEqual([comment.body.id]);
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.openComments).toBe(1);
  });

  test("list per project with counters; detail and version routes apply to sets too", async () => {
    const { api, set, candidates } = await setup();
    await api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: await candidates(3) });
    const { body: second } = await api("POST", "/projects/moonbase/candidate-sets", {
      name: "Cabin-Run",
    });
    expect(second.provenance).toEqual({});

    const sets = await api("GET", "/projects/moonbase/candidate-sets");
    expect(sets.status).toBe(200);
    expect(
      sets.body.items.map((s: { name: string; counts: { total: number } }) => [
        s.name,
        s.counts.total,
      ]),
    ).toEqual([
      ["Cabin-Run", 0],
      ["Anchor-Run", 3],
    ]);
    expect((await api("GET", "/projects/does-not-exist/candidate-sets")).status).toBe(404);

    expect((await api("GET", `/assets/${set.id}`)).body).toMatchObject({
      kind: "candidate_set",
      currentVersion: 3,
    });
    expect((await api("GET", "/assets/by-ref?ref=moonbase/anchor-run")).body.id).toBe(set.id);
    expect((await api("GET", `/assets/${set.id}/versions`)).body.items).toHaveLength(3);
    expect(ids((await api("GET", "/assets?kind=candidate_set")).body.items)).toEqual([
      second.id,
      set.id,
    ]);

    // A version via the general route is also a candidate, with common provenance.
    const [input] = await candidates(1, 4);
    const version = await api("POST", `/assets/${set.id}/versions`, input);
    expect(version.status).toBe(201);
    expect(version.body.provenance).toMatchObject({ workflow: "anchor.json", seed: 1004 });
    const detail = (await api("GET", `/candidate-sets/${set.id}`)).body;
    expect(detail.candidates.map((c: Item) => c.number)).toEqual([1, 2, 3, 4]);

    // "Mark as current" makes no sense for sets; the message names today's ways (ADR 0020).
    const current = await api("POST", `/assets/${set.id}/versions/1/make-current`);
    expect(current.status).toBe(422);
    expect(current.body.error.message).toMatch(
      /into the target as favorite or pick .* kept as an asset of its own/,
    );
  });

  test("tags on sets: normalized on creation, later via PUT /assets/{id}/tags; name and description via PATCH", async () => {
    const { api, bot } = await setup();
    const created = await bot.request("POST", "/projects/moonbase/candidate-sets", {
      name: "UI-Sounds",
      description: "Confirmation sounds for the main menu",
      tags: ["Sound/UI", "arcade", "arcade"],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      kind: "candidate_set",
      description: "Confirmation sounds for the main menu",
      tags: ["arcade", "sound/ui"],
    });
    const id = created.body.id;

    // "menü" is deliberately non-ASCII: tags keep umlauts.
    const tagged = await bot.request("PUT", `/assets/${id}/tags`, { tags: ["sound/ui", "menü"] });
    expect(tagged.status).toBe(200);
    expect(tagged.body.tags).toEqual(["menü", "sound/ui"]);
    const patched = await bot.request("PATCH", `/assets/${id}`, {
      name: "UI-Sounds Arcade",
      description: "New",
    });
    expect(patched.status).toBe(200);
    expect((await api("GET", `/candidate-sets/${id}`)).body).toMatchObject({
      ref: "moonbase/ui-sounds",
      name: "UI-Sounds Arcade",
      description: "New",
      tags: ["menü", "sound/ui"],
    });
    // The search finds the set via its tags.
    const found = await api("GET", "/search?kind=candidate_set&tag=menü");
    expect(ids(found.body.items)).toEqual([id]);

    // An invalid tag makes the creation fail; no set is created.
    const bad = await bot.request("POST", "/projects/moonbase/candidate-sets", {
      name: "Kaputt",
      tags: ["ok", "broken?"],
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe("invalid");
    expect((await api("GET", "/assets/by-ref?ref=moonbase/broken")).status).toBe(404);
  });

  test("list and detail carry the creator and the thumbnails of the first six candidates", async () => {
    const { api, bot, set, candidates, drain } = await setup();
    const { body: empty } = await api("POST", "/projects/moonbase/candidate-sets", {
      name: "Cabin-Run",
    });
    expect(empty).toMatchObject({ creator: null, previewSha256s: [], previewPending: false });
    await bot.request("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(6),
    });
    await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(1, 7), // via the admin token: does not change the creator
    });
    // The thumbnail jobs are still waiting: the preview may change, the web UI asks again.
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.previewPending).toBe(true);
    await drain(); // thumbnails

    const detail = (await api("GET", `/candidate-sets/${set.id}`)).body;
    const thumbs = detail.candidates.map((c: { thumbnailSha256: string }) => c.thumbnailSha256);
    expect(thumbs).toHaveLength(7);
    expect(detail.creator).toMatchObject({ handle: "comfy-bot", kind: "agent" });
    expect(detail.previewSha256s).toEqual(thumbs.slice(0, SET_PREVIEW_SIZE));

    const list = (await api("GET", "/projects/moonbase/candidate-sets")).body.items;
    expect(list.map((s: { name: string }) => s.name)).toEqual(["Cabin-Run", "Anchor-Run"]);
    expect(list[0]).toMatchObject({ creator: null, previewSha256s: [], previewPending: false });
    expect(list[1].creator).toMatchObject({ handle: "comfy-bot" });
    expect(list[1].previewSha256s).toEqual(thumbs.slice(0, SET_PREVIEW_SIZE));
    expect(list[1].previewPending).toBe(false);
    // The search filter `creator` means the same creator as the card.
    const byCreator = async (creator: string) =>
      (await api("GET", `/search?kind=candidate_set&creator=${creator}`)).body.items.length;
    expect([await byCreator("comfy-bot"), await byCreator("does-not-exist")]).toEqual([1, 0]);
  });

  test("GET /search?kind=candidate_set ignores the status filter, assets do not", async () => {
    const { api, set, candidates } = await setup();
    await api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: await candidates(2) });
    const { body: anchor } = await api("POST", "/assets", { project: "moonbase", name: "Anchor" });
    const search = async (query: string) =>
      (await api("GET", `/search?${query}`)).body.items.map((a: { id: string }) => a.id);

    for (const status of ["draft", "review", "approved", "rejected"]) {
      expect(await search(`kind=candidate_set&status=${status}`), status).toEqual([set.id]);
    }
    // The asset has no version and thus no status: the filter excludes it.
    expect(await search("status=draft")).toEqual([]);
    expect(await search("")).toEqual([anchor.id]);
    expect((await api("GET", "/search?kind=candidate_set&status=broken")).status).toBe(400);
  });

  test("cursor and limits when reading", async () => {
    const { api, set, candidates } = await setup();
    await api("POST", `/candidate-sets/${set.id}/candidates`, { candidates: await candidates(5) });
    const page = (await api("GET", `/candidate-sets/${set.id}?limit=2`)).body;
    expect(page.candidates.map((c: Item) => c.number)).toEqual([1, 2]);
    expect(page.nextCursor).toBe("2");
    const next = (await api("GET", `/candidate-sets/${set.id}?limit=2&cursor=${page.nextCursor}`))
      .body;
    expect(next.candidates.map((c: Item) => c.number)).toEqual([3, 4]);
    expect((await api("GET", `/candidate-sets/${set.id}?cursor=abc`)).status).toBe(422);
    // The filter `mark` no longer exists: it does not filter, even with a formerly invalid value.
    const unfiltered = (await api("GET", `/candidate-sets/${set.id}?mark=good`)).body;
    expect(unfiltered.candidates.map((c: Item) => c.number)).toEqual([1, 2, 3, 4, 5]);
  });

  test("creating: at most 100 per request, unknown blobs 422, no regular asset", async () => {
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

    // Strict (CandidatesCreate, VersionCreate per candidate, CandidateSetCreate): unknown fields yield 400.
    const strict = [
      { candidates: one, mark: "favorite" },
      { candidates: [{ ...one[0], seed: 42 }] },
    ];
    for (const body of strict) {
      const res = await api("POST", `/candidate-sets/${set.id}/candidates`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(
      (await api("POST", "/projects/moonbase/candidate-sets", { name: "Run", kind: "asset" }))
        .status,
    ).toBe(400);
    expect((await api("GET", "/projects/moonbase/candidate-sets")).body.items).toHaveLength(1);
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.counts.total).toBe(0);

    const { body: anchor } = await api("POST", "/assets", { project: "moonbase", name: "Anchor" });
    expect(
      (await api("POST", `/candidate-sets/${anchor.id}/candidates`, { candidates: one })).status,
    ).toBe(404);
    expect((await api("GET", `/candidate-sets/${anchor.id}`)).status).toBe(404);
  });

  test("keeping: only as a new asset, every candidate only once", async () => {
    const { api, set, candidates } = await setup();
    const { body } = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(3),
    });
    const [c1, c2] = ids(body.items);
    const { body: anchor } = await api("POST", "/assets", { project: "moonbase", name: "Fremd" });
    const promote = (payload: unknown) => api("POST", `/candidate-sets/${set.id}/promote`, payload);

    // A candidate only gets into an existing asset as favorite or pick (ADR 0020).
    const intoAsset = await promote({
      ids: [c1],
      target: { kind: "new-version", assetId: anchor.id },
    });
    expect([intoAsset.status, intoAsset.body.error.code]).toEqual([400, "validation_failed"]);
    expect((await promote({ ids: [c1], target: { kind: "elsewhere" } })).status).toBe(400);
    expect((await promote({ ids: [c1], target: { kind: "new-asset" } })).status).toBe(400);
    expect(
      (await promote({ ids: [c1, c1], target: { kind: "new-asset", name: "X" } })).status,
    ).toBe(422);

    const ok = await promote({ ids: [c2, c1], target: { kind: "new-asset", name: "Anchor" } });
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
      (await api("GET", "/assets?project=moonbase")).body.items.map(
        (a: { name: string }) => a.name,
      ),
    ).toEqual(["Anchor", "Fremd"]);
    expect((await api("GET", `/assets/${anchor.id}`)).body.currentVersion).toBeNull();
  });

  test("keeping from an archived set → 409 with its own code", async () => {
    const { api, set, candidates } = await setup();
    const { body } = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(1),
    });
    const [c1] = ids(body.items);
    const promote = (target: unknown) =>
      api("POST", `/candidate-sets/${set.id}/promote`, { ids: [c1], target });

    await api("POST", `/assets/${set.id}/archive`);
    const fromArchived = await promote({ kind: "new-asset", name: "New" });
    expect([fromArchived.status, fromArchived.body.error.code]).toEqual([409, "set_archived"]);
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.counts.kept).toBe(0);
    await api("POST", `/assets/${set.id}/unarchive`);
    expect((await promote({ kind: "new-asset", name: "New" })).status).toBe(201);
  });
});

describe("references into other projects (F-72, ADR 0016)", () => {
  /**
   * Projects A and B; a set in A with two candidates, candidate 1 taken over as the new asset "Anchor". Ed is only
   * editor in A, Bo viewer in both, Ada editor in A and viewer in B.
   */
  async function promotedSetup() {
    const t = testApp();
    const a = (await t.api("POST", "/projects", { name: "A" })).body;
    const b = (await t.api("POST", "/projects", { name: "B" })).body;
    const sha = await t.upload("image", "image/png");
    const files = [{ path: "anchor.png", sha256: sha, role: "main" }];
    const set = (await t.api("POST", `/projects/${a.slug}/candidate-sets`, { name: "Run" })).body;
    const added = await t.api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [{ files }, { files }],
    });
    const [c1, c2] = ids(added.body.items);
    const promoted = await t.api("POST", `/candidate-sets/${set.id}/promote`, {
      ids: [c1],
      target: { kind: "new-asset", name: "Anchor" },
    });
    expect(promoted.status).toBe(201);
    const ed = t.user("ed", { projects: { [a.id]: "editor" } });
    const bo = t.user("bo", { projects: { [a.id]: "viewer", [b.id]: "viewer" } });
    const ada = t.user("ada", { projects: { [a.id]: "editor", [b.id]: "viewer" } });
    const admin = t.user("robin", { isAdmin: true });
    return { ...t, a, b, files, set, c1, c2, target: promoted.body.asset, ed, bo, ada, admin };
  }

  test("`promoted` after moving the target: null for whoever cannot see B, otherwise visible", async () => {
    const s = await promotedSetup();
    const restricted = s.token(s.agent("comfy-bot").id, { projects: [s.a.id] });
    // biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
    type Reader = { request: (m: string, p: string, b?: unknown) => Promise<{ body: any }> };
    const detail = async (who: Reader) =>
      (await who.request("GET", `/candidate-sets/${s.set.id}`)).body.candidates[0].promoted;
    const adminToken = { request: s.api };

    // In the same project as the set: visible for everyone who sees the set.
    // The admin token kept it: no author.
    const inA = {
      versionId: expect.any(String),
      assetId: s.target.id,
      ref: "a/anchor",
      version: 1,
      by: null,
      at: expect.any(String),
    };
    for (const who of [s.ed, s.bo, restricted, s.admin, adminToken]) {
      expect(await detail(who)).toEqual(inA);
    }

    moveAsset(s.db, s.target.id, s.b.id);

    // Whoever does not see B learns neither ref nor ID nor number.
    for (const who of [s.ed, restricted]) {
      expect(await detail(who)).toBeNull();
      const res = await who.request("GET", `/candidate-sets/${s.set.id}`);
      expect(JSON.stringify(res.body)).not.toContain(s.target.id);
      expect(JSON.stringify(res.body)).not.toContain("b/anchor");
    }
    // Members of both projects, the global admin and the admin token see the target in B.
    const inB = { ...inA, ref: "b/anchor" };
    for (const who of [s.bo, s.ada, s.admin, adminToken]) expect(await detail(who)).toEqual(inB);

    // For Ed the candidate looks unkept; keeping it again still fails, the counters count it.
    const again = await s.ed.request("POST", `/candidate-sets/${s.set.id}/promote`, {
      ids: [s.c1],
      target: { kind: "new-asset", name: "Nochmal" },
    });
    expect([again.status, again.body.error.code]).toEqual([409, "conflict"]);
    expect((await s.ed.request("GET", `/candidate-sets/${s.set.id}`)).body.counts.kept).toBe(1);
  });

  test("the raw `provenance.derivedFrom` of a set follows the visible chain; other keys stay", async () => {
    const s = await promotedSetup();
    const created = await s.api("POST", `/projects/${s.a.slug}/candidate-sets`, {
      name: "Folge",
      provenance: { tool: "comfyui", derivedFrom: [{ ref: "a/run", number: 2 }] },
    });
    expect(created.status).toBe(201);
    const next = created.body;
    const read = async () => (await s.api("GET", `/candidate-sets/${next.id}`)).body;

    const before = await read();
    expect(before.derivedFrom.map((d: { assetId: string }) => d.assetId)).toEqual([s.set.id]);
    expect(before.provenance).toEqual({
      tool: "comfyui",
      derivedFrom: [{ ref: "a/run", number: 2, set: s.set.id }],
    });

    // The follow-up set moves to B, the predecessor stays in A: chain and raw references are empty, the rest stays.
    moveAsset(s.db, next.id, s.b.id);
    const after = await read();
    expect(after.derivedFrom).toEqual([]);
    expect(after.provenance).toEqual({ tool: "comfyui", derivedFrom: [] });
    expect(JSON.stringify(after)).not.toContain("a/run");
    // If the predecessor moves along, both are back (today's slugs in the chain, stored reference raw).
    moveAsset(s.db, s.set.id, s.b.id);
    expect((await read()).provenance.derivedFrom).toEqual([
      { ref: "a/run", number: 2, set: s.set.id },
    ]);
  });

  test("named remaining gap (ADR 0016): the copy of the provenance in a candidate version keeps the reference", async () => {
    const s = await promotedSetup();
    const next = (
      await s.api("POST", `/projects/${s.a.slug}/candidate-sets`, {
        name: "Folge",
        provenance: { derivedFrom: [{ ref: "a/run", number: 2 }] },
      })
    ).body;
    await s.api("POST", `/candidate-sets/${next.id}/candidates`, {
      candidates: [{ files: s.files }],
    });
    moveAsset(s.db, next.id, s.b.id);
    expect((await s.api("GET", `/candidate-sets/${next.id}`)).body.provenance.derivedFrom).toEqual(
      [],
    );
    // Current state: the version keeps carrying the slug of back then (only project and set slug, only after a move).
    const version = (await s.api("GET", `/assets/${next.id}/versions/1`)).body;
    expect(version.provenance.derivedFrom).toEqual([{ ref: "a/run", number: 2, set: s.set.id }]);
  });
});

describe("lists without auto.raw", () => {
  test("41 candidates with ~50 KB workflow each: lists stay small, the single version carries it", async () => {
    const { api, bot, set, candidates, drain } = await setup();
    const added = await bot.request("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: await candidates(41, 1, pngWithWorkflow),
    });
    expect(added.status).toBe(201);
    await drain(); // the metadata job reads the text chunks into `metadata.auto.raw`

    // For comparison: the single version has the whole workflow.
    const single = (await api("GET", `/assets/${set.id}/versions/7`)).body;
    expect(single.metadata.auto.raw.workflow).toHaveLength(
      JSON.stringify({ nodes: "x".repeat(50_000), i: 7 }).length,
    );

    // Set with candidates and version list: none of it carries `raw`, the other values read from the file do.
    const detail = await api("GET", `/candidate-sets/${set.id}`);
    const versions = await api("GET", `/assets/${set.id}/versions`);
    for (const [name, list] of [
      ["Set", detail.body.candidates],
      ["versions", versions.body.items],
    ] as const) {
      expect(list.length, name).toBeGreaterThan(0);
      for (const item of list) {
        expect(item.metadata.auto?.raw, name).toBeUndefined();
        expect(item.metadata.auto?.image, name).toMatchObject({ width: 64, height: 48 });
      }
      // 41 × 50 KB would be over 2 MB; the response stays far below.
      expect(JSON.stringify(list).length, name).toBeLessThan(100_000);
    }
    expect(detail.body.candidates).toHaveLength(41);
    expect(versions.body.items).toHaveLength(41);

    // Keeping returns its versions like a list without `raw`; the new version itself has it.
    const promoted = await api("POST", `/candidate-sets/${set.id}/promote`, {
      ids: detail.body.candidates.slice(0, 40).map((c: Item) => c.id),
      target: { kind: "new-asset", name: "Anchor" },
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

describe("runs of an asset (ADR 0021)", () => {
  /** Project Moonbase with the asset "Anchor"; an agent creates "Anchor, Run 1" with target Anchor and sets favorite #2. */
  async function runsSetup() {
    const t = testApp();
    await t.api("POST", "/projects", { name: "Moonbase" });
    const sha = await t.upload("image", "image/png");
    const files = [{ path: "anchor.png", sha256: sha, role: "main" }];
    const anchor = (
      await t.api("POST", "/assets", { project: "moonbase", name: "Anchor", version: { files } })
    ).body;
    const bot = t.token(t.agent("comfy-bot").id);
    const set = (
      await bot.request("POST", "/projects/moonbase/candidate-sets", {
        name: "Anchor, Run 1",
        target: "moonbase/anchor",
      })
    ).body;
    await bot.request("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [{ files }, { files }],
    });
    const favorite = await bot.request("PUT", `/candidate-sets/${set.id}/favorite`, { number: 2 });
    expect(favorite.status).toBe(200);
    return { ...t, anchor, set };
  }

  test("a viewer reads the runs with a link to the set; a set has none", async () => {
    const t = await runsSetup();
    const viewer = t.user("vera", { projects: { moonbase: "viewer" } });
    const res = await viewer.request("GET", `/assets/${t.anchor.id}/runs`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        {
          id: t.set.id,
          ref: "moonbase/anchor-run-1",
          projectSlug: "moonbase",
          slug: "anchor-run-1",
          name: "Anchor, Run 1",
          createdAt: t.set.createdAt,
          candidates: 2,
          favorite: 2,
          pick: 2,
          decision: null,
          raw: false,
          current: true,
          url: "http://localhost:3000/p/moonbase/sets/anchor-run-1",
        },
      ],
    });
    expect((await viewer.request("GET", `/assets/${t.set.id}/runs`)).body).toEqual({ items: [] });
    expect((await t.api("GET", "/assets/does-not-exist/runs")).status).toBe(404);
  });

  test("a token restricted to another project gets 404", async () => {
    const t = await runsSetup();
    const other = (await t.api("POST", "/projects", { name: "Other" })).body;
    const restricted = t.token(t.agent("other-bot").id, { projects: [other.id] });
    const res = await restricted.request("GET", `/assets/${t.anchor.id}/runs`);
    expect([res.status, res.body.error.code]).toEqual([404, "not_found"]);
    expect(JSON.stringify(res.body)).not.toContain(t.set.id);
  });
});
