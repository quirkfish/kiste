import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

const comfyPng = new Uint8Array(
  readFileSync(new URL("../../../../packages/core/test/fixtures/comfyui.png", import.meta.url)),
);
const names = (body: { items: { name: string }[] }) => body.items.map((a) => a.name);

async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  await t.api("POST", "/projects", { name: "Other" });
  const png = await t.upload(comfyPng, "image/png");
  const txt = await t.upload("note", "text/plain");
  const create = async (project: string, name: string, sha: string, tags: string[]) => {
    const { body } = await t.api("POST", "/assets", {
      project,
      name,
      version: { files: [{ path: "file", sha256: sha, role: "main" }] },
    });
    await t.api("PUT", `/assets/${body.id}/tags`, { tags });
    return body;
  };
  const keel = await create("moonbase", "Keel", png, ["Style/LowPoly", "ship"]);
  const noteAsset = await create("moonbase", "Note", txt, ["style/realistic"]);
  const foreign = await create("other", "Foreign Image", png, ["style"]);
  await t.drain(); // metadata jobs deliver the prompt
  return { ...t, keel, noteAsset, foreign };
}

describe("Tags", () => {
  test("PUT normalizes, GET /tags suggests with counts", async () => {
    const { api, keel } = await setup();
    expect((await api("GET", `/assets/${keel.id}`)).body.tags).toEqual(["ship", "style/lowpoly"]);
    expect((await api("GET", "/tags?prefix=style")).body.items).toEqual([
      { name: "style", count: 1 },
      { name: "style/lowpoly", count: 1 },
      { name: "style/realistic", count: 1 },
    ]);
    expect((await api("PUT", `/assets/${keel.id}/tags`, { tags: ["a b?"] })).status).toBe(422);
  });
});

describe("GET /search", () => {
  test("a word from the ComfyUI prompt finds the asset, with highlighting", async () => {
    const { api } = await setup();
    const { body } = await api("GET", "/search?q=spaceship&project=moonbase");
    expect(names(body)).toEqual(["Keel"]);
    expect(body.items[0].highlights.prompt).toContain("<mark>spaceship</mark>");
    expect(body.items[0]).toMatchObject({
      ref: "moonbase/keel",
      tags: ["ship", "style/lowpoly"],
    });
  });

  test("hits name the thumbnail of the current version, which can be loaded", async () => {
    const { api, app, keel } = await setup();
    const { body } = await api("GET", "/search?sort=name");
    const hit = (name: string) => body.items.find((a: { name: string }) => a.name === name);

    expect(hit("Note").thumbnailSha256).toBeNull(); // text: no thumbnail
    const sha = hit("Keel").thumbnailSha256;
    const renditions = (await api("GET", `/assets/${keel.id}/versions/1/renditions`)).body;
    expect(sha).toBe(renditions.items.find((r: { kind: string }) => r.kind === "thumb-256").sha256);
    const blob = await app.request(`/api/v1/blobs/${sha}`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(blob.headers.get("content-type")).toBe("image/webp");
  });

  test("combined filters: tag hierarchy, type, status, project, time range, sort order", async () => {
    const { api, noteAsset } = await setup();
    const search = async (query: string) => names((await api("GET", `/search?${query}`)).body);

    expect(await search("tag=style&sort=name")).toEqual(["Foreign Image", "Keel", "Note"]);
    expect(await search("tag=style&type=image&sort=name")).toEqual(["Foreign Image", "Keel"]);
    expect(await search("tag=style&type=image&project=moonbase")).toEqual(["Keel"]);
    expect(await search("q=orange&tag=style/lowpoly")).toEqual(["Keel"]);

    await api("POST", `/assets/${noteAsset.id}/versions/1/status`, { status: "approved" });
    expect(await search("status=approved")).toEqual(["Note"]);
    expect(await search("tag=style&status=draft&sort=name")).toEqual(["Foreign Image", "Keel"]);

    const today = new Date().toISOString().slice(0, 10);
    expect(await search(`from=${today}&to=${today}&sort=name`)).toEqual([
      "Foreign Image",
      "Keel",
      "Note",
    ]);
    expect(await search("to=2000-01-01")).toEqual([]);
  });

  test("match=any finds partial hits and names which words matched in which field", async () => {
    const { api } = await setup();
    // Default and `all`: all words must occur, no asset is called both "Keel" and "Note".
    expect(names((await api("GET", "/search?q=keel+note")).body)).toEqual([]);
    expect(names((await api("GET", "/search?q=keel+note&match=all")).body)).toEqual([]);
    const { body } = await api("GET", "/search?q=keel+note&match=any&sort=name");
    expect(names(body)).toEqual(["Keel", "Note"]);
    expect(
      body.items.map((a: { name: string; matchedTerms: unknown }) => [a.name, a.matchedTerms]),
    ).toEqual([
      ["Keel", { name: ["keel"] }],
      ["Note", { name: ["note"] }],
    ]);
    // The response names the fields without `match=any` too.
    expect((await api("GET", "/search?q=spaceship")).body.items[0].matchedTerms).toEqual({
      prompt: ["spaceship"],
    });
    expect((await api("GET", "/search")).body.items[0].matchedTerms).toBeUndefined();
  });

  test("sort=approved: approved first, rejected last, paging with a cursor", async () => {
    const { api, keel, noteAsset } = await setup();
    await api("POST", `/assets/${noteAsset.id}/versions/1/status`, { status: "approved" });
    await api("POST", `/assets/${keel.id}/versions/1/status`, { status: "rejected" });
    const expected = ["Note", "Foreign Image", "Keel"];
    expect(names((await api("GET", "/search?sort=approved")).body)).toEqual(expected);
    // With a search word too: all three carry a tag "style…", the rank decides.
    expect(names((await api("GET", "/search?q=style&sort=approved")).body)).toEqual(expected);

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

  test("kind=any lists assets and sets together, without kind it stays with assets", async () => {
    const { api } = await setup();
    const set = await api("POST", "/projects/moonbase/candidate-sets", { name: "Keel-Run" });
    expect(set.status).toBe(201);
    expect(names((await api("GET", "/search?q=keel")).body)).toEqual(["Keel"]);
    const { body } = await api("GET", "/search?q=keel&kind=any&sort=name");
    expect(names(body)).toEqual(["Keel", "Keel-Run"]);
    expect(body.items.map((a: { kind: string }) => a.kind)).toEqual(["asset", "candidate_set"]);
    expect(names((await api("GET", "/search?q=keel&kind=any&status=draft")).body)).toEqual([
      "Keel",
    ]);
  });

  test("hits name the creator and, for sets, the counters of GET /candidate-sets/{id}", async () => {
    const t = testApp();
    await t.api("POST", "/projects", { name: "Moonbase" });
    const bot = t.token(t.agent("comfy-bot").id);
    const robin = t.user("robin", { projects: { moonbase: "editor" } });
    const sha256 = await t.upload("png", "image/png");
    const files = [{ path: "anchor.png", sha256, role: "main" }];
    const asset = (name: string) => ({ project: "moonbase", name, version: { files } });
    expect((await bot.request("POST", "/assets", asset("Anchor Agent"))).status).toBe(201);
    expect((await robin.request("POST", "/assets", asset("Anchor human"))).status).toBe(201);
    // The admin token acts without a user.
    expect((await t.api("POST", "/assets", asset("Anchor Token"))).status).toBe(201);
    const set = await bot.request("POST", "/projects/moonbase/candidate-sets", {
      name: "Anchor-Run",
    });
    const added = await bot.request("POST", `/candidate-sets/${set.body.id}/candidates`, {
      candidates: [1, 2, 3].map((seed) => ({ files, provenance: { seed } })),
    });
    expect(added.status).toBe(201);
    const [first] = added.body.items as { id: string }[];
    // Robin keeps #1 as an asset of its own: `counts.kept` counts it.
    const kept = await robin.request("POST", `/candidate-sets/${set.body.id}/promote`, {
      ids: [first?.id],
      target: { kind: "new-asset", name: "Kept" },
    });
    expect(kept.status).toBe(201);
    await t.api("POST", "/projects/moonbase/candidate-sets", { name: "Leerer Run" });
    // The agent's favorite is the pick (ADR 0020): the hit names it.
    expect(
      (await bot.request("PUT", `/candidate-sets/${set.body.id}/favorite`, { number: 3 })).status,
    ).toBe(200);

    const { status, body } = await robin.request("GET", "/search?kind=any&sort=name");
    expect(status).toBe(200);
    const hit = (name: string) => body.items.find((a: { name: string }) => a.name === name);
    expect(hit("Anchor Agent")).toMatchObject({
      creator: { handle: "comfy-bot", kind: "agent" },
      counts: null,
      pick: null,
    });
    expect(hit("Anchor human")).toMatchObject({
      creator: { handle: "robin", kind: "human" },
      counts: null,
    });
    expect(hit("Anchor Token")).toMatchObject({ creator: null, counts: null });
    // A set carries creator and counters like its detail; without candidates there are counters but no creator.
    expect(hit("Anchor-Run")).toMatchObject({
      creator: { handle: "comfy-bot", kind: "agent" },
      counts: { total: 3, kept: 1 },
      pick: 3,
      decision: null,
    });
    expect(hit("Leerer Run")).toMatchObject({
      creator: null,
      counts: { total: 0, kept: 0 },
      pick: null,
      decision: null,
    });
    expect(hit("Anchor Agent")).toMatchObject({ decision: null });

    // "None fits": the pick stays stored, its version is rejected; the hit says so with the kind.
    expect(
      (
        await robin.request("PUT", `/candidate-sets/${set.body.id}/decision`, {
          kind: "none",
          reasons: ["style"],
        })
      ).status,
    ).toBe(200);
    const after = await robin.request("GET", "/search?kind=any&sort=name");
    expect(after.body.items.find((a: { name: string }) => a.name === "Anchor-Run")).toMatchObject({
      pick: 3,
      decision: "none",
    });
    for (const found of after.body.items.filter(
      (a: { kind: string }) => a.kind === "candidate_set",
    )) {
      const detail = await robin.request("GET", `/candidate-sets/${found.id}`);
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

  test("sort=version: by the upload of the current version, which the hits carry; paging with a cursor", async () => {
    const { api } = await setup();
    const find = async (name: string) =>
      (await api("GET", "/search?kind=any&limit=200")).body.items.find(
        (hit: { name: string }) => hit.name === name,
      );
    const keel = await find("Keel");
    const [version] = (await api("GET", `/assets/${keel.id}/versions`)).body.items;
    expect(keel.currentVersionCreatedAt).toBe(version.createdAt);

    const all = (await api("GET", "/search?kind=any&sort=version")).body.items;
    const times = all.map(
      (hit: { currentVersionCreatedAt: string | null; createdAt: string }) =>
        hit.currentVersionCreatedAt ?? hit.createdAt,
    );
    expect(times).toEqual([...times].sort().reverse());
    const seen: string[] = [];
    let cursor = "";
    do {
      const { body } = await api("GET", `/search?kind=any&sort=version&limit=2${cursor}`);
      seen.push(...names(body));
      cursor = body.nextCursor ? `&cursor=${body.nextCursor}` : "";
    } while (cursor);
    expect(seen).toEqual(names({ items: all }));
  });

  test("paging with a cursor, errors on invalid values", async () => {
    const { api } = await setup();
    const first = await api("GET", "/search?sort=name&limit=2");
    expect(names(first.body)).toEqual(["Foreign Image", "Keel"]);
    const second = await api("GET", `/search?sort=name&limit=2&cursor=${first.body.nextCursor}`);
    expect(names(second.body)).toEqual(["Note"]);
    expect(second.body.nextCursor).toBeUndefined();

    expect((await api("GET", "/search?sort=relevance")).status).toBe(422);
    expect((await api("GET", "/search?cursor=broken")).status).toBe(422);
    expect((await api("GET", "/search?project=nope")).status).toBe(404);
    expect((await api("GET", "/search?from=yesterday")).status).toBe(400);
    expect((await api("GET", "/search?match=maybe")).status).toBe(400);
    expect((await api("GET", "/search?kind=everything")).status).toBe(400);
    expect((await api("GET", "/search?sort=best")).status).toBe(400);
  });
});
