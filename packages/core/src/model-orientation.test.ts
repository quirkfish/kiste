import { describe, expect, test } from "vitest";
import { DomainError, isViewableModel, meshFormat } from "./index.ts";
import { isModelOrientation, modelOrientationOf, sizeInMeters } from "./model-orientation.ts";
import {
  checkModelOrientation,
  ModelOrientationSchema,
  parseModelOrientation,
} from "./model-orientation-schema.ts";

describe("ModelOrientationSchema", () => {
  test.each([
    { up: "z", unit: "mm" },
    { up: "y", unit: "m" },
    { unit: "in" },
    { up: "z" },
    { unit: "cm" },
    {},
  ])("gültig: %j", (value) => {
    expect(parseModelOrientation(value)).toEqual(value);
  });

  test.each([
    [{ up: "x" }, 'up muss "y" oder "z" sein'],
    [{ up: "Z" }, 'up muss "y" oder "z" sein'],
    [{ unit: "km" }, 'unit muss "mm", "cm", "m" oder "in" sein'],
    [{ unit: 1 }, 'unit muss "mm", "cm", "m" oder "in" sein'],
    [{ up: "z", scale: 2 }, "kennt scale nicht"],
    [null, "Ungültiges metadata.model"],
    ["mm", "Ungültiges metadata.model"],
  ])("ungültig: %j", (value, message) => {
    let error: unknown;
    try {
      parseModelOrientation(value);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("invalid");
    expect((error as DomainError).message).toContain(message);
  });
});

test("isModelOrientation (ohne Zod, für den Browser) urteilt wie das Schema", () => {
  const cases: unknown[] = [
    { up: "z", unit: "mm" },
    { up: "y" },
    { unit: "in" },
    {},
    { up: "x" },
    { up: "Z" },
    { unit: "km" },
    { unit: "toString" },
    { unit: "__proto__" },
    { up: "z", unit: undefined },
    { up: "z", extra: 1 },
    ["z", "mm"],
    null,
    undefined,
    "mm",
  ];
  for (const value of cases) {
    expect(isModelOrientation(value), JSON.stringify(value)).toBe(
      ModelOrientationSchema.safeParse(value).success,
    );
  }
});

test("checkModelOrientation: ohne `model` ist alles frei, mit muss es stimmen", () => {
  expect(() => checkModelOrientation(undefined)).not.toThrow();
  expect(() => checkModelOrientation({ farbe: "rot" })).not.toThrow();
  expect(() => checkModelOrientation({ model: { up: "z", unit: "mm" } })).not.toThrow();
  expect(() => checkModelOrientation({ model: "sdxl" })).toThrow(
    expect.objectContaining({ code: "invalid" }),
  );
});

test("modelOrientationOf: Standard Y oben und Meter, wenn nichts (Gültiges) dasteht", () => {
  expect(modelOrientationOf(undefined)).toEqual({ up: "y", unit: "m", given: false });
  expect(modelOrientationOf({ model: "sdxl" })).toEqual({ up: "y", unit: "m", given: false });
  expect(modelOrientationOf({ model: {} })).toEqual({ up: "y", unit: "m", given: false });
  expect(modelOrientationOf({ model: { up: "z", unit: "mm" } })).toEqual({
    up: "z",
    unit: "mm",
    given: true,
  });
  expect(modelOrientationOf({ model: { unit: "cm" } })).toEqual({
    up: "y",
    unit: "cm",
    given: true,
  });
});

test("sizeInMeters: Einheit umrechnen, bei Z oben Höhe und Tiefe tauschen", () => {
  const [w, h, d] = sizeInMeters([25, 20, 41.3], { up: "z", unit: "mm" });
  expect(w).toBeCloseTo(0.025, 10);
  expect(h).toBeCloseTo(0.0413, 10);
  expect(d).toBeCloseTo(0.02, 10);
  expect(sizeInMeters([2, 1, 0.5], { up: "y", unit: "m" })).toEqual([2, 1, 0.5]);
  expect(sizeInMeters([1, 2, 4], { up: "y", unit: "in" })).toEqual([0.0254, 0.0508, 0.1016]);
});

test("meshFormat und isViewableModel: Endung oder MIME-Typ", () => {
  expect(meshFormat({ path: "a.OBJ", mime: "application/octet-stream" })).toBe("obj");
  expect(meshFormat({ path: "a.stl", mime: "" })).toBe("stl");
  expect(meshFormat({ path: "a", mime: "model/obj" })).toBe("obj");
  expect(meshFormat({ path: "a", mime: "application/sla" })).toBe("stl");
  expect(meshFormat({ path: "a.fbx", mime: "application/octet-stream" })).toBeUndefined();
  expect(isViewableModel({ path: "a.glb", mime: "" })).toBe(true);
  expect(isViewableModel({ path: "a.obj", mime: "" })).toBe(true);
  expect(isViewableModel({ path: "a.blend", mime: "" })).toBe(false);
});
