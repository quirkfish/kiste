import { expect, test } from "vitest";
import { truncate, versionDiff } from "@/lib/version-diff";
import { version } from "./test-utils";

const A = "a";
/** Version with ComfyUI metadata; `generator` and `image` can be overridden per test. */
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

test("only rows with a difference, prompts first, then the values in metadata order", () => {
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

test("same metadata: no row; values are compared and shown in the UI language", () => {
  const a = comfy(1, { prompt: "same", seed: 7 });
  expect(versionDiff(a, comfy(2, { prompt: "same", seed: 7 }), "en")).toEqual([]);
  expect(versionDiff(a, version(A, 3), "de")).toContainEqual({
    key: "dimensions",
    a: "1.024 × 768 px",
    b: undefined,
  });
});

test("a value on one side only counts as a difference; the other side stays empty", () => {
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

test("size is compared in bytes: what looks the same but differs in size is a difference shown with bytes", () => {
  // 2,048 and 2,049 bytes both read "2 KB".
  const a = comfy(1, { seed: 1 }, undefined, 2048);
  const b = comfy(2, { seed: 1 }, undefined, 2049);
  expect(versionDiff(a, b, "en")).toEqual([
    { key: "size", a: "2 KB (2,048 B)", b: "2 KB (2,049 B)" },
  ]);
  expect(versionDiff(a, b, "de")).toEqual([
    { key: "size", a: "2 KB (2.048 B)", b: "2 KB (2.049 B)" },
  ]);
  // If they look different, the readable value stays.
  expect(versionDiff(a, comfy(3, { seed: 1 }, undefined, 5 * 1024 * 1024), "en")).toEqual([
    { key: "size", a: "2 KB", b: "5 MB" },
  ]);
  // Same size: no difference.
  expect(versionDiff(a, comfy(4, { seed: 1 }, undefined, 2048), "en")).toEqual([]);
  // A side without a file has no size: the other one stands alone.
  expect(versionDiff(a, version(A, 5, { files: [] }), "en")).toContainEqual({
    key: "size",
    a: "2 KB",
    b: undefined,
  });
});

test("the prompt also comes from the provenance an agent sets", () => {
  const a = version(A, 1, { provenance: { prompt: "from the agent" } });
  const b = version(A, 2, { provenance: { prompt: "from the agent, v2" } });
  expect(versionDiff(a, b, "en")).toEqual([
    { key: "prompt", a: "from the agent", b: "from the agent, v2" },
  ]);
});

test("truncating never splits a character made of two UTF-16 units", () => {
  expect(truncate("short", 10)).toBe("short");
  expect(truncate("abcdef", 3)).toBe("abc");
  // "😀" consists of two units; at the limit the whole character is dropped instead of half of it.
  expect(truncate("ab😀cd", 3)).toBe("ab");
  expect(truncate("ab😀cd", 4)).toBe("ab😀");
});

test("stats from the preview show their source in the comparison", () => {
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
  // The same stats, but one side measured them on the preview.
  expect(versionDiff(glb, blend, "en")).toEqual([
    { key: "format", a: "model/gltf-binary", b: "application/x-blender" },
    { key: "modelSource", a: undefined, b: "preview-glb" },
  ]);
});

test("the seed an agent sets in the provenance wins over the one from the file and counts in the comparison", () => {
  const withSeed = (number: number, provenance: Record<string, unknown>, fileSeed?: number) =>
    version(A, number, {
      provenance,
      files: [
        { path: "hull.png", sha256: "f".repeat(64), role: "main", size: 2048, mime: "image/png" },
      ],
      metadata: { auto: { generator: { tool: "comfyui", seed: fileSeed } } },
    });
  // Only the provenance names a seed.
  expect(versionDiff(withSeed(1, { seed: 7 }), withSeed(2, { seed: 8 }), "en")).toEqual([
    { key: "seed", a: "7", b: "8" },
  ]);
  // The provenance wins over the file: the same seed there and a different one in the file is no difference.
  expect(versionDiff(withSeed(1, { seed: 7 }, 1), withSeed(2, { seed: 7 }, 2), "en")).toEqual([]);
  // Without a seed in the provenance, the one from the file counts.
  expect(versionDiff(withSeed(1, {}, 1), withSeed(2, {}, 2), "en")).toEqual([
    { key: "seed", a: "1", b: "2" },
  ]);
});
