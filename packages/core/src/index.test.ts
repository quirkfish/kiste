import { describe, expect, test } from "vitest";
import { deriveAssetType, newId, slugify } from "./index.ts";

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

describe("deriveAssetType", () => {
  test.each([
    ["image/png", "a.png", "image"],
    ["model/gltf-binary", "a.glb", "model"],
    ["application/octet-stream", "schiff.blend", "model"],
    ["video/mp4", "a.mp4", "video"],
    ["audio/wav", "a.wav", "audio"],
    ["application/octet-stream", "szene.tscn", "text"],
    ["application/json", "a.json", "text"],
    ["application/zip", "a.zip", "other"],
  ])("%s %s → %s", (mime, path, type) => {
    expect(deriveAssetType(mime, path)).toBe(type);
  });
});
