import { expect, test } from "vitest";
import { formatBytes, formatDuration } from "@/lib/format";
import {
  autoFacts,
  FACT_KEYS,
  formatSize,
  freeMetadata,
  imageSize,
  isSvg,
  mainFile,
  metadataWarnings,
  modelStats,
  prettyJson,
  promptOf,
  seedOf,
  viewableImage,
} from "@/lib/version-info";
import de from "./locales/de.json";
import en from "./locales/en.json";
import { version } from "./test-utils";

const A = "a";
const fact = (facts: ReturnType<typeof autoFacts>, key: string) =>
  facts.find((f) => f.key === key)?.value;

test("automatic values of a ComfyUI image: size, format, dimensions, settings", () => {
  const v = version(A, 1, {
    metadata: {
      auto: {
        image: { width: 1024, height: 768, format: "png", hasAlpha: false },
        generator: {
          tool: "comfyui",
          prompt: "lowpoly spaceship hull",
          seed: 12345,
          steps: 20,
          sampler: "euler",
          cfg: 7.5,
          model: "sdxl.safetensors",
        },
      },
    },
  });
  expect(autoFacts(v, "en")).toEqual([
    { key: "size", value: "2 KB" },
    { key: "format", value: "PNG" },
    { key: "dimensions", value: "1,024 × 768 px" },
    { key: "tool", value: "ComfyUI" },
    { key: "model", value: "sdxl.safetensors" },
    { key: "seed", value: "12345" },
    { key: "steps", value: "20" },
    { key: "sampler", value: "euler" },
    { key: "cfg", value: "7.5" },
  ]);
  expect(autoFacts(v, "de")).toContainEqual({ key: "dimensions", value: "1.024 × 768 px" });
});

test("automatic values of a 3D model: polycount, counts and bounding box", () => {
  const v = version(A, 1, {
    files: [
      {
        path: "hull.glb",
        sha256: A.repeat(64),
        role: "main",
        size: 5_000_000,
        mime: "model/gltf-binary",
      },
    ],
    metadata: {
      auto: {
        model: {
          meshes: 3,
          triangles: 12_345,
          materials: 2,
          textures: 1,
          animations: 0,
          boundingBox: { min: [0, 0, 0], max: [1.5, 2, 3.456], size: [1.5, 2, 3.456] },
        },
      },
    },
  });
  const facts = autoFacts(v, "en");
  expect(fact(facts, "size")).toBe("4.8 MB");
  expect(fact(facts, "format")).toBe("model/gltf-binary"); // without an image format the MIME type applies
  expect(fact(facts, "triangles")).toBe("12,345");
  expect(fact(facts, "animations")).toBe("0");
  expect(fact(facts, "boundingBox")).toBe("1.5 × 2 × 3.46 m");
  expect(fact(facts, "dimensions")).toBeUndefined();
});

test("hidden collision and helper shapes (`hiddenNodes`) are a value of their own; without them, nothing", () => {
  const model = (hiddenNodes?: number) =>
    version(A, 1, {
      metadata: { auto: { model: { meshes: 34, triangles: 24_226, hiddenNodes } } },
    });
  expect(fact(autoFacts(model(18), "de"), "hiddenNodes")).toBe("18");
  expect(autoFacts(model(), "en").map((f) => f.key)).not.toContain("hiddenNodes");
});

test("stats from the preview of a .blend: `modelSource` comes right after the dimensions", () => {
  const model = {
    meshes: 1,
    triangles: 12,
    materials: 1,
    textures: 0,
    animations: 0,
    boundingBox: { min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25], size: [2, 1, 0.5] },
  };
  const blend = (source?: string) =>
    version(A, 1, {
      files: [
        {
          path: "ship.blend",
          sha256: A.repeat(64),
          role: "main",
          size: 9000,
          mime: "application/x-blender",
        },
      ],
      metadata: { auto: { model: { ...model, source } } },
    });

  const facts = autoFacts(blend("preview-glb"), "en");
  expect(facts.map((f) => f.key)).toEqual([
    "size",
    "format",
    "triangles",
    "meshes",
    "materials",
    "textures",
    "animations",
    "boundingBox",
    "modelSource",
  ]);
  expect(fact(facts, "modelSource")).toBe("preview-glb");
  expect(fact(facts, "format")).toBe("application/x-blender"); // the main file's format; the values come from the preview
  // From the main file's own glTF (no `source`) or without stats: no hint.
  expect(autoFacts(blend(), "en").map((f) => f.key)).not.toContain("modelSource");
  expect(autoFacts(version(A, 1), "en").map((f) => f.key)).not.toContain("modelSource");
  // An unknown value is not a preview.
  expect(autoFacts(blend("main"), "en").map((f) => f.key)).not.toContain("modelSource");
});

test("without extracted values, size and format remain; seeds above 2^53 stay text", () => {
  expect(autoFacts(version(A, 1), "en").map((f) => f.key)).toEqual(["size", "format"]);
  const big = version(A, 1, {
    metadata: { auto: { generator: { seed: "18446744073709551615" } } },
  });
  expect(fact(autoFacts(big, "en"), "seed")).toBe("18446744073709551615");
});

test("audio and video: the playing time as a clock after the format", () => {
  const media = (durationSeconds: unknown) =>
    version(A, 1, { metadata: { auto: { media: { durationSeconds } } } });
  expect(autoFacts(media(83.5), "en").map((f) => f.key)).toEqual(["size", "format", "duration"]);
  expect(fact(autoFacts(media(83.5), "en"), "duration")).toBe("1:24");
  expect(fact(autoFacts(media(1.25), "de"), "duration")).toBe("0:01,3");
  for (const broken of [0, -3, "long", null, Number.NaN]) {
    expect(fact(autoFacts(media(broken), "en"), "duration")).toBeUndefined();
  }
});

test("formatDuration: m:ss, h:mm:ss from an hour, tenths below 10 s", () => {
  expect(formatDuration(0.4, "en")).toBe("0:00.4");
  expect(formatDuration(9.96, "en")).toBe("0:10.0");
  expect(formatDuration(42, "en")).toBe("0:42");
  expect(formatDuration(599.6, "en")).toBe("10:00");
  expect(formatDuration(3600, "en")).toBe("1:00:00");
  expect(formatDuration(7384.2, "de")).toBe("2:03:04");
});

test("unusable values are ignored instead of breaking the page", () => {
  const v = version(A, 1, {
    metadata: {
      auto: {
        image: { width: "wide", height: null, format: 7 },
        model: { triangles: "many", boundingBox: { size: [1, 2] } },
        generator: ["broken"],
        warnings: "broken",
      },
    },
  });
  expect(autoFacts(v, "en").map((f) => f.key)).toEqual(["size", "format"]);
  expect(metadataWarnings(v)).toEqual([]);
  expect(autoFacts(version(A, 1, { metadata: { auto: "broken" } }), "en")).toHaveLength(2);
});

test("the prompt comes from the file, otherwise from the provenance", () => {
  const fromFile = version(A, 1, {
    metadata: { auto: { generator: { prompt: "from the file", negativePrompt: "blurry" } } },
    provenance: { prompt: "from the agent" },
  });
  expect(promptOf(fromFile)).toEqual({ prompt: "from the file", negativePrompt: "blurry" });
  expect(promptOf(version(A, 1, { provenance: { prompt: "from the agent" } }))).toEqual({
    prompt: "from the agent",
    negativePrompt: undefined,
  });
  expect(promptOf(version(A, 1)).prompt).toBeUndefined();
  expect(promptOf(version(A, 1, { provenance: { prompt: 42 } })).prompt).toBeUndefined();
});

test("free metadata without the automatic values; warnings from the extraction", () => {
  expect(freeMetadata(version(A, 1))).toBeUndefined();
  expect(freeMetadata(version(A, 1, { metadata: { auto: { image: {} } } }))).toBeUndefined();
  const v = version(A, 1, {
    metadata: { auto: { warnings: ["too large", "", 3] }, style: "lowpoly", lod: 2 },
  });
  expect(freeMetadata(v)).toEqual({ style: "lowpoly", lod: 2 });
  expect(metadataWarnings(v)).toEqual(["too large"]);
});

test("lists carry no `auto.raw`: values, prompt, seed and free metadata do not need it", () => {
  const auto = {
    image: { width: 8, height: 8, format: "png", hasAlpha: false },
    generator: { tool: "comfyui", prompt: "anchor", seed: 7, steps: 20 },
  };
  const full = version(A, 1, {
    metadata: { palette: "warm", auto: { ...auto, raw: { workflow: "x".repeat(50_000) } } },
  });
  const list = version(A, 1, { metadata: { palette: "warm", auto } });

  expect(autoFacts(list)).toEqual(autoFacts(full));
  expect(promptOf(list)).toEqual(promptOf(full));
  expect(seedOf(list)).toBe(seedOf(full));
  expect(metadataWarnings(list)).toEqual(metadataWarnings(full));
  // The free metadata never show `auto`, with or without `raw`.
  expect(freeMetadata(list)).toEqual({ palette: "warm" });
  expect(freeMetadata(full)).toEqual({ palette: "warm" });
});

test("main file and readable JSON", () => {
  const v = version(A, 1, {
    files: [
      { path: "tex/a.png", sha256: "b".repeat(64), role: "extra", size: 1, mime: "image/png" },
      {
        path: "hull.glb",
        sha256: "c".repeat(64),
        role: "main",
        size: 1,
        mime: "model/gltf-binary",
      },
    ],
  });
  expect(mainFile(v)?.path).toBe("hull.glb");
  expect(prettyJson({ a: [1] })).toBe('{\n  "a": [\n    1\n  ]\n}');
});

test("the image viewer shows the main file by its type: PNG, JPEG, WebP, GIF, SVG", () => {
  const main = (mime: string, role: "main" | "extra" = "main") =>
    version(A, 1, { files: [{ path: "x", sha256: "d".repeat(64), role, size: 1, mime }] });
  for (const mime of ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"]) {
    expect(viewableImage(main(mime))?.mime).toBe(mime);
  }
  expect(viewableImage(main("IMAGE/PNG"))).toBeDefined();
  // The server stores the content type with its parameters; they do not change the type.
  for (const mime of [
    "image/png; charset=binary",
    "image/png;charset=binary",
    "image/svg+xml;charset=utf-8",
    "Image/JPEG ; q=1",
  ]) {
    expect(viewableImage(main(mime))?.mime).toBe(mime);
  }
  expect(viewableImage(main("image/tiff; foo=image/png"))).toBeUndefined();
  // Not displayable or not an image: no match, even if the asset type is "image".
  for (const mime of [
    "image/tiff",
    "image/vnd.adobe.photoshop",
    "model/gltf-binary",
    "text/plain",
  ]) {
    expect(viewableImage(main(mime))).toBeUndefined();
  }
  // What counts is the main file, not just any file of the version.
  const extra = version(A, 1, {
    files: [
      { path: "a.png", sha256: "e".repeat(64), role: "extra", size: 1, mime: "image/png" },
      { path: "b.zip", sha256: "f".repeat(64), role: "main", size: 1, mime: "application/zip" },
    ],
  });
  expect(viewableImage(extra)).toBeUndefined();
});

test("detecting SVG: parameters and case of the MIME type do not matter", () => {
  expect(isSvg("image/svg+xml")).toBe(true);
  expect(isSvg("image/svg+xml;charset=utf-8")).toBe(true);
  expect(isSvg("IMAGE/SVG+XML; charset=UTF-8")).toBe(true);
  expect(isSvg("image/png")).toBe(false);
  expect(isSvg("image/svg+xml-like")).toBe(false);
});

test("image dimensions from the metadata; missing or nonsensical values give none", () => {
  const sized = (image: unknown) => version(A, 1, { metadata: { auto: { image } } });
  expect(imageSize(sized({ width: 1024, height: 768 }))).toEqual({ width: 1024, height: 768 });
  expect(imageSize(sized({ width: 0, height: 0 }))).toBeUndefined(); // extraction without a result
  expect(imageSize(sized({ width: "1024", height: 768 }))).toBeUndefined();
  expect(imageSize(sized({ width: 100 }))).toBeUndefined();
  expect(imageSize(version(A, 1))).toBeUndefined();
});

test("file sizes with unit and language", () => {
  expect(formatBytes(0, "en")).toBe("0 B");
  expect(formatBytes(1023, "en")).toBe("1,023 B");
  expect(formatBytes(1536, "en")).toBe("1.5 KB");
  expect(formatBytes(1536, "de")).toBe("1,5 KB");
  expect(formatBytes(3 * 1024 ** 3, "en")).toBe("3 GB");
  expect(formatBytes(5 * 1024 ** 5, "en")).toBe("5,120 TB");
});

test("every extracted value has a label in German and English", () => {
  for (const labels of [en, de]) {
    expect(Object.keys(labels.assetDetail.metadata.fact).sort()).toEqual([...FACT_KEYS].sort());
  }
});

test("modelStats: triangles and bounding box from the metadata, unusable values are dropped", () => {
  const stats = (model: unknown) => modelStats(version(A, 1, { metadata: { auto: { model } } }));
  expect(stats({ triangles: 12, boundingBox: { size: [2, 1, 0.5] } })).toEqual({
    triangles: 12,
    size: [2, 1, 0.5],
    fromPreview: false,
  });
  expect(stats({ triangles: "12", boundingBox: { size: [2, 1] } })).toEqual({
    triangles: undefined,
    size: undefined,
    fromPreview: false,
  });
  expect(stats(undefined)).toEqual({ triangles: undefined, size: undefined, fromPreview: false });
  // From the bundled preview (`.blend` as the main file): `source` names it, other values do not count.
  expect(
    stats({ triangles: 12, boundingBox: { size: [2, 1, 0.5] }, source: "preview-glb" }),
  ).toEqual({ triangles: 12, size: [2, 1, 0.5], fromPreview: true });
  expect(stats({ triangles: 12, source: "main" }).fromPreview).toBe(false);
  expect(formatSize([2, 1, 0.5], "en")).toBe("2 × 1 × 0.5 m");
  expect(formatSize([12.345, 1, 1234.5], "de")).toBe("12,35 × 1 × 1.234,5 m");
});

test("modelStats: OBJ/STL (`unitAssumed`) in file units are converted to metres, Y up, using metadata.model", () => {
  const auto = {
    model: {
      triangles: 12,
      boundingBox: { size: [20, 16, 41.3] },
      source: "obj",
      unitAssumed: true,
    },
  };
  const of = (metadata: Record<string, unknown>) => modelStats(version(A, 1, { metadata }));
  // Not given: metres, Y up (the numbers stay as they are).
  expect(of({ auto }).size).toEqual([20, 16, 41.3]);
  const size = of({ auto, model: { up: "z", unit: "mm" } }).size ?? [];
  [0.02, 0.0413, 0.016].forEach((v, i) => {
    expect(size[i]).toBeCloseTo(v, 10);
  });
  // A setting being tried right now wins over the stored one.
  expect(
    modelStats(version(A, 1, { metadata: { auto } }), { up: "y", unit: "cm" }).size?.[1],
  ).toBeCloseTo(0.16, 10);
  // Without `unitAssumed` (glTF), metadata.model does not apply.
  expect(
    of({ auto: { model: { boundingBox: { size: [2, 1, 0.5] } } }, model: { unit: "mm" } }).size,
  ).toEqual([2, 1, 0.5]);
});

test("formatSize: unit by the longest edge (mm below 10 cm, cm below 1 m, otherwise m)", () => {
  expect(formatSize([0.02, 0.0413, 0.016], "de")).toBe("20 × 41,3 × 16 mm");
  expect(formatSize([0.004, 0.0123, 0.5], "en")).toBe("0.4 × 1.23 × 50 cm");
  expect(formatSize([0.005, 0.0004], "de")).toBe("5 × 0,4 mm");
  expect(formatSize([0, 0.25], "en")).toBe("0 × 25 cm"); // a real zero stays zero
  expect(formatSize([0.1, 0.05, 0.02], "en")).toBe("10 × 5 × 2 cm");
  expect(formatSize([1, 0.5, 0.2], "en")).toBe("1 × 0.5 × 0.2 m");
  // Small dimensions keep two significant digits.
  expect(formatSize([0.0000123, 0.00002], "en")).toBe("0.012 × 0.02 mm");
});

test("seed: from the agent's provenance, otherwise from the file; seeds above 2^53 stay text", () => {
  expect(seedOf(version(A, 1))).toBeUndefined();
  expect(seedOf(version(A, 1, { provenance: { seed: 1012 } }))).toBe("1012");
  expect(seedOf(version(A, 1, { provenance: { seed: "0042" } }))).toBe("0042");
  const fromFile = { auto: { generator: { seed: 777 } } };
  expect(seedOf(version(A, 1, { metadata: fromFile }))).toBe("777");
  // The agent wins, as with the prompt.
  expect(seedOf(version(A, 1, { metadata: fromFile, provenance: { seed: 5 } }))).toBe("5");
  const huge = { auto: { generator: { seed: "18446744073709551615" } } };
  expect(seedOf(version(A, 1, { metadata: huge }))).toBe("18446744073709551615");
  // Unusable values are ignored.
  expect(seedOf(version(A, 1, { provenance: { seed: { x: 1 } } }))).toBeUndefined();
  expect(seedOf(version(A, 1, { provenance: { seed: "  " }, metadata: fromFile }))).toBe("777");
  expect(seedOf(version(A, 1, { provenance: { seed: Number.NaN } }))).toBeUndefined();
});
