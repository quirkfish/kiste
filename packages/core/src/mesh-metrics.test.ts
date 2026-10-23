import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { MAX_LINE_BYTES, objMetrics, stlMetrics } from "./mesh-metrics.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url));

/** Die Datei in Stücken zu `size` Bytes: Zeilen und Dreiecke liegen dann über den Grenzen zweier Stücke. */
const chunked =
  (data: Buffer | string, size = 1 << 16) =>
  async () => {
    const buf = typeof data === "string" ? Buffer.from(data) : data;
    const chunks: Buffer[] = [];
    for (let i = 0; i < buf.length; i += size) chunks.push(buf.subarray(i, i + size));
    return Readable.from(chunks);
  };
const signal = () => new AbortController().signal;
const obj = (text: string, size?: number) => objMetrics(chunked(text, size), signal());
const stl = (data: Buffer | string, size?: number) =>
  stlMetrics(chunked(data, size), Buffer.byteLength(data), signal());

const box = (min: number[], max: number[]) => ({
  min,
  max,
  size: max.map((v, i) => v - (min[i] as number)),
});

describe("objMetrics", () => {
  test("Miniatur (Fixture): Vierecke werden zu Dreiecken, Box in Datei-Einheiten, Material gezählt", async () => {
    const result = await objMetrics(chunked(fixture("mini-zup-mm.obj")), signal());
    expect(result).toEqual({
      meshes: 1,
      triangles: 12,
      materials: 1,
      textures: 0,
      animations: 0,
      boundingBox: box([-10, -8, 0], [10, 8, 41.3]),
      source: "obj",
      unitAssumed: true,
    });
  });

  test("Stückgröße ändert nichts (auch ein Byte je Stück)", async () => {
    const data = fixture("mini-zup-mm.obj");
    const whole = await objMetrics(chunked(data), signal());
    for (const size of [1, 3, 7, 64]) {
      expect(await objMetrics(chunked(data, size), signal())).toEqual(whole);
    }
  });

  test("Polygone als Fächer, negative Indizes, Indizes mit Textur und Normale", async () => {
    const result = await obj(
      [
        "v 0 0 0",
        "v 1 0 0",
        "v 1 1 0",
        "v 0 1 0",
        "v 0.5 1.5 0",
        "vt 0 0",
        "vn 0 0 1",
        "f 1/1/1 2/1/1 3/1/1 4/1/1 5/1/1", // Fünfeck: 3 Dreiecke
        "f -5//1 -4//1 -3//1", // relativ zum Ende: 1 2 3
        "f 1 2", // zu wenig Ecken: kein Dreieck
      ].join("\r\n"),
    );
    expect(result.triangles).toBe(4);
    expect(result.meshes).toBe(1);
    expect(result.boundingBox).toEqual(box([0, 0, 0], [1, 1.5, 0]));
  });

  test("Gruppen und Objekte: je eines mit Flächen ist ein Mesh; Hidden-Regeln aus #272 gelten für die Namen", async () => {
    const result = await obj(
      [
        "v 0 0 0",
        "v 1 0 0",
        "v 1 1 0",
        "v 5 5 5",
        "v 6 5 5",
        "v 6 6 5",
        "o Hull",
        "usemtl metal",
        "f 1 2 3",
        "g Hull Aft",
        "usemtl paint",
        "f 1 3 2",
        "o UCX_Hull",
        "usemtl metal",
        "f 4 5 6",
        "g Empty",
      ].join("\n"),
    );
    expect(result).toMatchObject({
      meshes: 2,
      triangles: 2,
      materials: 2,
      hiddenNodes: 1,
      // Die Kollisionsform (Ecken 4–6) zählt nicht in der Box.
      boundingBox: box([0, 0, 0], [1, 1, 0]),
    });
  });

  test("Flächen vor dem ersten Namen gehören zu ihm (wie beim OBJLoader von three.js)", async () => {
    const hidden = await obj(["v 0 0 0", "v 1 0 0", "v 1 1 0", "f 1 2 3", "o UCX_Box"].join("\n"));
    expect(hidden).toMatchObject({ meshes: 0, triangles: 0, hiddenNodes: 1 });
    expect(hidden.boundingBox).toBeUndefined();
    const shown = await obj(["v 0 0 0", "v 1 0 0", "v 1 1 0", "f 1 2 3", "o Box"].join("\n"));
    expect(shown).toMatchObject({
      meshes: 1,
      triangles: 1,
      boundingBox: box([0, 0, 0], [1, 1, 0]),
    });
    expect(shown.hiddenNodes).toBeUndefined();
  });

  test("Eckpunkte ohne Fläche zählen nicht in der Box", async () => {
    const result = await obj(
      ["v 0 0 0", "v 1 0 0", "v 1 1 0", "v 100 100 100", "f 1 2 3"].join("\n"),
    );
    expect(result.boundingBox).toEqual(box([0, 0, 0], [1, 1, 0]));
  });

  test("Kommentare, Leerzeilen, Tabs und Fortsetzungszeilen", async () => {
    const result = await obj(
      ["# Kommentar", "", "v\t0 0 0", "  v 2 0 0", "v 0 3 \\", "0", "f 1 2 \\", "3"].join("\n"),
    );
    expect(result).toMatchObject({ triangles: 1, boundingBox: box([0, 0, 0], [2, 3, 0]) });
  });

  test("ohne Flächen: keine Box", async () => {
    const result = await obj("v 1 2 3\n");
    expect(result).toMatchObject({ meshes: 0, triangles: 0 });
    expect(result.boundingBox).toBeUndefined();
  });

  test.each([
    ["f 1 2 4", "face references an unknown vertex"],
    ["f 0 1 2", "invalid face index"],
    ["f -4 1 2", "face references an unknown vertex"],
    ["f a b c", "invalid face index"],
    ["f 99999999999999999 1 2", "invalid face index"],
  ])("kaputte Fläche (%s) → Fehler", async (face, message) => {
    await expect(obj(["v 0 0 0", "v 1 0 0", "v 1 1 0", face].join("\n"))).rejects.toThrow(message);
  });

  test("eine zu lange Zeile ist ein Fehler, statt den Speicher zu füllen", async () => {
    const long = `# ${"x".repeat(MAX_LINE_BYTES + 10)}`;
    await expect(obj(long, 1 << 16)).rejects.toThrow("line longer than");
    // Auch über Fortsetzungen nicht.
    const continued = Array.from({ length: 40 }, () => `${"x".repeat(32 * 1024)}\\`).join("\n");
    await expect(obj(continued)).rejects.toThrow("line longer than");
  });

  test("bricht ab, sobald `signal` abgebrochen ist", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(objMetrics(chunked("v 0 0 0\n"), controller.signal)).rejects.toThrow();
  });
});

describe("stlMetrics", () => {
  const expected = {
    meshes: 1,
    triangles: 12,
    materials: 0,
    textures: 0,
    animations: 0,
    source: "stl",
    unitAssumed: true,
  };
  const close = (actual: number[] | undefined, values: number[]) => {
    expect(actual).toHaveLength(3);
    values.forEach((v, i) => {
      expect(actual?.[i]).toBeCloseTo(v, 4);
    });
  };

  test("binär (Fixture), in beliebigen Stücken", async () => {
    const data = fixture("mini.stl");
    for (const size of [1, 7, 50, 1 << 16]) {
      const result = await stl(data, size);
      expect(result).toMatchObject(expected);
      close(result.boundingBox?.min, [-10, -8, 0]);
      close(result.boundingBox?.max, [10, 8, 41.3]);
    }
  });

  test("ASCII (Fixture), in beliebigen Stücken", async () => {
    const data = fixture("mini-ascii.stl");
    for (const size of [1, 13, 1 << 16]) {
      const result = await stl(data, size);
      expect(result).toEqual({ ...expected, boundingBox: box([-10, -8, 0], [10, 8, 41.3]) });
    }
  });

  test("binär mit „solid“ im Kopf: Die Größe passt zur Zahl der Dreiecke, also binär", async () => {
    const data = Buffer.from(fixture("mini.stl"));
    data.write("solid exported by a CAD tool", 0, "latin1");
    expect(await stl(data)).toMatchObject(expected);
  });

  test("ASCII mit mehreren Körpern: je `solid` ein Mesh", async () => {
    const facet = (z: number) =>
      `facet normal 0 0 1\nouter loop\nvertex 0 0 ${z}\nvertex 1 0 ${z}\nvertex 0 1 ${z}\nendloop\nendfacet\n`;
    const result = await stl(`solid a\n${facet(0)}endsolid a\nsolid b\n${facet(2)}endsolid b\n`);
    expect(result).toMatchObject({
      meshes: 2,
      triangles: 2,
      boundingBox: box([0, 0, 0], [1, 1, 2]),
    });
  });

  test("abgeschnittene binäre Datei und Unsinn sind Fehler", async () => {
    const data = fixture("mini.stl");
    await expect(stl(data.subarray(0, data.length - 20))).rejects.toThrow("truncated");
    await expect(stl("hello")).rejects.toThrow("not an STL file");
  });

  test("leeres binäres STL: keine Dreiecke, keine Box", async () => {
    const empty = Buffer.alloc(84);
    const result = await stl(empty);
    expect(result).toMatchObject({ meshes: 0, triangles: 0 });
    expect(result.boundingBox).toBeUndefined();
  });
});
