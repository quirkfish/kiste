import { describe, expect, test } from "vitest";
import { newId, slugify } from "./index.ts";

describe("newId", () => {
  test("liefert UUIDv7", () => {
    expect(newId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  test("ist zeitlich sortierbar", () => {
    const ids = [newId(1_000), newId(2_000), newId(1_700_000_000_000)];
    expect([...ids].sort()).toEqual(ids);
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
