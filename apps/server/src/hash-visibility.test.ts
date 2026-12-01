// Hash visibility (ADR 0008, ADR 0016): `GET /blobs/{sha256}` checks no project, only the floor rule. That only holds
// if one knows a SHA-256 exclusively from responses one was allowed to see. This test proves that for every reading
// route of the scope table: a viewer of A gets no blob in any response that only B has. The routes come from
// `ROUTE_ACCESS`; a new reading route is included automatically.
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { pathObject } from "./access.ts";
import { ROUTE_ACCESS } from "./scopes.ts";
import { requestFor, TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "./testing.ts";

/** A PNG in its own color, so every image (and its thumbnail) is a blob of its own. */
const png = (r: number, g: number, b: number) =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer()
    .then((buffer) => new Uint8Array(buffer));

const blobHashes = (t: ReturnType<typeof testApp>) =>
  new Set(
    (t.db.$client.prepare("SELECT sha256 FROM blobs").all() as { sha256: string }[]).map(
      (row) => row.sha256,
    ),
  );

/**
 * Content in a project: an asset with an image (file `a.txt` like the placeholder of `requestFor`, as PNG), status,
 * tag and comment, a second asset, a set with two candidates (the pick in the target, the other kept as an asset of
 * its own), a follow-up set with `derivedFrom`. `shade` colors the images differently per project.
 */
async function fill(t: ReturnType<typeof testApp>, slug: string, shade: number) {
  const image = async (i: number) => t.upload(await png(shade, i * 40, 255 - shade), "image/png");
  const asset = (
    await t.api("POST", "/assets", {
      project: slug,
      name: "Anchor",
      tags: ["rust"],
      version: { files: [{ path: "a.txt", sha256: await image(1), role: "main" }] },
    })
  ).body;
  await t.api("POST", `/assets/${asset.id}/versions`, {
    files: [{ path: "a.txt", sha256: await image(2), role: "main" }],
  });
  await t.api("POST", `/assets/${asset.id}/versions/1/status`, { status: "review" });
  const comment = (
    await t.api("POST", `/assets/${asset.id}/comments`, { body: "More rust", version: 1 })
  ).body;
  await t.api("POST", "/assets", {
    project: slug,
    name: "Cabin",
    version: { files: [{ path: "k.png", sha256: await image(3), role: "main" }] },
  });
  const set = (await t.api("POST", `/projects/${slug}/candidate-sets`, { name: "Run" })).body;
  const added = (
    await t.api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [
        { files: [{ path: "a.txt", sha256: await image(4), role: "main" }] },
        { files: [{ path: "c.png", sha256: await image(5), role: "main" }] },
      ],
    })
  ).body;
  // Keep #2 as an asset of its own, take #1: the pick becomes a version of the target (a new asset, ADR 0020).
  const kept = await t.api("POST", `/candidate-sets/${set.id}/promote`, {
    ids: [added.items[1].id],
    target: { kind: "new-asset", name: "Kept" },
  });
  const decided = await t.api("PUT", `/candidate-sets/${set.id}/decision`, {
    kind: "picked",
    number: 1,
    makeCurrent: true,
  });
  if (kept.status !== 201 || decided.status !== 200 || !decided.body.target) {
    throw new Error(`test data: keeping ${kept.status}, decision ${decided.status}`);
  }
  await t.api("POST", `/projects/${slug}/candidate-sets`, {
    name: "Folge",
    provenance: { derivedFrom: [{ ref: `${slug}/${set.slug}`, number: 1 }] },
  });
  await t.drain(); // metadata and thumbnails
  for (const [name, id] of Object.entries({ asset: asset.id, comment: comment.id, set: set.id })) {
    if (typeof id !== "string") throw new Error(`test data: ${name} not created`);
  }
  return {
    project: slug,
    asset: asset.id,
    assetRef: `${slug}/${asset.slug}`,
    candidate_set: set.id,
    setRef: `${slug}/${set.slug}`,
    comment: comment.id,
  };
}

describe("hash visibility", () => {
  test("no SHA-256 of a blob only present in B in any response to a viewer of A", async () => {
    const t = testApp();
    const a = (await t.api("POST", "/projects", { name: "A" })).body;
    await t.api("POST", "/projects", { name: "B" });
    const inA = await fill(t, a.slug, 10);
    const hashesOfA = blobHashes(t);
    const inB = await fill(t, "b", 200);
    const onlyB = [...blobHashes(t)].filter((sha) => !hashesOfA.has(sha));
    // Files and thumbnails of B: two versions, a second asset, two candidates, each with renditions.
    expect(onlyB.length).toBeGreaterThanOrEqual(10);

    const viewer = t.user("vera", { projects: { [a.id]: "viewer" } });
    const reading = [...ROUTE_ACCESS].filter(
      ([key, access]) =>
        key.startsWith("GET ") && typeof access === "object" && access.scopes.includes("read"),
    );
    expect(reading.length).toBeGreaterThan(20);

    /** All requests of a route: path routes with objects from A (assets also with the set), otherwise lists. */
    function requests(key: string, objects: typeof inA) {
      const access = ROUTE_ACCESS.get(key);
      if (typeof access !== "object") return [];
      if (access.project === "path") {
        const { kind } = pathObject(key.split(" ")[1] ?? "");
        const ids =
          kind === "asset" ? [objects.asset, objects.candidate_set] : [objects[kind] as string];
        return ids.map((id) => requestFor(key, id).path);
      }
      const { path } = requestFor(key);
      return [
        path,
        `${path}?kind=candidate_set`,
        `${path}?project=${objects.project}`,
        `${path}?ref=${encodeURIComponent(objects.assetRef)}`,
        `${path}?ref=${encodeURIComponent(objects.setRef)}`,
      ];
    }

    async function get(headers: Record<string, string>, path: string) {
      const res = await t.app.request(`/api/v1${path}`, { headers });
      const type = res.headers.get("content-type") ?? "";
      const body = type.includes("json") ? await res.text() : "";
      const seen = [body, res.headers.get("etag") ?? "", res.headers.get("location") ?? ""].join(
        "\n",
      );
      return { status: res.status, seen };
    }

    const asViewer = { Cookie: viewer.cookie, Origin: TEST_PUBLIC_URL };
    const leaks: string[] = [];
    let sawA = false;
    for (const [key] of reading) {
      for (const path of requests(key, inA)) {
        const { status, seen } = await get(asViewer, path);
        expect(status, `${key}: ${path}`).toBeLessThan(500);
        for (const sha of onlyB) if (seen.includes(sha)) leaks.push(`${path} nennt ${sha}`);
        if ([...hashesOfA].some((sha) => seen.includes(sha))) sawA = true;
      }
    }
    expect(leaks).toEqual([]);
    // Cross-checks: the viewer sees hashes from A, and the same requests with objects from B name hashes from B to the
    // admin token (so the test finds what it looks for).
    expect(sawA).toBe(true);
    let sawB = false;
    for (const [key] of reading) {
      for (const path of requests(key, inB)) {
        const { seen } = await get({ Authorization: `Bearer ${TEST_TOKEN}` }, path);
        if (onlyB.some((sha) => seen.includes(sha))) sawB = true;
      }
    }
    expect(sawB).toBe(true);
  });
});
