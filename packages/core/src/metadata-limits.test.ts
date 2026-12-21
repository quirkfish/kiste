// Crafted files from the security review (#8, S-02 and S-03): parsing stays linear and memory stays bounded.
import { describe, expect, test } from "vitest";
import { searchPromptOf } from "./db/index.ts";
import { extractMetadata, parseA1111 } from "./metadata.ts";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** A PNG of only text chunks (no CRC check when reading text); sharp cannot read it, which only adds a warning. */
const pngWith = (...chunks: [type: string, data: Buffer][]) =>
  Buffer.concat([
    PNG_SIGNATURE,
    ...chunks.flatMap(([type, data]) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length);
      return [length, Buffer.from(type, "latin1"), data, Buffer.alloc(4)];
    }),
  ]);
const tEXt = (keyword: string, text: string) =>
  ["tEXt", Buffer.from(`${keyword}\0${text}`, "latin1")] as [string, Buffer];

const timed = async <T>(fn: () => T | Promise<T>) => {
  const start = performance.now();
  const result = await fn();
  return { result, ms: performance.now() - start };
};

describe("linear time (S-02)", () => {
  test("A1111 settings line with a long run of spaces", async () => {
    for (const n of [3200, 200_000]) {
      const png = pngWith(tEXt("parameters", `a\nSteps: 1, ${" ".repeat(n)}`));
      const { result, ms } = await timed(() =>
        extractMetadata(png, { mime: "image/png", path: "a.png" }),
      );
      expect(ms).toBeLessThan(200);
      expect(result.generator).toEqual({ tool: "a1111", prompt: "a", steps: 1 });
    }
  });

  test("A1111 settings: quoted values with commas, keys with spaces, broken quotes", () => {
    expect(
      parseA1111(
        'p\nSteps: 20, Sampler: Euler a, CFG scale: 7, Lora hashes: "a: 1, b: 2", Model: "x, Seed: 9',
      ),
    ).toEqual({
      tool: "a1111",
      prompt: "p",
      steps: 20,
      sampler: "Euler a",
      cfg: 7,
      model: "x",
      seed: 9,
    });
    expect(parseA1111(`p\nSteps: 3, ${'a: "'.repeat(4000)}`)).toMatchObject({ steps: 3 });
  });

  test("search prompt with a long inner run of spaces", () => {
    const prompt = `x${" ".repeat(200_000)}x`;
    const start = performance.now();
    const indexed = searchPromptOf({}, { prompt });
    expect(performance.now() - start).toBeLessThan(200);
    expect(indexed.startsWith("x")).toBe(true);
    expect(indexed.length).toBeLessThanOrEqual(16 * 1024);
    expect(searchPromptOf({ auto: { generator: { prompt: "  a " } } }, { prompt: " b  " })).toBe(
      "a   b",
    );
  });

  test("glTF: an accessor without bufferView used by 300 nodes", async () => {
    const gltf = Buffer.from(
      JSON.stringify({
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: Array.from({ length: 300 }, (_, i) => i) }],
        nodes: Array.from({ length: 300 }, (_, i) => ({ mesh: 0, translation: [i, 0, 0] })),
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        accessors: [{ componentType: 5126, count: 1_000_000, type: "VEC3" }],
      }),
    );
    const { result, ms } = await timed(() =>
      extractMetadata(gltf, { mime: "model/gltf+json", path: "a.gltf" }),
    );
    expect(ms).toBeLessThan(200);
    // 300 × a million vertices is above the exact budget: the box comes from the mesh's own box, here the same.
    expect(result.model?.boundingBox).toEqual({
      min: [0, 0, 0],
      max: [299, 0, 0],
      size: [299, 0, 0],
    });
  });

  test("glTF: more zero-filled values than allowed make the file unreadable before it is loaded", async () => {
    const gltf = Buffer.from(
      JSON.stringify({
        asset: { version: "2.0" },
        accessors: [{ componentType: 5126, count: 1_000_000_000, type: "VEC3" }],
      }),
    );
    const { result, ms } = await timed(() =>
      extractMetadata(gltf, { mime: "model/gltf+json", path: "a.gltf" }),
    );
    expect(ms).toBeLessThan(200);
    expect(result.warnings).toEqual([
      { code: "model_unreadable", params: { detail: expect.stringContaining("bufferView") } },
    ]);
  });

  test("glTF: a deep chain of nodes (world matrices top-down, not per node up to the root)", async () => {
    const n = 5000;
    const triangle = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
    const gltf = Buffer.from(
      JSON.stringify({
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: Array.from({ length: n }, (_, i) => ({
          mesh: 0,
          translation: [0, 0, 1],
          ...(i + 1 < n && { children: [i + 1] }),
        })),
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
        bufferViews: [{ buffer: 0, byteLength: 36 }],
        buffers: [
          {
            byteLength: 36,
            uri: `data:application/octet-stream;base64,${triangle.toString("base64")}`,
          },
        ],
      }),
    );
    const { result, ms } = await timed(() =>
      extractMetadata(gltf, { mime: "model/gltf+json", path: "a.gltf" }),
    );
    expect(ms).toBeLessThan(500);
    expect(result.model?.boundingBox).toEqual({
      min: [0, 0, 1],
      max: [1, 1, n],
      size: [1, 1, n - 1],
    });
  });
});
