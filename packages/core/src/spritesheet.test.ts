import { describe, expect, test } from "vitest";
import { DomainError } from "./index.ts";
import { frameRect, isSpriteSheet, SPRITESHEET_DEFAULT_FPS, spriteSheetOf } from "./spritesheet.ts";
import { checkMetadata, parseSpriteSheet, SpriteSheetSchema } from "./spritesheet-schema.ts";

describe("SpriteSheetSchema", () => {
  test.each([
    { columns: 1, rows: 1 },
    { columns: 64, rows: 64 },
    { columns: 4, rows: 4, frames: 16, fps: 24 },
    { columns: 4, rows: 4, frames: 13 },
    { columns: 8, rows: 2, fps: 1 },
    { columns: 8, rows: 2, fps: 120 },
    { columns: 8, rows: 2, fps: 12.5 },
  ])("gültig: %j", (sheet) => {
    expect(parseSpriteSheet(sheet)).toEqual(sheet);
  });

  test.each([
    [{ columns: 0, rows: 4 }, "columns muss eine ganze Zahl von 1 bis 64 sein"],
    [{ columns: 65, rows: 4 }, "columns muss eine ganze Zahl von 1 bis 64 sein"],
    [{ columns: 2.5, rows: 4 }, "columns muss eine ganze Zahl von 1 bis 64 sein"],
    [{ columns: "4", rows: 4 }, "columns muss eine ganze Zahl von 1 bis 64 sein"],
    [{ columns: 4 }, "rows muss eine ganze Zahl von 1 bis 64 sein"],
    [{ columns: 4, rows: 4, frames: 17 }, "frames darf höchstens columns·rows sein"],
    [{ columns: 4, rows: 4, frames: 0 }, "frames muss eine ganze Zahl ab 1 sein"],
    [{ columns: 4, rows: 4, fps: 0 }, "fps muss eine Zahl von 1 bis 120 sein"],
    [{ columns: 4, rows: 4, fps: 121 }, "fps muss eine Zahl von 1 bis 120 sein"],
    [{ columns: 4, rows: 4, cols: 4 }, "kennt cols nicht"],
    [null, "Ungültiges metadata.spritesheet"],
    ["4x4", "Ungültiges metadata.spritesheet"],
  ])("ungültig: %j", (sheet, message) => {
    let error: unknown;
    try {
      parseSpriteSheet(sheet);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("invalid");
    expect((error as DomainError).message).toContain(message);
  });
});

test("isSpriteSheet (ohne Zod, für den Browser) urteilt wie das Schema", () => {
  const cases: unknown[] = [
    { columns: 1, rows: 1 },
    { columns: 64, rows: 64, frames: 4096, fps: 120 },
    { columns: 4, rows: 4, frames: 13, fps: 12.5 },
    { columns: 0, rows: 4 },
    { columns: 65, rows: 4 },
    { columns: 2.5, rows: 4 },
    { columns: "4", rows: 4 },
    { columns: 4 },
    { columns: 4, rows: 4, frames: 17 },
    { columns: 4, rows: 4, frames: 0 },
    { columns: 4, rows: 4, frames: 2.5 },
    { columns: 4, rows: 4, fps: 0.5 },
    { columns: 4, rows: 4, fps: 121 },
    { columns: 4, rows: 4, fps: Number.NaN },
    { columns: 4, rows: 4, fps: Number.POSITIVE_INFINITY },
    { columns: Number.NaN, rows: 4 },
    { columns: 4, rows: 4, cols: 4 },
    { columns: 4, rows: 4, frames: undefined },
    [4, 4],
    null,
    undefined,
    "4x4",
  ];
  for (const value of cases) {
    expect(isSpriteSheet(value), JSON.stringify(value)).toBe(
      SpriteSheetSchema.safeParse(value).success,
    );
  }
});

describe("checkMetadata", () => {
  test("ohne Raster ist alles frei; mit Raster muss es stimmen", () => {
    expect(() => checkMetadata(undefined)).not.toThrow();
    expect(() => checkMetadata({ farbe: "rot", spritesheet: undefined })).not.toThrow();
    expect(() => checkMetadata({ spritesheet: { columns: 2, rows: 2 } })).not.toThrow();
    expect(() => checkMetadata({ spritesheet: { columns: 2, rows: 2, frames: 5 } })).toThrow(
      DomainError,
    );
    expect(() => checkMetadata({ spritesheet: null })).toThrow(DomainError);
  });
});

describe("spriteSheetOf", () => {
  test("löst die Standardwerte auf", () => {
    expect(spriteSheetOf({ spritesheet: { columns: 4, rows: 2 } })).toEqual({
      columns: 4,
      rows: 2,
      frames: 8,
      fps: SPRITESHEET_DEFAULT_FPS,
    });
    expect(spriteSheetOf({ spritesheet: { columns: 4, rows: 2, frames: 5, fps: 8 } })).toEqual({
      columns: 4,
      rows: 2,
      frames: 5,
      fps: 8,
    });
  });

  test("ohne oder mit ungültigem Raster: undefined", () => {
    expect(spriteSheetOf(undefined)).toBeUndefined();
    expect(spriteSheetOf(null)).toBeUndefined();
    expect(spriteSheetOf({})).toBeUndefined();
    expect(spriteSheetOf({ spritesheet: { columns: 0, rows: 2 } })).toBeUndefined();
  });
});

describe("frameRect", () => {
  const sheet = { columns: 4, rows: 4 };
  test.each([
    // [Frame, erwartetes Rechteck] in einem Bild von 64 × 64 Pixeln: Zellen zu 16 × 16
    [0, { x: 0, y: 0, w: 16, h: 16 }],
    [3, { x: 48, y: 0, w: 16, h: 16 }],
    [4, { x: 0, y: 16, w: 16, h: 16 }],
    [15, { x: 48, y: 48, w: 16, h: 16 }],
    // Ringsum: 16 ist wieder der erste, −1 der letzte
    [16, { x: 0, y: 0, w: 16, h: 16 }],
    [-1, { x: 48, y: 48, w: 16, h: 16 }],
  ])("4 × 4, Frame %i", (i, rect) => {
    expect(frameRect(sheet, 64, 64, i)).toEqual(rect);
  });

  test("frames < columns·rows: der letzte Frame ist frames − 1, danach geht es von vorn los", () => {
    const partial = { columns: 4, rows: 4, frames: 13 };
    expect(frameRect(partial, 64, 64, 12)).toEqual({ x: 0, y: 48, w: 16, h: 16 });
    expect(frameRect(partial, 64, 64, 13)).toEqual({ x: 0, y: 0, w: 16, h: 16 });
    expect(frameRect(partial, 64, 64, -1)).toEqual({ x: 0, y: 48, w: 16, h: 16 });
  });

  test("Teilung geht nicht auf: ganze Pixel, lückenlos, bis zum Rand", () => {
    const odd = { columns: 3, rows: 1 };
    const rects = [0, 1, 2].map((i) => frameRect(odd, 100, 10, i));
    expect(rects).toEqual([
      { x: 0, y: 0, w: 33, h: 10 },
      { x: 33, y: 0, w: 34, h: 10 },
      { x: 67, y: 0, w: 33, h: 10 },
    ]);
    expect(rects.reduce((sum, r) => sum + r.w, 0)).toBe(100);
  });

  test("ein Raster aus einer Zelle ist das ganze Bild", () => {
    expect(frameRect({ columns: 1, rows: 1 }, 2048, 1024, 5)).toEqual({
      x: 0,
      y: 0,
      w: 2048,
      h: 1024,
    });
  });
});
