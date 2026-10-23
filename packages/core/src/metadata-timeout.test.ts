// Das Zeitlimit des Auslesens (METADATA_TIMEOUT_MS): sharp oder glTF-Transform hängt, das Ergebnis ist ein Hinweis, kein Fehler.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { createAsset, createProject, createVersion, openDb, registerBlob } from "./db/index.ts";
import { PREVIEW_GLB_KIND } from "./index.ts";
import { applyAutoMetadata, METADATA_TIMEOUT_MS } from "./metadata.ts";
import { type BlobStore, createLocalBlobStore } from "./storage.ts";

// Nur in dieser Datei: sharp liest Bilder nie zu Ende, und glTF-Transform kommt nicht über eine `.glb` hinweg.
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

// Eigenes Test-Timeout: Sonst schneidet das Standard-Timeout (5 s) das `waitFor` unten (10 s) ab.
test("hängt das Auslesen, steht nach dem Zeitlimit ein Hinweis da", {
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

  // Nur die Zeitgeber, nicht Streams und Dateizugriffe: Erst wenn das Zeitlimit läuft, wird die Zeit vorgestellt.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const result = applyAutoMetadata(db, blobs, version.id);
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1), { timeout: 10_000 });
  await vi.advanceTimersByTimeAsync(METADATA_TIMEOUT_MS);

  expect((await result).metadata.auto).toEqual({
    warnings: [{ code: "metadata_timeout", params: { seconds: METADATA_TIMEOUT_MS / 1000 } }],
  });
});

test("hängt das Auslesen der Vorschau, steht ein Hinweis zur Vorschau da, nicht zur Hauptdatei", {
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

  // Die `.blend` wird nicht gelesen, es läuft nur der Zeitgeber der Vorschau.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const result = applyAutoMetadata(db, blobs, version.id);
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1), { timeout: 10_000 });
  await vi.advanceTimersByTimeAsync(METADATA_TIMEOUT_MS);

  expect((await result).metadata.auto).toEqual({
    warnings: [{ code: "preview_timeout", params: { seconds: METADATA_TIMEOUT_MS / 1000 } }],
  });
});

test("hängt der Strom eines OBJ, steht nach dem Zeitlimit ein Hinweis da, und der Leser hört auf", {
  timeout: 20_000,
}, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "kiste-meta-timeout-"));
  const db = openDb(dataDir);
  const local = createLocalBlobStore(join(dataDir, "blobs"));
  // Ein Strom, der ein Stück liefert und dann nichts mehr: wie ein Speicher, der hängt.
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
  // Kommt danach doch noch etwas, liest es niemand mehr: Der Leser bricht ab und gibt den Strom frei.
  stream?.push("v 2 0 0\n");
  await vi.waitFor(() => expect(stream?.destroyed).toBe(true));
});
