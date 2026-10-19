import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import {
  createAsset,
  createProject,
  createVersion,
  openDb,
  registerBlob,
  updateVersion,
} from "./db/index.ts";
import { applyAutoMetadata, extractMetadata, MAX_METADATA_BYTES, parseA1111 } from "./metadata.ts";
import { createLocalBlobStore } from "./storage.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url));

describe("extractMetadata", () => {
  test("ComfyUI-PNG: Bild, Prompt, Seed (64 Bit exakt), Modell, Steps, Sampler, Rohdaten", async () => {
    const meta = await extractMetadata(fixture("comfyui.png"), {
      mime: "image/png",
      path: "a.png",
    });
    expect(meta.image).toEqual({ width: 64, height: 48, format: "png", hasAlpha: true });
    expect(meta.generator).toEqual({
      tool: "comfyui",
      prompt: "lowpoly spaceship hull, orange paint, studio light",
      negativePrompt: "blurry, text, watermark",
      seed: "18446744073709551000",
      steps: 24,
      sampler: "dpmpp_2m",
      cfg: 7.5,
      model: "lowpolyMix_v2.safetensors",
    });
    expect(Object.keys(meta.raw ?? {})).toEqual(["prompt", "workflow"]);
    expect(JSON.parse(meta.raw?.workflow ?? "")).toEqual({ nodes: [{ id: 3, type: "KSampler" }] });
    expect(meta.warnings).toBeUndefined();
  });

  test("A1111-PNG: Prompt, Negativ-Prompt und Einstellungen", async () => {
    const meta = await extractMetadata(fixture("a1111.png"), { mime: "image/png", path: "a.png" });
    expect(meta.generator).toEqual({
      tool: "a1111",
      prompt: "a cozy cabin in the woods, snow, warm light",
      negativePrompt: "blurry, lowres",
      seed: 1234567890,
      steps: 28,
      sampler: "DPM++ 2M Karras",
      cfg: 6.5,
      model: "dreamshaper_8",
    });
  });

  test("A1111 ohne Negativ-Prompt und mehrzeiligem Prompt", () => {
    expect(parseA1111("Zeile 1\nZeile 2\nSteps: 5, Seed: 7")).toEqual({
      tool: "a1111",
      prompt: "Zeile 1\nZeile 2",
      seed: 7,
      steps: 5,
    });
  });

  test("GLB: Meshes, Dreiecke, Materialien, Bounding Box in Metern", async () => {
    const meta = await extractMetadata(fixture("box.glb"), {
      mime: "model/gltf-binary",
      path: "box.glb",
    });
    expect(meta.model).toEqual({
      meshes: 1,
      triangles: 12,
      materials: 1,
      textures: 0,
      animations: 0,
      boundingBox: { min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25], size: [2, 1, 0.5] },
    });
  });

  test("kaputte Dateien ergeben Hinweise als Codes statt Fehler, die Meldung der Bibliothek als `detail`", async () => {
    const png = await extractMetadata(fixture("broken.png"), { mime: "image/png", path: "a.png" });
    expect(png.warnings).toEqual([
      { code: "image_unreadable", params: { detail: expect.any(String) } },
    ]);
    const glb = await extractMetadata(Buffer.from("kein glb"), {
      mime: "model/gltf-binary",
      path: "a.glb",
    });
    expect(glb.warnings).toEqual([
      { code: "model_unreadable", params: { detail: expect.any(String) } },
    ]);
    // Kein Satz auf Deutsch: Den Text wählt die Web-UI je nach Sprache.
    expect(JSON.stringify([png.warnings, glb.warnings])).not.toMatch(/nicht lesbar/);
  });

  test("andere Dateien ergeben nichts", async () => {
    expect(
      await extractMetadata(Buffer.from("hallo"), { mime: "text/plain", path: "a.txt" }),
    ).toEqual({});
  });
});

describe("applyAutoMetadata", () => {
  test("schreibt nach metadata.auto, Nutzerwerte bleiben, PATCH behält auto", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kiste-meta-"));
    const db = openDb(dataDir);
    const blobs = createLocalBlobStore(join(dataDir, "blobs"));
    const { sha256, size } = await blobs.put(Readable.from([fixture("comfyui.png")]));
    registerBlob(db, { sha256, size, mime: "image/png" });
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.id, name: "A" });
    const created = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "a.png", sha256, role: "main" }],
      metadata: { stil: "lowpoly", auto: { generator: { tool: "comfyui", prompt: "vom Nutzer" } } },
    });

    const version = await applyAutoMetadata(db, blobs, created.id);
    const auto = version.metadata.auto as Record<string, { prompt?: string; width?: number }>;
    expect(version.metadata.stil).toBe("lowpoly");
    expect(auto.generator?.prompt).toBe("vom Nutzer");
    expect(auto.image?.width).toBe(64);

    const patched = updateVersion(db, asset.id, 1, { metadata: { stil: "realistisch" } });
    expect(patched.metadata).toMatchObject({ stil: "realistisch", auto: { image: { width: 64 } } });
  });

  test("zu große Datei: Hinweis als Code mit der Grenze", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "kiste-meta-"));
    const db = openDb(dataDir);
    const blobs = createLocalBlobStore(join(dataDir, "blobs"));
    // Nur die Zeile zählt: Die Datei wird gar nicht erst gelesen.
    registerBlob(db, { sha256: "f".repeat(64), size: MAX_METADATA_BYTES + 1, mime: "image/png" });
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.id, name: "A" });
    const created = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "a.png", sha256: "f".repeat(64), role: "main" }],
    });
    const version = await applyAutoMetadata(db, blobs, created.id);
    expect(version.metadata.auto).toEqual({
      warnings: [{ code: "file_too_large", params: { maxMb: 100 } }],
    });
  });
});
