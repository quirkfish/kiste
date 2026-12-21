import { createHash } from "node:crypto";
import { KisteNetworkError, KisteProtocolError } from "@quirkfish/kiste-api";
import { afterEach, expect, test, vi } from "vitest";
import { client } from "./api";
import { createResumeStore } from "./lib/resume-store";
import { assetName, createUploader, uploadMime } from "./lib/upload-file";
import type { Upload, UploadHooks, UploadTarget } from "./lib/upload-queue";
import { fakeServer, hit, project } from "./test-utils";

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

const MOON = project("moon-base", { name: "Moon Base" });
const HULL = hit("moon-base", "Hull", { currentVersion: 1 });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const file = (content: string, name: string, type = "") =>
  new File([content], name, { type, lastModified: 42 });
const PROJECT: UploadTarget = { kind: "asset", project: "moon-base" };
const hooks = (signal = new AbortController().signal) => {
  const progress: number[] = [];
  const value: UploadHooks = { signal, onProgress: (sent) => progress.push(sent) };
  return { hooks: value, progress };
};
const upload = (f: File, target: UploadTarget, key = "upload-1"): Upload => ({
  id: 1,
  key,
  file: f,
  target,
  status: "uploading",
  sent: 0,
});
const bodyOf = (calls: ReturnType<typeof fakeServer>, route: string) =>
  calls.find((c) => c.route === route)?.body;

// Small files go directly, large ones in chunks of 8 bytes; no waiting between retries.
const TUS = { directLimit: 10, chunkSize: 8, retryDelayMs: 0 };
const runner = (options = TUS, store = createResumeStore({ userId: "u1" })) =>
  createUploader({ client, store, options });

test("assetName: file name without extension", () => {
  expect(assetName("hull.glb")).toBe("hull");
  expect(assetName("hull.v2.glb")).toBe("hull.v2");
  expect(assetName("Anchor")).toBe("Anchor");
  expect(assetName(".gitignore")).toBe(".gitignore");
  expect(assetName(`${"x".repeat(300)}.png`)).toHaveLength(200);
});

test("new asset: upload the blob, then create the asset with version 1 from the file name", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const { hooks: h, progress } = hooks();

  const result = await runner()(upload(file("bytes", "Hull.final.png", "image/png"), PROJECT), h);

  expect(result).toEqual({
    assetId: "a-moon-base-hull-final",
    projectSlug: "moon-base",
    slug: "hull-final",
    version: 1,
  });
  // Small: one PUT, no tus requests; the file's type is sent as Content-Type.
  const put = calls.find((c) => c.route === "PUT /blobs");
  expect(put?.headers.get("content-type")).toBe("image/png");
  expect(calls.some((c) => c.route.includes("/uploads"))).toBe(false);
  expect(bodyOf(calls, "POST /assets")).toEqual({
    project: "moon-base",
    name: "Hull.final",
    // The declared type goes along: the blob may carry the type of an earlier upload of the same bytes.
    version: {
      files: [{ path: "Hull.final.png", sha256: sha("bytes"), role: "main", mime: "image/png" }],
    },
  });
  expect(progress).toEqual([0, 5]);
});

test("uploadMime: for audio without a browser type the type for the extension, otherwise the browser's", () => {
  expect(uploadMime(file("x", "Take 1.FLAC"))).toBe("audio/flac");
  expect(uploadMime(file("x", "take.wav", "application/octet-stream"))).toBe("audio/wav");
  expect(uploadMime(file("x", "take.opus"))).toBe("audio/ogg");
  // What the browser reports stays; so do other files without a type.
  expect(uploadMime(file("x", "take.flac", "audio/x-flac"))).toBeUndefined();
  expect(uploadMime(file("x", "notes.bin"))).toBeUndefined();
});

test("audio without a browser type is uploaded with the type for its extension, both direct and resumable", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  await runner()(upload(file("small", "take.flac"), PROJECT), hooks().hooks);
  expect(calls.find((c) => c.route === "PUT /blobs")?.headers.get("content-type")).toBe(
    "audio/flac",
  );
  await runner()(upload(file("0123456789abcdef", "loop.wav"), PROJECT, "upload-2"), hooks().hooks);
  const created = calls.find((c) => c.route === "POST /uploads");
  expect(created?.headers.get("upload-metadata")).toBe(`filetype ${btoa("audio/wav")}`);
});

test("new version: the file becomes the asset's main file, the note is trimmed, a blank note is dropped", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [HULL] });
  const target = (note?: string): UploadTarget => ({
    kind: "version",
    asset: { id: HULL.id, name: "Hull", slug: "hull", projectSlug: "moon-base" },
    note,
  });

  const first = await runner()(
    upload(file("v2", "hull-v2.png"), target("  with texture \n")),
    hooks().hooks,
  );
  const second = await runner()(upload(file("v3", "hull-v3.png"), target("   ")), hooks().hooks);

  expect([first.version, second.version]).toEqual([1, 2]);
  expect(first).toMatchObject({ assetId: HULL.id, slug: "hull", projectSlug: "moon-base" });
  const posts = calls.filter((c) => c.route === `POST /assets/${HULL.id}/versions`);
  expect(posts.map((c) => c.body)).toEqual([
    { files: [{ path: "hull-v2.png", sha256: sha("v2"), role: "main" }], note: "with texture" },
    { files: [{ path: "hull-v3.png", sha256: sha("v3"), role: "main" }] },
  ]);
  expect(calls.some((c) => c.route === "POST /assets")).toBe(false);
});

test("large file: resumable in chunks, progress per chunk", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const content = "0123456789abcdefghij"; // 20 bytes: 8 + 8 + 4
  const { hooks: h, progress } = hooks();

  await runner()(upload(file(content, "big.bin"), PROJECT), h);

  expect(calls.filter((c) => c.route.startsWith("PATCH")).length).toBe(3);
  expect(progress).toEqual([0, 8, 16, 20]);
  expect(bodyOf(calls, "POST /assets")).toMatchObject({
    version: { files: [{ sha256: sha(content) }] },
  });
});

/** After `after` accepted chunks the connection drops until `reconnect` is called. */
function interruptAfter(after: number) {
  const served = globalThis.fetch;
  const state = { down: false, patches: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (state.down) throw new TypeError("fetch failed");
      const response = await served(input, init);
      if (init?.method === "PATCH" && ++state.patches === after) state.down = true;
      return response;
    }),
  );
  return { reconnect: () => (state.down = false) };
}

const patchOffsets = (calls: ReturnType<typeof fakeServer>) =>
  calls.filter((c) => c.route.startsWith("PATCH")).map((c) => c.headers.get("upload-offset"));

test("after an interruption the next attempt resumes at the same offset", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const content = "0123456789abcdefghijklmnopqrstuvwxyz"; // 36 bytes: five chunks
  const connection = interruptAfter(2);
  const run = runner();
  const big = file(content, "big.bin");

  // First attempt: two chunks arrive, then the connection stays down longer than the retries last.
  await expect(run(upload(big, PROJECT), hooks().hooks)).rejects.toThrow(KisteNetworkError);
  expect(calls.filter((c) => c.route === "POST /assets")).toHaveLength(0);

  connection.reconnect();
  const { hooks: h, progress } = hooks();
  const result = await run(upload(big, PROJECT), h);

  // A single tus upload, offsets 0, 8, 16, 24, 32 without gaps: nothing was sent twice.
  expect(calls.filter((c) => c.route === "POST /uploads")).toHaveLength(1);
  expect(patchOffsets(calls)).toEqual(["0", "8", "16", "24", "32"]);
  expect(progress[0]).toBe(0);
  expect(progress.at(-1)).toBe(36);
  // The result is the complete file, not a mix.
  expect(result.version).toBe(1);
  expect(bodyOf(calls, "POST /assets")).toMatchObject({
    version: { files: [{ sha256: sha(content) }] },
  });
});

test("after a page reload the re-selected file resumes the upload", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const content = "0123456789abcdefghijklmnopqrstuvwxyz";
  const connection = interruptAfter(2);
  await expect(runner()(upload(file(content, "big.bin"), PROJECT), hooks().hooks)).rejects.toThrow(
    KisteNetworkError,
  );
  expect(localStorage.length).toBe(1);

  // "Reloaded": new runner, new store, new File object with the same content, name and date.
  connection.reconnect();
  const result = await runner()(upload(file(content, "big.bin"), PROJECT), hooks().hooks);

  expect(result.version).toBe(1);
  expect(calls.filter((c) => c.route === "POST /uploads")).toHaveLength(1);
  expect(patchOffsets(calls)).toEqual(["0", "8", "16", "24", "32"]);
  // After completion nothing is remembered.
  expect(localStorage.length).toBe(0);
});

test("cancelling keeps the progress until `discard` drops it on the server and forgets it", async () => {
  const calls = fakeServer({
    loggedIn: true,
    projects: [MOON],
    assets: [],
    uploadsBlocked: new Promise(() => {}), // the first chunk hangs
  });
  const controller = new AbortController();
  const run = runner();
  const big = upload(file("0123456789abcdefghij", "big.bin"), PROJECT);
  const running = run(big, hooks(controller.signal).hooks);
  const rejected = expect(running).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(localStorage.length).toBe(1));

  controller.abort();
  await rejected;
  // The run itself discards nothing: the queue does that with `discard` once the run has ended.
  expect(calls.map((c) => c.route)).not.toContain("DELETE /uploads/u1");
  expect(localStorage.length).toBe(1);

  await run.discard(big);
  expect(calls.map((c) => c.route)).toContain("DELETE /uploads/u1");
  expect(localStorage.length).toBe(0);
  expect(calls.some((c) => c.route === "POST /assets")).toBe(false);
});

test("discard of a failed upload: drops it on the server and locally; without progress and for small files it does nothing", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const content = "0123456789abcdefghijklmnopqrstuvwxyz";
  interruptAfter(2);
  const run = runner();
  const big = upload(file(content, "big.bin"), PROJECT);
  await expect(run(big, hooks().hooks)).rejects.toThrow(KisteNetworkError);
  expect(localStorage.length).toBe(1);

  vi.unstubAllGlobals();
  const after = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  await run.discard(big);
  expect(after.map((c) => c.route)).toEqual(["DELETE /uploads/u1"]);
  expect(localStorage.length).toBe(0);

  // Already discarded, and a small file never has progress: no request.
  await run.discard(big);
  await run.discard(upload(file("small", "a.png"), PROJECT));
  expect(after).toHaveLength(1);
  expect(calls.filter((c) => c.route === "POST /uploads")).toHaveLength(1);
});

test("if only creating the asset fails, the next attempt does not send the file again", async () => {
  const failing = ["POST /assets"];
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [], failing });
  const run = runner();
  const image = file("bytes", "hull.png", "image/png");

  await expect(run(upload(image, PROJECT), hooks().hooks)).rejects.toThrow();
  failing.length = 0;
  const result = await run(upload(image, PROJECT), hooks().hooks);

  expect(result.version).toBe(1);
  expect(calls.filter((c) => c.route === "PUT /blobs")).toHaveLength(1);
  expect(calls.filter((c) => c.route === "POST /assets")).toHaveLength(2);
});

test("creating carries the upload's Idempotency-Key, the same one on every attempt", async () => {
  const failing = ["POST /assets"];
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [HULL], failing });
  const run = runner();
  const image = file("bytes", "hull.png", "image/png");

  await expect(run(upload(image, PROJECT, "upload-7"), hooks().hooks)).rejects.toThrow();
  failing.length = 0;
  await run(upload(image, PROJECT, "upload-7"), hooks().hooks);
  const version: UploadTarget = {
    kind: "version",
    asset: { id: HULL.id, name: "Hull", slug: "hull", projectSlug: "moon-base" },
  };
  await run(upload(image, version, "upload-8"), hooks().hooks);

  const keys = calls
    .filter((c) => c.route.startsWith("POST /assets"))
    .map((c) => [c.route.replace(HULL.id, "{id}"), c.headers.get("idempotency-key")]);
  expect(keys).toEqual([
    ["POST /assets", "upload-7"],
    ["POST /assets", "upload-7"],
    ["POST /assets/{id}/versions", "upload-8"],
  ]);
});

test("a protocol error while resuming forgets the progress: the next attempt starts over", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const served = globalThis.fetch;
  let broken = true;
  // The server confirms the last chunk without a hash (the response got half lost).
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await served(input, init);
      if (!broken || res.headers.get("kiste-blob-sha256") === null) return res;
      const headers = new Headers(res.headers);
      headers.delete("kiste-blob-sha256");
      return new Response(null, { status: res.status, headers });
    }),
  );
  const run = runner();
  const big = file("0123456789abcdefghij", "big.bin");
  await expect(run(upload(big, PROJECT), hooks().hooks)).rejects.toThrow(KisteProtocolError);
  expect(localStorage.length).toBe(0);

  broken = false;
  await run(upload(big, PROJECT), hooks().hooks);
  expect(calls.filter((c) => c.route === "POST /uploads")).toHaveLength(2);
});

test("another file with the same name does not resume the first one's upload", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const connection = interruptAfter(1);
  const run = runner();
  await expect(
    run(upload(file("AAAAAAAAAAAAAAAAAAAA", "big.bin"), PROJECT), hooks().hooks),
  ).rejects.toThrow(KisteNetworkError);
  connection.reconnect();

  // Same name, same size, same modification time, but different content.
  const result = await run(upload(file("BBBBBBBBBBBBBBBBBBBB", "big.bin"), PROJECT), hooks().hooks);

  expect(calls.filter((c) => c.route === "POST /uploads")).toHaveLength(2);
  expect(result.version).toBe(1);
  expect(bodyOf(calls, "POST /assets")).toMatchObject({
    version: { files: [{ sha256: sha("BBBBBBBBBBBBBBBBBBBB") }] },
  });
});
