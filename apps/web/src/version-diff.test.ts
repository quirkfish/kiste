import { expect, test } from "vitest";
import { truncate, versionDiff } from "@/lib/version-diff";
import { version } from "./test-utils";

const A = "a";
/** Version mit ComfyUI-Metadaten; `generator` und `image` lassen sich je Test überschreiben. */
const comfy = (
  number: number,
  generator: Record<string, unknown>,
  image: Record<string, unknown> = { width: 1024, height: 768, format: "png" },
  size = 2048,
) =>
  version(A, number, {
    files: [{ path: "hull.png", sha256: "f".repeat(64), role: "main", size, mime: "image/png" }],
    metadata: { auto: { image, generator: { tool: "comfyui", ...generator } } },
  });

test("nur Zeilen mit Unterschied, Prompts zuerst, dann die Werte in der Reihenfolge der Metadaten", () => {
  const a = comfy(1, { prompt: "a hull", seed: 1, steps: 20 });
  const b = comfy(
    2,
    { prompt: "a hull, orange", seed: 2, steps: 20 },
    { width: 2048, height: 1536, format: "png" },
    5 * 1024 * 1024,
  );
  expect(versionDiff(a, b, "en")).toEqual([
    { key: "prompt", a: "a hull", b: "a hull, orange" },
    { key: "size", a: "2 KB", b: "5 MB" },
    { key: "dimensions", a: "1,024 × 768 px", b: "2,048 × 1,536 px" },
    { key: "seed", a: "1", b: "2" },
  ]);
});

test("gleiche Metadaten: keine Zeile; Werte werden in der Sprache der Oberfläche verglichen und gezeigt", () => {
  const a = comfy(1, { prompt: "same", seed: 7 });
  expect(versionDiff(a, comfy(2, { prompt: "same", seed: 7 }), "en")).toEqual([]);
  expect(versionDiff(a, version(A, 3), "de")).toContainEqual({
    key: "dimensions",
    a: "1.024 × 768 px",
    b: undefined,
  });
});

test("ein Wert nur auf einer Seite zählt als Unterschied; die andere Seite bleibt leer", () => {
  const a = comfy(1, { seed: 1 });
  const b = comfy(2, { seed: 1, sampler: "euler", negativePrompt: "blurry" });
  expect(versionDiff(a, b, "en")).toEqual([
    { key: "negativePrompt", a: undefined, b: "blurry" },
    { key: "sampler", a: undefined, b: "euler" },
  ]);
  expect(versionDiff(b, a, "en")).toEqual([
    { key: "negativePrompt", a: "blurry", b: undefined },
    { key: "sampler", a: "euler", b: undefined },
  ]);
});

test("die Größe wird in Bytes verglichen: Was gleich aussieht, aber nicht gleich groß ist, ist ein Unterschied mit Bytes", () => {
  // 2.048 und 2.049 Byte heißen beide „2 KB“.
  const a = comfy(1, { seed: 1 }, undefined, 2048);
  const b = comfy(2, { seed: 1 }, undefined, 2049);
  expect(versionDiff(a, b, "en")).toEqual([
    { key: "size", a: "2 KB (2,048 B)", b: "2 KB (2,049 B)" },
  ]);
  expect(versionDiff(a, b, "de")).toEqual([
    { key: "size", a: "2 KB (2.048 B)", b: "2 KB (2.049 B)" },
  ]);
  // Sehen sie verschieden aus, bleibt es beim lesbaren Wert.
  expect(versionDiff(a, comfy(3, { seed: 1 }, undefined, 5 * 1024 * 1024), "en")).toEqual([
    { key: "size", a: "2 KB", b: "5 MB" },
  ]);
  // Gleich groß: kein Unterschied.
  expect(versionDiff(a, comfy(4, { seed: 1 }, undefined, 2048), "en")).toEqual([]);
  // Eine Seite ohne Datei hat keine Größe: Die andere steht allein da.
  expect(versionDiff(a, version(A, 5, { files: [] }), "en")).toContainEqual({
    key: "size",
    a: "2 KB",
    b: undefined,
  });
});

test("der Prompt kommt auch aus der Herkunft, die ein Agent setzt", () => {
  const a = version(A, 1, { provenance: { prompt: "from the agent" } });
  const b = version(A, 2, { provenance: { prompt: "from the agent, v2" } });
  expect(versionDiff(a, b, "en")).toEqual([
    { key: "prompt", a: "from the agent", b: "from the agent, v2" },
  ]);
});

test("Kürzen zerreißt kein Zeichen aus zwei UTF-16-Einheiten", () => {
  expect(truncate("kurz", 10)).toBe("kurz");
  expect(truncate("abcdef", 3)).toBe("abc");
  // „😀“ besteht aus zwei Einheiten; an der Grenze fällt das ganze Zeichen weg statt nur seiner Hälfte.
  expect(truncate("ab😀cd", 3)).toBe("ab");
  expect(truncate("ab😀cd", 4)).toBe("ab😀");
});

test("Kennzahlen aus der Vorschau zeigen im Vergleich ihre Quelle", () => {
  const model = { triangles: 12, boundingBox: { size: [2, 1, 0.5] } };
  const glb = version(A, 1, {
    files: [
      {
        path: "ship.glb",
        sha256: "a".repeat(64),
        role: "main",
        size: 100,
        mime: "model/gltf-binary",
      },
    ],
    metadata: { auto: { model } },
  });
  const blend = version(A, 2, {
    files: [
      {
        path: "ship.blend",
        sha256: "b".repeat(64),
        role: "main",
        size: 100,
        mime: "application/x-blender",
      },
    ],
    metadata: { auto: { model: { ...model, source: "preview-glb" } } },
  });
  // Dieselben Kennzahlen, aber die eine Seite hat sie an der Vorschau gemessen.
  expect(versionDiff(glb, blend, "en")).toEqual([
    { key: "format", a: "model/gltf-binary", b: "application/x-blender" },
    { key: "modelSource", a: undefined, b: "preview-glb" },
  ]);
});

test("der Seed, den ein Agent in der Herkunft setzt, geht dem aus der Datei vor und zählt im Vergleich", () => {
  const withSeed = (number: number, provenance: Record<string, unknown>, fileSeed?: number) =>
    version(A, number, {
      provenance,
      files: [
        { path: "hull.png", sha256: "f".repeat(64), role: "main", size: 2048, mime: "image/png" },
      ],
      metadata: { auto: { generator: { tool: "comfyui", seed: fileSeed } } },
    });
  // Nur die Herkunft nennt einen Seed.
  expect(versionDiff(withSeed(1, { seed: 7 }), withSeed(2, { seed: 8 }), "en")).toEqual([
    { key: "seed", a: "7", b: "8" },
  ]);
  // Die Herkunft geht der Datei vor: Gleicher Seed dort, anderer in der Datei, ist kein Unterschied.
  expect(versionDiff(withSeed(1, { seed: 7 }, 1), withSeed(2, { seed: 7 }, 2), "en")).toEqual([]);
  // Ohne Seed in der Herkunft zählt der aus der Datei, wie bisher.
  expect(versionDiff(withSeed(1, {}, 1), withSeed(2, {}, 2), "en")).toEqual([
    { key: "seed", a: "1", b: "2" },
  ]);
});
