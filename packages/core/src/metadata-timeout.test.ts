// Das Zeitlimit des Auslesens (METADATA_TIMEOUT_MS): sharp hängt, das Ergebnis ist ein Hinweis, kein Fehler.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { createAsset, createProject, createVersion, openDb, registerBlob } from "./db/index.ts";
import { applyAutoMetadata, METADATA_TIMEOUT_MS } from "./metadata.ts";
import { createLocalBlobStore } from "./storage.ts";

// Nur in dieser Datei: sharp liest Bilder nie zu Ende.
vi.mock("sharp", () => ({ default: () => ({ metadata: () => new Promise(() => {}) }) }));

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
