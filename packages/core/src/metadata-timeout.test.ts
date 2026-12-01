// The time limit of extraction (METADATA_TIMEOUT_MS): sharp or glTF-Transform hangs; the result is a warning, not an error.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { createAsset, createProject, createVersion, openDb, registerBlob } from "./db/index.ts";
import { PREVIEW_GLB_KIND } from "./index.ts";
import { applyAutoMetadata, METADATA_TIMEOUT_MS } from "./metadata.ts";
import { type BlobStore, createLocalBlobStore } from "./storage.ts";

// Only in this file: sharp never finishes reading images, and glTF-Transform does not get past a `.glb`.
vi.mock("sharp", () => ({ default: () => ({ metadata: () => new Promise(() => {}) }) }));
vi.mock("@gltf-transform/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@gltf-transform/core")>()),
  NodeIO: class {
    readBinary = () => new Promise(() => {});
  },
}));

afterEach(() => {
  vi.useRealTimers();
});

// Own test timeout: otherwise the default timeout (5 s) cuts off the `waitFor` below (10 s).
test("if extraction hangs, a warning is there after the time limit", {
  timeout: 20_000,
}, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "kiste-meta-timeout-"));
  const db = openDb(dataDir);
  const blobs = createLocalBlobStore(join(dataDir, "blobs"));
  const png = readFileSync(new URL("../test/fixtures/comfyui.png", import.meta.url));
  const { sha256, size } = await blobs.put(Readable.from([png]));
  registerBlob(db, { sha256, size, mime: "image/png" });
  const project = createProject(db, { name: "P" });
  const asset = createAsset(db, { project: project.id, name: "A" });
  const version = createVersion(db, {
    assetId: asset.id,
    files: [{ path: "a.png", sha256, role: "main" }],
  });

  // Only the timers, not streams and file access: time is advanced only once the time limit is running.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const result = applyAutoMetadata(db, blobs, version.id);
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1), { timeout: 10_000 });
  await vi.advanceTimersByTimeAsync(METADATA_TIMEOUT_MS);

  expect((await result).metadata.auto).toEqual({
    warnings: [{ code: "metadata_timeout", params: { seconds: METADATA_TIMEOUT_MS / 1000 } }],
  });
});

test("if extracting the preview hangs, the warning is about the preview, not the main file", {
  timeout: 20_000,
}, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "kiste-meta-timeout-"));
  const db = openDb(dataDir);
  const blobs = createLocalBlobStore(join(dataDir, "blobs"));
  const glb = readFileSync(new URL("../test/fixtures/box.glb", import.meta.url));
  const { sha256, size } = await blobs.put(Readable.from([glb]));
  registerBlob(db, { sha256, size, mime: "model/gltf-binary" });
  const blend = await blobs.put(Readable.from(["BLENDER-v400 placeholder"]));
  registerBlob(db, { ...blend, mime: "application/x-blender" });
  const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "A" });
  const version = createVersion(db, {
    assetId: asset.id,
    files: [{ path: "ship.blend", sha256: blend.sha256, role: "main" }],
    renditions: [{ kind: PREVIEW_GLB_KIND, sha256 }],
  });

  // The `.blend` is not read; only the preview's timer runs.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const result = applyAutoMetadata(db, blobs, version.id);
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1), { timeout: 10_000 });
  await vi.advanceTimersByTimeAsync(METADATA_TIMEOUT_MS);

  expect((await result).metadata.auto).toEqual({
    warnings: [{ code: "preview_timeout", params: { seconds: METADATA_TIMEOUT_MS / 1000 } }],
  });
});

test("if an OBJ stream hangs, a warning is there after the time limit, and the reader stops", {
  timeout: 20_000,
}, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "kiste-meta-timeout-"));
  const db = openDb(dataDir);
  const local = createLocalBlobStore(join(dataDir, "blobs"));
  // A stream that delivers one chunk and then nothing more: like a storage that hangs.
  let stream: Readable | undefined;
  const blobs: BlobStore = {
    ...local,
    get: async () => {
      stream = new Readable({ read() {} });
      stream.push("v 0 0 0\nv 1 0 0\n");
      return stream;
    },
  };
  const { sha256, size } = await local.put(Readable.from(["v 0 0 0\n"]));
  registerBlob(db, { sha256, size, mime: "model/obj" });
  const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "A" });
  const version = createVersion(db, {
    assetId: asset.id,
    files: [{ path: "mini.obj", sha256, role: "main" }],
  });

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const result = applyAutoMetadata(db, blobs, version.id);
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1), { timeout: 10_000 });
  await vi.advanceTimersByTimeAsync(METADATA_TIMEOUT_MS);

  expect((await result).metadata.auto).toEqual({
    warnings: [{ code: "metadata_timeout", params: { seconds: METADATA_TIMEOUT_MS / 1000 } }],
  });
  // If something still arrives afterwards, nobody reads it: the reader aborts and releases the stream.
  stream?.push("v 2 0 0\n");
  await vi.waitFor(() => expect(stream?.destroyed).toBe(true));
});
