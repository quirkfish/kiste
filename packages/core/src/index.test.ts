import { describe, expect, test } from "vitest";
import { deriveAssetType, gltfFormat, isGltf, newId, normalizeMime, slugify } from "./index.ts";

describe("newId", () => {
  test("liefert UUIDv7", () => {
    expect(newId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  test("ist streng aufsteigend, auch viele pro Millisekunde", () => {
    const ids = Array.from({ length: 10_000 }, () => newId());
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("slugify", () => {
  test.each([
    ["Bergeschlepper Rumpf", "bergeschlepper-rumpf"],
    ["Größe & Übermaß", "groesse-uebermass"],
    ["  Café  Noir!! ", "cafe-noir"],
    ["***", "item"],
    ["a".repeat(80), "a".repeat(64)],
  ])("%s → %s", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});

describe("normalizeMime", () => {
  test.each([
    ["image/png", "image/png"],
    ["image/png; charset=binary", "image/png"],
    ["image/png;charset=binary", "image/png"],
    ["image/svg+xml;charset=utf-8", "image/svg+xml"],
    // Schreibweise und Leerraum
    ["IMAGE/PNG", "image/png"],
    [" Image/PNG ; charset=binary", "image/png"],
    ["\tText/Markdown\t", "text/markdown"],
    ["Model/glTF+JSON; charset=utf-8", "model/gltf+json"],
    // Parameter mit Semikolon in Anführungszeichen ändern nichts: Es zählt der Teil vor dem ersten `;`.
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

  test("ist idempotent", () => {
    for (const value of ["Image/PNG; charset=binary", "", "x", "text/plain"]) {
      expect(normalizeMime(normalizeMime(value))).toBe(normalizeMime(value));
    }
  });
});

describe("gltfFormat und isGltf", () => {
  const file = (path: string, mime = "application/octet-stream") => ({ path, mime });

  test.each([
    // Die Endung entscheidet, in jeder Schreibweise und mit Verzeichnis.
    ["hull.glb", "application/octet-stream", "glb"],
    ["models/Hull.GLTF", "application/octet-stream", "gltf"],
    ["hull.glb", "model/gltf+json", "glb"],
    // Ohne passende Endung der MIME-Typ, auch mit Parametern und in anderer Schreibweise.
    ["hull.bin", "model/gltf-binary", "glb"],
    ["hull", "Model/glTF+JSON; charset=utf-8", "gltf"],
    ["hull.glb.bak", "model/gltf-binary", "glb"],
  ])("%s mit %s ist %s", (path, mime, format) => {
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
  ])("%s mit %j ist kein glTF", (path, mime) => {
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
    // Parameter und Schreibweise des MIME-Typs zählen nicht.
    ["image/png; charset=binary", "a.dat", "image"],
    ["Application/JSON; charset=utf-8", "a.dat", "text"],
    ["MODEL/GLTF-BINARY", "a.bin", "model"],
    ["", "a.md", "text"],
    ["", "a.dat", "other"],
  ])("%j %s → %s", (mime, path, type) => {
    expect(deriveAssetType(mime, path)).toBe(type);
  });
});
