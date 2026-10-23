import { expect, test } from "vitest";
import { formatBytes } from "@/lib/format";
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

test("automatische Werte eines ComfyUI-Bildes: Größe, Format, Abmessungen, Einstellungen", () => {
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

test("automatische Werte eines 3D-Modells: Polycount, Anzahlen und Bounding Box", () => {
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
  expect(fact(facts, "format")).toBe("model/gltf-binary"); // ohne Bildformat gilt der MIME-Typ
  expect(fact(facts, "triangles")).toBe("12,345");
  expect(fact(facts, "animations")).toBe("0");
  expect(fact(facts, "boundingBox")).toBe("1.5 × 2 × 3.46 m");
  expect(fact(facts, "dimensions")).toBeUndefined();
});

test("ausgeblendete Kollisions- und Hilfsformen (`hiddenNodes`) stehen als eigener Wert da, ohne sie nichts", () => {
  const model = (hiddenNodes?: number) =>
    version(A, 1, {
      metadata: { auto: { model: { meshes: 34, triangles: 24_226, hiddenNodes } } },
    });
  expect(fact(autoFacts(model(18), "de"), "hiddenNodes")).toBe("18");
  expect(autoFacts(model(), "en").map((f) => f.key)).not.toContain("hiddenNodes");
});

test("Kennzahlen aus der Vorschau einer .blend: `modelSource` steht direkt hinter den Maßen", () => {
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
  expect(fact(facts, "format")).toBe("application/x-blender"); // das Format der Hauptdatei, die Werte sind von der Vorschau
  // Aus dem glTF der Hauptdatei selbst (kein `source`) oder ohne Kennzahlen: kein Hinweis.
  expect(autoFacts(blend(), "en").map((f) => f.key)).not.toContain("modelSource");
  expect(autoFacts(version(A, 1), "en").map((f) => f.key)).not.toContain("modelSource");
  // Ein unbekannter Wert ist keine Vorschau.
  expect(autoFacts(blend("main"), "en").map((f) => f.key)).not.toContain("modelSource");
});

test("ohne ausgelesene Werte bleiben Größe und Format; Seeds über 2^53 bleiben Text", () => {
  expect(autoFacts(version(A, 1), "en").map((f) => f.key)).toEqual(["size", "format"]);
  const big = version(A, 1, {
    metadata: { auto: { generator: { seed: "18446744073709551615" } } },
  });
  expect(fact(autoFacts(big, "en"), "seed")).toBe("18446744073709551615");
});

test("Unbrauchbares wird ignoriert, statt die Seite zu brechen", () => {
  const v = version(A, 1, {
    metadata: {
      auto: {
        image: { width: "breit", height: null, format: 7 },
        model: { triangles: "viele", boundingBox: { size: [1, 2] } },
        generator: ["kaputt"],
        warnings: "kaputt",
      },
    },
  });
  expect(autoFacts(v, "en").map((f) => f.key)).toEqual(["size", "format"]);
  expect(metadataWarnings(v)).toEqual([]);
  expect(autoFacts(version(A, 1, { metadata: { auto: "kaputt" } }), "en")).toHaveLength(2);
});

test("Prompt kommt aus der Datei, sonst aus der Herkunft", () => {
  const fromFile = version(A, 1, {
    metadata: { auto: { generator: { prompt: "aus der Datei", negativePrompt: "blurry" } } },
    provenance: { prompt: "vom Agenten" },
  });
  expect(promptOf(fromFile)).toEqual({ prompt: "aus der Datei", negativePrompt: "blurry" });
  expect(promptOf(version(A, 1, { provenance: { prompt: "vom Agenten" } }))).toEqual({
    prompt: "vom Agenten",
    negativePrompt: undefined,
  });
  expect(promptOf(version(A, 1)).prompt).toBeUndefined();
  expect(promptOf(version(A, 1, { provenance: { prompt: 42 } })).prompt).toBeUndefined();
});

test("freie Metadaten ohne die automatischen; Hinweise des Auslesens", () => {
  expect(freeMetadata(version(A, 1))).toBeUndefined();
  expect(freeMetadata(version(A, 1, { metadata: { auto: { image: {} } } }))).toBeUndefined();
  const v = version(A, 1, {
    metadata: { auto: { warnings: ["zu groß", "", 3] }, stil: "lowpoly", lod: 2 },
  });
  expect(freeMetadata(v)).toEqual({ stil: "lowpoly", lod: 2 });
  expect(metadataWarnings(v)).toEqual(["zu groß"]);
});

test("Listen tragen kein `auto.raw`: Werte, Prompt, Seed und freie Metadaten brauchen es nicht", () => {
  const auto = {
    image: { width: 8, height: 8, format: "png", hasAlpha: false },
    generator: { tool: "comfyui", prompt: "anker", seed: 7, steps: 20 },
  };
  const full = version(A, 1, {
    metadata: { palette: "warm", auto: { ...auto, raw: { workflow: "x".repeat(50_000) } } },
  });
  const list = version(A, 1, { metadata: { palette: "warm", auto } });

  expect(autoFacts(list)).toEqual(autoFacts(full));
  expect(promptOf(list)).toEqual(promptOf(full));
  expect(seedOf(list)).toBe(seedOf(full));
  expect(metadataWarnings(list)).toEqual(metadataWarnings(full));
  // Die freien Metadaten zeigen `auto` nie, mit oder ohne `raw`.
  expect(freeMetadata(list)).toEqual({ palette: "warm" });
  expect(freeMetadata(full)).toEqual({ palette: "warm" });
});

test("Hauptdatei und lesbares JSON", () => {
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

test("der Bild-Viewer zeigt die Hauptdatei nach ihrem Typ: PNG, JPEG, WebP, GIF, SVG", () => {
  const main = (mime: string, role: "main" | "extra" = "main") =>
    version(A, 1, { files: [{ path: "x", sha256: "d".repeat(64), role, size: 1, mime }] });
  for (const mime of ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"]) {
    expect(viewableImage(main(mime))?.mime).toBe(mime);
  }
  expect(viewableImage(main("IMAGE/PNG"))).toBeDefined();
  // Der Server speichert den Content-Type samt Parametern; sie ändern nichts am Typ.
  for (const mime of [
    "image/png; charset=binary",
    "image/png;charset=binary",
    "image/svg+xml;charset=utf-8",
    "Image/JPEG ; q=1",
  ]) {
    expect(viewableImage(main(mime))?.mime).toBe(mime);
  }
  expect(viewableImage(main("image/tiff; foo=image/png"))).toBeUndefined();
  // Nicht darstellbar oder kein Bild: kein Treffer, auch wenn der Asset-Typ „image“ lautet.
  for (const mime of [
    "image/tiff",
    "image/vnd.adobe.photoshop",
    "model/gltf-binary",
    "text/plain",
  ]) {
    expect(viewableImage(main(mime))).toBeUndefined();
  }
  // Maßgeblich ist die Hauptdatei, nicht irgendeine Datei der Version.
  const extra = version(A, 1, {
    files: [
      { path: "a.png", sha256: "e".repeat(64), role: "extra", size: 1, mime: "image/png" },
      { path: "b.zip", sha256: "f".repeat(64), role: "main", size: 1, mime: "application/zip" },
    ],
  });
  expect(viewableImage(extra)).toBeUndefined();
});

test("Erkennen von SVG: Parameter und Schreibweise des MIME-Typs zählen nicht", () => {
  expect(isSvg("image/svg+xml")).toBe(true);
  expect(isSvg("image/svg+xml;charset=utf-8")).toBe(true);
  expect(isSvg("IMAGE/SVG+XML; charset=UTF-8")).toBe(true);
  expect(isSvg("image/png")).toBe(false);
  expect(isSvg("image/svg+xml-like")).toBe(false);
});

test("Bildmaße aus den Metadaten; fehlende oder unsinnige Werte ergeben keine", () => {
  const sized = (image: unknown) => version(A, 1, { metadata: { auto: { image } } });
  expect(imageSize(sized({ width: 1024, height: 768 }))).toEqual({ width: 1024, height: 768 });
  expect(imageSize(sized({ width: 0, height: 0 }))).toBeUndefined(); // Auslesen ohne Ergebnis
  expect(imageSize(sized({ width: "1024", height: 768 }))).toBeUndefined();
  expect(imageSize(sized({ width: 100 }))).toBeUndefined();
  expect(imageSize(version(A, 1))).toBeUndefined();
});

test("Dateigrößen mit Einheit und Sprache", () => {
  expect(formatBytes(0, "en")).toBe("0 B");
  expect(formatBytes(1023, "en")).toBe("1,023 B");
  expect(formatBytes(1536, "en")).toBe("1.5 KB");
  expect(formatBytes(1536, "de")).toBe("1,5 KB");
  expect(formatBytes(3 * 1024 ** 3, "en")).toBe("3 GB");
  expect(formatBytes(5 * 1024 ** 5, "en")).toBe("5,120 TB");
});

test("jeder ausgelesene Wert hat eine Beschriftung auf Deutsch und Englisch", () => {
  for (const labels of [en, de]) {
    expect(Object.keys(labels.assetDetail.metadata.fact).sort()).toEqual([...FACT_KEYS].sort());
  }
});

test("modelStats: Dreiecke und Bounding Box aus den Metadaten, Unbrauchbares fällt weg", () => {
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
  // Aus der mitgelieferten Vorschau (`.blend` als Hauptdatei): `source` nennt sie, andere Werte zählen nicht.
  expect(
    stats({ triangles: 12, boundingBox: { size: [2, 1, 0.5] }, source: "preview-glb" }),
  ).toEqual({ triangles: 12, size: [2, 1, 0.5], fromPreview: true });
  expect(stats({ triangles: 12, source: "main" }).fromPreview).toBe(false);
  expect(formatSize([2, 1, 0.5], "en")).toBe("2 × 1 × 0.5 m");
  expect(formatSize([12.345, 1, 1234.5], "de")).toBe("12,35 × 1 × 1.234,5 m");
});

test("modelStats: OBJ/STL (`unitAssumed`) in Datei-Einheiten werden mit metadata.model in Meter, Y oben umgerechnet", () => {
  const auto = {
    model: {
      triangles: 12,
      boundingBox: { size: [20, 16, 41.3] },
      source: "obj",
      unitAssumed: true,
    },
  };
  const of = (metadata: Record<string, unknown>) => modelStats(version(A, 1, { metadata }));
  // Ohne Angabe: Meter, Y oben (die Zahlen bleiben, wie sie sind).
  expect(of({ auto }).size).toEqual([20, 16, 41.3]);
  const size = of({ auto, model: { up: "z", unit: "mm" } }).size ?? [];
  [0.02, 0.0413, 0.016].forEach((v, i) => {
    expect(size[i]).toBeCloseTo(v, 10);
  });
  // Eine gerade ausprobierte Angabe gilt vor der gespeicherten.
  expect(
    modelStats(version(A, 1, { metadata: { auto } }), { up: "y", unit: "cm" }).size?.[1],
  ).toBeCloseTo(0.16, 10);
  // Ohne `unitAssumed` (glTF) gilt metadata.model nicht.
  expect(
    of({ auto: { model: { boundingBox: { size: [2, 1, 0.5] } } }, model: { unit: "mm" } }).size,
  ).toEqual([2, 1, 0.5]);
});

test("formatSize: Einheit nach der längsten Kante (mm unter 10 cm, cm unter 1 m, sonst m)", () => {
  expect(formatSize([0.02, 0.0413, 0.016], "de")).toBe("20 × 41,3 × 16 mm");
  expect(formatSize([0.004, 0.0123, 0.5], "en")).toBe("0.4 × 1.23 × 50 cm");
  expect(formatSize([0.005, 0.0004], "de")).toBe("5 × 0,4 mm");
  expect(formatSize([0, 0.25], "en")).toBe("0 × 25 cm"); // wirklich null bleibt null
  expect(formatSize([0.1, 0.05, 0.02], "en")).toBe("10 × 5 × 2 cm");
  expect(formatSize([1, 0.5, 0.2], "en")).toBe("1 × 0.5 × 0.2 m");
  // Kleine Maße behalten zwei signifikante Stellen.
  expect(formatSize([0.0000123, 0.00002], "en")).toBe("0.012 × 0.02 mm");
});

test("Seed: aus der Herkunft des Agenten, sonst aus der Datei; Seeds über 2^53 bleiben Text", () => {
  expect(seedOf(version(A, 1))).toBeUndefined();
  expect(seedOf(version(A, 1, { provenance: { seed: 1012 } }))).toBe("1012");
  expect(seedOf(version(A, 1, { provenance: { seed: "0042" } }))).toBe("0042");
  const fromFile = { auto: { generator: { seed: 777 } } };
  expect(seedOf(version(A, 1, { metadata: fromFile }))).toBe("777");
  // Der Agent gewinnt, wie beim Prompt.
  expect(seedOf(version(A, 1, { metadata: fromFile, provenance: { seed: 5 } }))).toBe("5");
  const huge = { auto: { generator: { seed: "18446744073709551615" } } };
  expect(seedOf(version(A, 1, { metadata: huge }))).toBe("18446744073709551615");
  // Unbrauchbares wird ignoriert.
  expect(seedOf(version(A, 1, { provenance: { seed: { x: 1 } } }))).toBeUndefined();
  expect(seedOf(version(A, 1, { provenance: { seed: "  " }, metadata: fromFile }))).toBe("777");
  expect(seedOf(version(A, 1, { provenance: { seed: Number.NaN } }))).toBeUndefined();
});
