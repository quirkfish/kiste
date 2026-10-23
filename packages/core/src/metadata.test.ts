import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Document, NodeIO } from "@gltf-transform/core";
import { describe, expect, test } from "vitest";
import {
  createAsset,
  createProject,
  createVersion,
  openDb,
  registerBlob,
  updateVersion,
} from "./db/index.ts";
import { PREVIEW_GLB_KIND } from "./index.ts";
import { applyAutoMetadata, extractMetadata, MAX_METADATA_BYTES, parseA1111 } from "./metadata.ts";
import { type BlobStore, createLocalBlobStore } from "./storage.ts";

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

  test("GLB mit Kollisionsform (`…-convcolonly`): Kennzahlen nur des sichtbaren Teils, `hiddenNodes` zählt sie", async () => {
    // collision.glb: box.glb und darüber `Rumpf-convcolonly`, ein eigenes Mesh, um 10 % größer.
    const meta = await extractMetadata(fixture("collision.glb"), {
      mime: "model/gltf-binary",
      path: "drohne.glb",
    });
    expect(meta.model).toEqual({
      meshes: 1,
      triangles: 12,
      materials: 1,
      textures: 0,
      animations: 0,
      boundingBox: { min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25], size: [2, 1, 0.5] },
      hiddenNodes: 1,
    });
  });

  test("ein Zyklus im Knotengraph (aus einer hochgeladenen Datei) macht die Datei unlesbar, statt die Auswertung hängen zu lassen", async () => {
    const triangle = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
    // `A` in der Szene; `B` → `C-colonly` → `B` ist ein Zyklus, wie ihn glTF verbietet.
    const cyclic = (nodes: object[]) =>
      Buffer.from(
        JSON.stringify({
          asset: { version: "2.0" },
          scene: 0,
          scenes: [{ nodes: [0] }],
          nodes,
          meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
          accessors: [
            {
              bufferView: 0,
              componentType: 5126,
              count: 3,
              type: "VEC3",
              min: [0, 0, 0],
              max: [1, 1, 0],
            },
          ],
          bufferViews: [{ buffer: 0, byteLength: 36 }],
          buffers: [
            {
              byteLength: 36,
              uri: `data:application/octet-stream;base64,${triangle.toString("base64")}`,
            },
          ],
        }),
      );
    const nodes = [
      { name: "A", mesh: 0, children: [1] },
      { name: "B", mesh: 0, children: [2] },
      { name: "C-colonly", mesh: 0, children: [1] },
    ];
    // glTF-Transform lehnt den Zyklus beim Lesen nicht ab: `B` und `C-colonly` sind einander Eltern.
    const doc = await new NodeIO().readJSON({
      json: JSON.parse(cyclic(nodes).toString("utf8")),
      resources: {},
    });
    const [, b, c] = doc.getRoot().listNodes();
    expect(b?.getParentNode()).toBe(c);
    expect(c?.getParentNode()).toBe(b);

    // Auch ein Zyklus ohne Kollisionsknoten.
    const plain = [
      { name: "A", mesh: 0 },
      { name: "B", children: [2] },
      { name: "C", children: [1] },
    ];
    for (const graph of [nodes, plain]) {
      const start = performance.now();
      const meta = await extractMetadata(cyclic(graph), {
        mime: "model/gltf+json",
        path: "a.gltf",
      });
      expect(performance.now() - start).toBeLessThan(1000);
      expect(meta.model).toBeUndefined();
      expect(meta.warnings).toEqual([
        { code: "model_unreadable", params: { detail: expect.stringContaining("cycle") } },
      ]);
    }
  });

  test("ausgeblendete Knoten samt Kindern; ein Mesh, das auch ein sichtbarer Knoten nutzt, zählt", async () => {
    const doc = new Document();
    const buffer = doc.createBuffer();
    const triangle = (name: string, positions: number[]) =>
      doc
        .createMesh(name)
        .addPrimitive(
          doc
            .createPrimitive()
            .setAttribute(
              "POSITION",
              doc
                .createAccessor()
                .setType("VEC3")
                .setArray(new Float32Array(positions))
                .setBuffer(buffer),
            ),
        );
    const visible = triangle("Sichtbar", [0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const shared = triangle("Geteilt", [0, 0, 0, 1, 0, 0, 0, 2, 0]);
    const far = triangle("Weit", [0, 0, 0, 50, 0, 0, 0, 50, 0]);
    doc
      .createScene()
      .addChild(doc.createNode("Body").setMesh(visible))
      .addChild(doc.createNode("Body.001").setMesh(shared))
      .addChild(
        // Kollision mit Kindern (zählt als ein Knoten), eines nutzt dasselbe Mesh wie `Body.001`.
        doc
          .createNode("UCX_Body_01")
          .setMesh(far)
          .addChild(doc.createNode("Kind").setMesh(far))
          .addChild(doc.createNode("Body-colonly").setMesh(shared)),
      )
      .addChild(doc.createNode("Nav-navmesh").setMesh(far));
    const data = Buffer.from(await new NodeIO().writeBinary(doc));
    const meta = await extractMetadata(data, { mime: "model/gltf-binary", path: "a.glb" });
    expect(meta.model).toMatchObject({
      meshes: 2,
      triangles: 2,
      boundingBox: { min: [0, 0, 0], max: [1, 2, 0] },
      hiddenNodes: 2,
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

describe("applyAutoMetadata: 3D-Vorschau `preview-glb`", () => {
  const BLEND = "BLENDER-v400 placeholder";

  function setup() {
    const dataDir = mkdtempSync(join(tmpdir(), "kiste-meta-"));
    const db = openDb(dataDir);
    const local = createLocalBlobStore(join(dataDir, "blobs"));
    /** Welche Dateien der Job aus dem Speicher geholt hat. */
    const reads: string[] = [];
    const blobs: BlobStore = {
      ...local,
      get: (sha256) => {
        reads.push(sha256);
        return local.get(sha256);
      },
    };
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.id, name: "A" });
    /** Legt eine Datei in den Speicher und registriert sie; `mime` so, wie der Uploader ihn nannte. */
    const store = async (data: Buffer | string, mime: string) => {
      const { sha256, size } = await blobs.put(Readable.from([Buffer.from(data)]));
      registerBlob(db, { sha256, size, mime });
      return sha256;
    };
    /** Eine Version mit Hauptdatei `path` und, wenn angegeben, der Rendition `preview-glb`. */
    const version = (path: string, main: string, preview?: string) =>
      createVersion(db, {
        assetId: asset.id,
        files: [{ path, sha256: main, role: "main" }],
        renditions: preview ? [{ kind: PREVIEW_GLB_KIND, sha256: preview }] : undefined,
      });
    return { db, blobs, reads, store, version };
  }

  test(".blend mit Vorschau: Dreiecke und Bounding Box kommen aus der Vorschau, `source` nennt sie", async () => {
    const { db, blobs, store, version } = setup();
    const blend = await store(BLEND, "application/x-blender");
    const preview = await store(fixture("box.glb"), "model/gltf-binary");
    const created = version("ship.blend", blend, preview);

    const auto = (await applyAutoMetadata(db, blobs, created.id)).metadata.auto;
    expect(auto).toEqual({
      model: {
        meshes: 1,
        triangles: 12,
        materials: 1,
        textures: 0,
        animations: 0,
        boundingBox: { min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25], size: [2, 1, 0.5] },
        source: "preview-glb",
      },
    });
  });

  test("glTF als Hauptdatei: alles wie bisher, die Vorschau wird nicht gelesen und es gibt kein `source`", async () => {
    const { db, blobs, store, version } = setup();
    const main = await store(fixture("box.glb"), "model/gltf-binary");
    // Eine Vorschau, die sich nicht lesen ließe: Würde sie gelesen, stünde ein Hinweis da.
    const preview = await store("kein glb", "model/gltf-binary");
    const created = version("box.glb", main, preview);

    const auto = (await applyAutoMetadata(db, blobs, created.id)).metadata.auto;
    expect(auto).toMatchObject({ model: { triangles: 12 } });
    expect(auto).not.toHaveProperty("model.source");
    expect(auto).not.toHaveProperty("warnings");
  });

  test("auch bei `application/octet-stream` und Endung `.glb` gilt die Hauptdatei als glTF", async () => {
    const { db, blobs, store, version } = setup();
    const main = await store(fixture("box.glb"), "application/octet-stream");
    const preview = await store(fixture("box.glb"), "model/gltf-binary");
    const created = version("box.glb", main, preview);
    const auto = (await applyAutoMetadata(db, blobs, created.id)).metadata.auto;
    expect(auto).not.toHaveProperty("model.source");
  });

  test(".blend ohne Vorschau oder mit anderer Rendition: nichts wird geschrieben", async () => {
    const { db, blobs, store, version } = setup();
    const blend = await store(BLEND, "application/x-blender");
    const other = await store(fixture("box.glb"), "model/gltf-binary");
    const plain = version("ship.blend", blend);
    expect((await applyAutoMetadata(db, blobs, plain.id)).metadata).toEqual({});

    const asset = createAsset(db, { project: createProject(db, { name: "Q" }).id, name: "B" });
    const created = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "ship.blend", sha256: blend, role: "main" }],
      renditions: [{ kind: "preview-gif", sha256: other }],
    });
    expect((await applyAutoMetadata(db, blobs, created.id)).metadata).toEqual({});
  });

  test("Vorschau nicht lesbar: Hinweis `preview_unreadable` mit der Meldung als `detail`, kein `model`", async () => {
    const { db, blobs, store, version } = setup();
    const blend = await store(BLEND, "application/x-blender");
    const preview = await store("kein glb", "model/gltf-binary");
    const created = version("ship.blend", blend, preview);

    const auto = (await applyAutoMetadata(db, blobs, created.id)).metadata.auto;
    expect(auto).toEqual({
      warnings: [{ code: "preview_unreadable", params: { detail: expect.any(String) } }],
    });
  });

  test("Vorschau fehlt im Speicher oder ist zu groß: eigene Hinweise, die die Vorschau nennen", async () => {
    const { db, blobs, store, version } = setup();
    const blend = await store(BLEND, "application/x-blender");
    registerBlob(db, { sha256: "a".repeat(64), size: 1000, mime: "model/gltf-binary" }); // Zeile ohne Datei
    const missing = await applyAutoMetadata(
      db,
      blobs,
      version("a.blend", blend, "a".repeat(64)).id,
    );
    expect(missing.metadata.auto).toEqual({ warnings: [{ code: "preview_blob_missing" }] });

    registerBlob(db, {
      sha256: "b".repeat(64),
      size: MAX_METADATA_BYTES + 1,
      mime: "model/gltf-binary",
    });
    const big = await applyAutoMetadata(db, blobs, version("b.blend", blend, "b".repeat(64)).id);
    expect(big.metadata.auto).toEqual({
      warnings: [{ code: "preview_too_large", params: { maxMb: 100 } }],
    });
  });

  test("scheitern Hauptdatei und Vorschau, stehen beide Hinweise da, auch auf gleiche Weise, und sagen, welche Datei gemeint ist", async () => {
    const { db, blobs, store, version } = setup();
    const gone = (c: string) => {
      registerBlob(db, { sha256: c.repeat(64), size: 10, mime: "image/png" }); // Zeile ohne Datei
      return c.repeat(64);
    };
    const broken = await store("kein glb", "model/gltf-binary");
    const big = (c: string, mime: string) => {
      registerBlob(db, { sha256: c.repeat(64), size: MAX_METADATA_BYTES + 1, mime });
      return c.repeat(64);
    };
    const warningsOf = async (path: string, main: string, preview: string) =>
      (await applyAutoMetadata(db, blobs, version(path, main, preview).id)).metadata.auto;

    // Hauptdatei ein Bild, das scheitert (eine `.blend` würde gar nicht gelesen), dazu die Vorschau.
    expect(await warningsOf("a.png", gone("d"), broken)).toEqual({
      warnings: [
        { code: "blob_missing" },
        { code: "preview_unreadable", params: { detail: expect.any(String) } },
      ],
    });
    expect(await warningsOf("b.png", gone("e"), gone("f"))).toEqual({
      warnings: [{ code: "blob_missing" }, { code: "preview_blob_missing" }],
    });
    expect(await warningsOf("c.png", big("1", "image/png"), big("2", "model/gltf-binary"))).toEqual(
      {
        warnings: [
          { code: "file_too_large", params: { maxMb: 100 } },
          { code: "preview_too_large", params: { maxMb: 100 } },
        ],
      },
    );
  });

  test("große `.blend` mit Vorschau: Kennzahlen aus der Vorschau, kein Hinweis „zu groß“, die `.blend` wird nicht gelesen", async () => {
    const { db, blobs, reads, store, version } = setup();
    registerBlob(db, {
      sha256: "c".repeat(64),
      size: MAX_METADATA_BYTES + 1,
      mime: "application/x-blender",
    });
    const preview = await store(fixture("box.glb"), "model/gltf-binary");
    const created = await applyAutoMetadata(
      db,
      blobs,
      version("big.blend", "c".repeat(64), preview).id,
    );
    expect(created.metadata.auto).toMatchObject({
      model: { triangles: 12, source: "preview-glb" },
    });
    expect(created.metadata.auto).not.toHaveProperty("warnings");
    expect(reads).toEqual([preview]);
  });

  test("ein zweiter Durchlauf (Renditions neu erzeugen) ändert vorhandene Werte nicht", async () => {
    const { db, blobs, store, version } = setup();
    const blend = await store(BLEND, "application/x-blender");
    const preview = await store(fixture("box.glb"), "model/gltf-binary");
    const created = version("ship.blend", blend, preview);
    const first = await applyAutoMetadata(db, blobs, created.id);
    const again = await applyAutoMetadata(db, blobs, created.id);
    expect(again.metadata).toEqual(first.metadata);
  });
});

describe("applyAutoMetadata: welche Hauptdateien gelesen werden", () => {
  function setup() {
    const dataDir = mkdtempSync(join(tmpdir(), "kiste-meta-"));
    const db = openDb(dataDir);
    const local = createLocalBlobStore(join(dataDir, "blobs"));
    const reads: string[] = [];
    const blobs: BlobStore = {
      ...local,
      get: (sha256) => {
        reads.push(sha256);
        return local.get(sha256);
      },
    };
    const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "A" });
    /** Eine Version mit dieser Hauptdatei, gespeichert unter `mime`. */
    const version = async (path: string, data: Buffer | string, mime: string) => {
      const { sha256, size } = await local.put(Readable.from([Buffer.from(data)]));
      registerBlob(db, { sha256, size, mime });
      const created = createVersion(db, {
        assetId: asset.id,
        files: [{ path, sha256, role: "main" }],
      });
      return { id: created.id, sha256 };
    };
    return { db, blobs, reads, version };
  }

  test.each([
    ["ship.blend", "application/x-blender"],
    ["notes.txt", "text/plain"],
    ["data.json", "application/json"],
    ["pack.zip", "application/zip"],
    ["scene.tscn", "application/octet-stream"],
  ])(
    "%s (%s): ohne Bild und glTF gibt es nichts zu lesen, die Datei bleibt im Speicher",
    async (path, mime) => {
      const { db, blobs, reads, version } = setup();
      const { id } = await version(path, "irgendein Inhalt", mime);
      expect((await applyAutoMetadata(db, blobs, id)).metadata).toEqual({});
      expect(reads).toEqual([]);
    },
  );

  test("auch ohne Datei im Speicher oder über dem Limit kein Hinweis zu so einer Hauptdatei", async () => {
    const { db, blobs } = setup();
    registerBlob(db, { sha256: "a".repeat(64), size: 10, mime: "application/x-blender" });
    registerBlob(db, {
      sha256: "b".repeat(64),
      size: MAX_METADATA_BYTES + 1,
      mime: "application/zip",
    });
    for (const [path, sha256] of [
      ["gone.blend", "a".repeat(64)],
      ["big.zip", "b".repeat(64)],
    ] as const) {
      const asset = createAsset(db, { project: createProject(db, { name: path }).id, name: path });
      const created = createVersion(db, {
        assetId: asset.id,
        files: [{ path, sha256, role: "main" }],
      });
      expect((await applyAutoMetadata(db, blobs, created.id)).metadata).toEqual({});
    }
  });

  test.each([
    ["Bild nach MIME-Typ, andere Endung", "bild.dat", "image/png"],
    ["Bild nach MIME-Typ mit Parametern", "bild", "Image/PNG; charset=binary"],
    ["PNG nach Endung, MIME-Typ allgemein", "bild.PNG", "application/octet-stream"],
  ])("wird weiter gelesen: %s", async (_name, path, mime) => {
    const { db, blobs, reads, version } = setup();
    const { id, sha256 } = await version(path, fixture("comfyui.png"), mime);
    const auto = (await applyAutoMetadata(db, blobs, id)).metadata.auto;
    expect(auto).toMatchObject({
      image: { width: 64, height: 48 },
      generator: { tool: "comfyui" },
    });
    expect(reads).toEqual([sha256]);
  });

  test.each([
    ["box.glb", "application/octet-stream"],
    ["box.bin", "model/gltf-binary"],
    ["box", "Model/glTF-Binary; v=2"],
  ])("wird weiter gelesen: glTF als %s (%s)", async (path, mime) => {
    const { db, blobs, reads, version } = setup();
    const { id, sha256 } = await version(path, fixture("box.glb"), mime);
    expect((await applyAutoMetadata(db, blobs, id)).metadata.auto).toMatchObject({
      model: { triangles: 12 },
    });
    expect(reads).toEqual([sha256]);
  });
});

describe("applyAutoMetadata: OBJ und STL (#286)", () => {
  function setup() {
    const dataDir = mkdtempSync(join(tmpdir(), "kiste-meta-"));
    const db = openDb(dataDir);
    const blobs = createLocalBlobStore(join(dataDir, "blobs"));
    const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "A" });
    const store = async (data: Buffer | string, mime: string) => {
      const { sha256, size } = await blobs.put(Readable.from([Buffer.from(data)]));
      registerBlob(db, { sha256, size, mime });
      return sha256;
    };
    const version = (path: string, main: string, preview?: string) =>
      createVersion(db, {
        assetId: asset.id,
        files: [{ path, sha256: main, role: "main" }],
        renditions: preview ? [{ kind: PREVIEW_GLB_KIND, sha256: preview }] : undefined,
      });
    return { db, blobs, store, version };
  }
  const MINI_BOX = { min: [-10, -8, 0], max: [10, 8, 41.3], size: [20, 16, 41.3] };

  test("OBJ (auch als application/octet-stream): Kennzahlen aus der Datei, Box in Datei-Einheiten, `source: obj`", async () => {
    const { db, blobs, store, version } = setup();
    const main = await store(fixture("mini-zup-mm.obj"), "application/octet-stream");
    const created = version("nystral_mini.obj", main);
    const auto = (await applyAutoMetadata(db, blobs, created.id)).metadata.auto;
    expect(auto).toEqual({
      model: {
        meshes: 1,
        triangles: 12,
        materials: 1,
        textures: 0,
        animations: 0,
        boundingBox: MINI_BOX,
        source: "obj",
        unitAssumed: true,
      },
    });
  });

  test("STL binär und ASCII: `source: stl`", async () => {
    const { db, blobs, store, version } = setup();
    for (const name of ["mini.stl", "mini-ascii.stl"]) {
      const created = version(name, await store(fixture(name), "model/stl"));
      const auto = (await applyAutoMetadata(db, blobs, created.id)).metadata.auto;
      expect(auto).toMatchObject({ model: { triangles: 12, source: "stl", unitAssumed: true } });
    }
  });

  test("OBJ mit `preview-glb`: Die Kennzahlen kommen aus der Hauptdatei, die Vorschau wird nicht gelesen", async () => {
    const { db, blobs, store, version } = setup();
    const main = await store(fixture("mini-zup-mm.obj"), "model/obj");
    const preview = await store("kein glb", "model/gltf-binary");
    const created = version("mini.obj", main, preview);
    const auto = (await applyAutoMetadata(db, blobs, created.id)).metadata.auto;
    expect(auto).toMatchObject({ model: { source: "obj", triangles: 12 } });
    expect(auto).not.toHaveProperty("warnings");
  });

  test("kaputtes OBJ: Hinweis `model_unreadable` mit der Meldung, kein `model`", async () => {
    const { db, blobs, store, version } = setup();
    const created = version("broken.obj", await store("v 0 0 0\nf 1 2 3\n", "model/obj"));
    const auto = (await applyAutoMetadata(db, blobs, created.id)).metadata.auto;
    expect(auto).toEqual({
      warnings: [
        { code: "model_unreadable", params: { detail: "face references an unknown vertex" } },
      ],
    });
  });

  test("zu großes OBJ: Hinweis als Code, die Datei wird nicht gelesen", async () => {
    const { db, blobs, version } = setup();
    registerBlob(db, { sha256: "c".repeat(64), size: MAX_METADATA_BYTES + 1, mime: "model/obj" });
    const created = version("huge.obj", "c".repeat(64));
    expect((await applyAutoMetadata(db, blobs, created.id)).metadata.auto).toEqual({
      warnings: [{ code: "file_too_large", params: { maxMb: MAX_METADATA_BYTES / 1024 / 1024 } }],
    });
  });
});
