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
  ])("valid: %j", (sheet) => {
    expect(parseSpriteSheet(sheet)).toEqual(sheet);
  });

  test.each([
    [{ columns: 0, rows: 4 }, "columns must be an integer from 1 to 64"],
    [{ columns: 65, rows: 4 }, "columns must be an integer from 1 to 64"],
    [{ columns: 2.5, rows: 4 }, "columns must be an integer from 1 to 64"],
    [{ columns: "4", rows: 4 }, "columns must be an integer from 1 to 64"],
    [{ columns: 4 }, "rows must be an integer from 1 to 64"],
    [{ columns: 4, rows: 4, frames: 17 }, "frames may be at most columns·rows"],
    [{ columns: 4, rows: 4, frames: 0 }, "frames must be an integer of at least 1"],
    [{ columns: 4, rows: 4, fps: 0 }, "fps must be a number from 1 to 120"],
    [{ columns: 4, rows: 4, fps: 121 }, "fps must be a number from 1 to 120"],
    [{ columns: 4, rows: 4, cols: 4 }, "does not know cols"],
    [null, "Invalid metadata.spritesheet"],
    ["4x4", "Invalid metadata.spritesheet"],
  ])("invalid: %j", (sheet, message) => {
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

test("isSpriteSheet (without Zod, for the browser) judges like the schema", () => {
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
  test("without a grid anything goes; with a grid it must be valid", () => {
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
  test("resolves the defaults", () => {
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

  test("without or with an invalid grid: undefined", () => {
    expect(spriteSheetOf(undefined)).toBeUndefined();
    expect(spriteSheetOf(null)).toBeUndefined();
    expect(spriteSheetOf({})).toBeUndefined();
    expect(spriteSheetOf({ spritesheet: { columns: 0, rows: 2 } })).toBeUndefined();
  });
});

describe("frameRect", () => {
  const sheet = { columns: 4, rows: 4 };
  test.each([
    // [frame, expected rectangle] in an image of 64 × 64 pixels: cells of 16 × 16
    [0, { x: 0, y: 0, w: 16, h: 16 }],
    [3, { x: 48, y: 0, w: 16, h: 16 }],
    [4, { x: 0, y: 16, w: 16, h: 16 }],
    [15, { x: 48, y: 48, w: 16, h: 16 }],
    // Wrapping: 16 is the first again, −1 the last
    [16, { x: 0, y: 0, w: 16, h: 16 }],
    [-1, { x: 48, y: 48, w: 16, h: 16 }],
  ])("4 × 4, Frame %i", (i, rect) => {
    expect(frameRect(sheet, 64, 64, i)).toEqual(rect);
  });

  test("frames < columns·rows: the last frame is frames − 1, then it starts over", () => {
    const partial = { columns: 4, rows: 4, frames: 13 };
    expect(frameRect(partial, 64, 64, 12)).toEqual({ x: 0, y: 48, w: 16, h: 16 });
    expect(frameRect(partial, 64, 64, 13)).toEqual({ x: 0, y: 0, w: 16, h: 16 });
    expect(frameRect(partial, 64, 64, -1)).toEqual({ x: 0, y: 48, w: 16, h: 16 });
  });

  test("uneven division: whole pixels, no gaps, up to the edge", () => {
    const odd = { columns: 3, rows: 1 };
    const rects = [0, 1, 2].map((i) => frameRect(odd, 100, 10, i));
    expect(rects).toEqual([
      { x: 0, y: 0, w: 33, h: 10 },
      { x: 33, y: 0, w: 34, h: 10 },
      { x: 67, y: 0, w: 33, h: 10 },
    ]);
    expect(rects.reduce((sum, r) => sum + r.w, 0)).toBe(100);
  });

  test("a grid of one cell is the whole image", () => {
    expect(frameRect({ columns: 1, rows: 1 }, 2048, 1024, 5)).toEqual({
      x: 0,
      y: 0,
      w: 2048,
      h: 1024,
    });
  });
});
