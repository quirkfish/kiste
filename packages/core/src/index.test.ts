import { describe, expect, test } from "vitest";
import {
  audioMimeOf,
  deriveAssetType,
  gltfFormat,
  isGltf,
  newId,
  nextProjectColor,
  normalizeMime,
  PROJECT_COLORS,
  type ProjectColor,
  slugify,
  suggestName,
} from "./index.ts";

describe("newId", () => {
  test("returns UUIDv7", () => {
    expect(newId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  test("is strictly ascending, even many per millisecond", () => {
    const ids = Array.from({ length: 10_000 }, () => newId());
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("slugify", () => {
  test.each([
    ["Salvage Tug Hull", "salvage-tug-hull"],
    ["Größe & Übermaß", "groesse-uebermass"], // German umlauts and ß are transliterated
    ["  Café  Noir!! ", "cafe-noir"],
    ["***", "item"],
    ["a".repeat(80), "a".repeat(64)],
  ])("%s → %s", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});

describe("suggestName", () => {
  test.each([
    ["Anchor, Lauf 1", "Anchor"],
    ["Anchor Lauf 2", "Anchor"],
    ["Anchor Run 3", "Anchor"],
    ["Anchor, Run 3", "Anchor"],
    ["Anchor - Lauf 12", "Anchor"],
    ["Anchor – Lauf 12", "Anchor"],
    ["Anchor: Lauf 4", "Anchor"],
    ["Anchor (Lauf 1)", "Anchor"],
    ["Anchor [Run 7]", "Anchor"],
    ["Ship, Lauf 2", "Ship"],
    ["Spaceship Mark 2, Lauf 3", "Spaceship Mark 2"],
    ["anchor lauf 1", "anchor"],
    ["  Anchor, Lauf 1  ", "Anchor"],
  ])("%j becomes %j", (name, expected) => {
    expect(suggestName(name)).toBe(expected);
  });

  test.each([
    // "Run" without a number belongs to the name.
    ["Anchor Run", "Anchor Run"],
    // Only at the end: in the middle it is part of the name.
    ["Lauf 1 Anchor", "Lauf 1 Anchor"],
    ["Anchor Lauf 1 final", "Anchor Lauf 1 final"],
    // No number, no run ("Laufwerk" is German for drive).
    ["Anchor Lauf 1a", "Anchor Lauf 1a"],
    ["Anchor Laufwerk 3", "Anchor Laufwerk 3"],
    // If nothing would remain, the name stays as it is.
    ["Lauf 2", "Lauf 2"],
    ["Run 12", "Run 12"],
    ["", ""],
  ])("%j stays %j", (name, expected) => {
    expect(suggestName(name)).toBe(expected);
  });

  test("the suggestion contains no candidate number: the same name for one and for many candidates", () => {
    expect(suggestName("Anchor, Lauf 1")).not.toMatch(/\d/);
  });
});

describe("normalizeMime", () => {
  test.each([
    ["image/png", "image/png"],
    ["image/png; charset=binary", "image/png"],
    ["image/png;charset=binary", "image/png"],
    ["image/svg+xml;charset=utf-8", "image/svg+xml"],
    // Case and whitespace
    ["IMAGE/PNG", "image/png"],
    [" Image/PNG ; charset=binary", "image/png"],
    ["\tText/Markdown\t", "text/markdown"],
    ["Model/glTF+JSON; charset=utf-8", "model/gltf+json"],
    // Parameters with a semicolon in quotes change nothing: the part before the first `;` counts.
    ['application/vnd.api+json; profile="a;b"', "application/vnd.api+json"],
    ["application/x-blender", "application/x-blender"],
  ])("%j → %s", (value, expected) => {
    expect(normalizeMime(value)).toBe(expected);
  });

  test.each([
    [undefined],
    [null],
    [""],
    ["   "],
    [";"],
    ["; charset=binary"],
    ["image"],
    ["image/"],
    ["/png"],
    ["image/png/extra"],
    ["ima ge/png"],
    ["bild/pñg"],
    [`a/${"b".repeat(300)}`],
  ])("%j → application/octet-stream", (value) => {
    expect(normalizeMime(value)).toBe("application/octet-stream");
  });

  test("is idempotent", () => {
    for (const value of ["Image/PNG; charset=binary", "", "x", "text/plain"]) {
      expect(normalizeMime(normalizeMime(value))).toBe(normalizeMime(value));
    }
  });
});

describe("gltfFormat and isGltf", () => {
  const file = (path: string, mime = "application/octet-stream") => ({ path, mime });

  test.each([
    // The extension decides, in any case and with a directory.
    ["hull.glb", "application/octet-stream", "glb"],
    ["models/Hull.GLTF", "application/octet-stream", "gltf"],
    ["hull.glb", "model/gltf+json", "glb"],
    // Without a matching extension the MIME type, also with parameters and in another case.
    ["hull.bin", "model/gltf-binary", "glb"],
    ["hull", "Model/glTF+JSON; charset=utf-8", "gltf"],
    ["hull.glb.bak", "model/gltf-binary", "glb"],
  ])("%s with %s is %s", (path, mime, format) => {
    expect(gltfFormat(file(path, mime))).toBe(format);
    expect(isGltf(file(path, mime))).toBe(true);
  });

  test.each([
    ["hull.blend", "application/x-blender"],
    ["hull.obj", "model/obj"],
    ["hull.glb.bak", "application/octet-stream"],
    ["glb", "application/octet-stream"],
    ["hull.png", "image/png"],
    ["hull", ""],
  ])("%s with %j is not glTF", (path, mime) => {
    expect(gltfFormat(file(path, mime))).toBeUndefined();
    expect(isGltf(file(path, mime))).toBe(false);
  });
});

describe("deriveAssetType", () => {
  test.each([
    ["image/png", "a.png", "image"],
    ["model/gltf-binary", "a.glb", "model"],
    ["application/octet-stream", "schiff.blend", "model"],
    ["video/mp4", "a.mp4", "video"],
    ["audio/wav", "a.wav", "audio"],
    ["application/octet-stream", "szene.tscn", "text"],
    ["application/octet-stream", "README.markdown", "text"],
    ["application/octet-stream", "README.MD", "text"],
    ["application/json", "a.json", "text"],
    ["application/zip", "a.zip", "other"],
    // Parameters and case of the MIME type do not matter.
    ["image/png; charset=binary", "a.dat", "image"],
    ["Application/JSON; charset=utf-8", "a.dat", "text"],
    ["MODEL/GLTF-BINARY", "a.bin", "model"],
    ["", "a.md", "text"],
    ["", "a.dat", "other"],
  ])("%j %s → %s", (mime, path, type) => {
    expect(deriveAssetType(mime, path)).toBe(type);
  });

  // A browser on Windows often names no type for `.flac`, `curl -T` sends `application/octet-stream`.
  const AUDIO_FILES = ["a.flac", "a.wav", "a.mp3", "a.ogg", "a.oga", "a.opus", "a.m4a", "a.aac"];
  test.each(
    AUDIO_FILES.flatMap((path) => [
      ["", path],
      ["application/octet-stream", path],
      ["application/octet-stream", path.replace("a.", "Laut.Take 2.").toUpperCase()],
    ]),
  )("%j %s → audio", (mime, path) => {
    expect(deriveAssetType(mime, path)).toBe("audio");
  });

  test.each([
    ["audio/x-flac", "a.dat"],
    ["audio/x-wav", "a.dat"],
    ["audio/flac", "a"],
    ["Audio/MPEG; charset=binary", "a.bin"],
  ])("%j %s → audio", (mime, path) => {
    expect(deriveAssetType(mime, path)).toBe("audio");
  });

  test("a named other type wins over the audio extension", () => {
    expect(deriveAssetType("video/ogg", "a.ogg")).toBe("video");
    expect(deriveAssetType("application/zip", "a.wav")).toBe("other");
    expect(deriveAssetType("", "wav")).toBe("other");
    expect(deriveAssetType("", "ordner.flac/datei")).toBe("other");
  });
});

describe("audioMimeOf", () => {
  test.each([
    ["take.flac", "audio/flac"],
    ["TAKE.WAV", "audio/wav"],
    ["a.mp3", "audio/mpeg"],
    ["a.ogg", "audio/ogg"],
    ["a.oga", "audio/ogg"],
    ["a.opus", "audio/ogg"],
    ["a.m4a", "audio/mp4"],
    ["a.aac", "audio/aac"],
    ["sounds/a.b.flac", "audio/flac"],
  ])("%s → %s", (path, mime) => {
    expect(audioMimeOf(path)).toBe(mime);
  });

  test.each(["a.png", "flac", "a.", "a.toString", "a.constructor", ""])(
    "%j → undefined",
    (path) => {
      expect(audioMimeOf(path)).toBeUndefined();
    },
  );
});

describe("PROJECT_COLORS (ADR 0029)", () => {
  test("ten distinct keys, in order of assignment", () => {
    expect(PROJECT_COLORS).toEqual([
      "amber",
      "teal",
      "violet",
      "cobalt",
      "rose",
      "sky",
      "orchid",
      "moss",
      "olive",
      "brick",
    ]);
    expect(new Set(PROJECT_COLORS).size).toBe(10);
  });
});

describe("nextProjectColor (ADR 0029)", () => {
  const next = (...used: ProjectColor[]) => nextProjectColor(used);

  test("without projects the first color, then the next in order", () => {
    expect(next()).toBe("amber");
    expect(next("amber")).toBe("teal");
    expect(next("amber", "teal")).toBe("violet");
    // Assigned one after another: every color exactly once, in palette order.
    const used: ProjectColor[] = [];
    for (const color of PROJECT_COLORS) {
      expect(nextProjectColor(used)).toBe(color);
      used.push(color);
    }
  });

  test("gaps: the first color in order that nobody uses, not the one after the last", () => {
    expect(next("teal")).toBe("amber");
    expect(next("amber", "violet")).toBe("teal");
    expect(next("amber", "teal", "cobalt")).toBe("violet");
    expect(next("brick")).toBe("amber");
    // A color used several times is used too, and the order of the list does not matter.
    expect(next("teal", "teal", "amber", "amber", "violet")).toBe("cobalt");
    expect(next("violet", "amber", "teal")).toBe("cobalt");
  });

  test("all taken: the least used one, on a tie the earlier one in order", () => {
    expect(nextProjectColor(PROJECT_COLORS)).toBe("amber");
    expect(next(...PROJECT_COLORS, "amber")).toBe("teal");
    expect(next(...PROJECT_COLORS, "amber", "teal")).toBe("violet");
    // All twice, only `moss` once: the rarest, even if it comes late in the order.
    const twice = PROJECT_COLORS.flatMap((color) => (color === "moss" ? [color] : [color, color]));
    expect(nextProjectColor(twice)).toBe("moss");
    // Two equally rare (`sky` and `olive` once, the others twice): the earlier one.
    const tie = PROJECT_COLORS.flatMap((color) =>
      color === "sky" || color === "olive" ? [color] : [color, color],
    );
    expect(nextProjectColor(tie)).toBe("sky");
  });

  test("does not change the input", () => {
    const used: readonly ProjectColor[] = Object.freeze(["teal", "amber", "teal"]);
    expect(nextProjectColor(used)).toBe("violet");
    expect(used).toEqual(["teal", "amber", "teal"]);
  });
});
