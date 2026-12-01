// Sprite sheets: animations as a grid in one image (e.g. the frames of a video from ComfyUI). Convention: the uploader
// supplies `metadata.spritesheet = { columns, rows, frames?, fps? }`; frames run row by row from the top left. Grids
// cannot be guessed reliably, so there is no detection.
//
// Browser-safe and without Zod (`@kiste/core/spritesheet`): merely creating a Zod object schema checks with
// `new Function` whether it may generate code, and the web UI's Content Security Policy reports that as a violation. The
// schema for the API and the check on save is in `spritesheet-schema.ts`.

/** Maximum number of columns or rows of a grid. */
export const SPRITESHEET_MAX_CELLS = 64;
/** Maximum frame rate (frames per second). */
export const SPRITESHEET_MAX_FPS = 120;
/** Frame rate if `fps` is missing. */
export const SPRITESHEET_DEFAULT_FPS = 24;

/** The grid of a sprite sheet as stored in `metadata.spritesheet` (shape: `SpriteSheetSchema`). */
export type SpriteSheet = { columns: number; rows: number; frames?: number; fps?: number };

/** A grid with all values: `frames` and `fps` resolved. */
export type ResolvedSpriteSheet = Required<SpriteSheet>;

const KEYS = new Set(["columns", "rows", "frames", "fps"]);
const intIn = (value: unknown, max: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;

/**
 * Is `value` a valid grid (same rules as `SpriteSheetSchema`)? The test keeps both checks in line.
 */
export function isSpriteSheet(value: unknown): value is SpriteSheet {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const sheet = value as Record<string, unknown>;
  if (Object.keys(sheet).some((key) => !KEYS.has(key))) return false;
  const { columns, rows, frames, fps } = sheet;
  if (!intIn(columns, SPRITESHEET_MAX_CELLS) || !intIn(rows, SPRITESHEET_MAX_CELLS)) return false;
  if (frames !== undefined && !intIn(frames, (columns as number) * (rows as number))) return false;
  return (
    fps === undefined ||
    (typeof fps === "number" && Number.isFinite(fps) && fps >= 1 && fps <= SPRITESHEET_MAX_FPS)
  );
}

/** The grid from a version's metadata with resolved defaults; `undefined` if there is no (valid) one. */
export function spriteSheetOf(
  metadata: Record<string, unknown> | null | undefined,
): ResolvedSpriteSheet | undefined {
  const value = metadata?.spritesheet;
  if (!isSpriteSheet(value)) return undefined;
  const { columns, rows, frames, fps } = value;
  return {
    columns,
    rows,
    frames: frames ?? columns * rows,
    fps: fps ?? SPRITESHEET_DEFAULT_FPS,
  };
}

/** A rectangle in pixels of the image. */
export type FrameRect = { x: number; y: number; w: number; h: number };

/**
 * Where frame `i` (from 0, row by row from the top left) lies in an image of `width` × `height` pixels. Edges lie on
 * whole pixels (rounded) so nothing bleeds in from the neighbor; if the division is not even, cells differ in size by
 * at most one pixel and fit together without gaps. `i` outside `0 … frames − 1` wraps around (−1 is the last frame).
 */
export function frameRect(
  sheet: Pick<SpriteSheet, "columns" | "rows" | "frames">,
  width: number,
  height: number,
  i: number,
): FrameRect {
  const frames = sheet.frames ?? sheet.columns * sheet.rows;
  const index = ((Math.trunc(i) % frames) + frames) % frames;
  const column = index % sheet.columns;
  const row = Math.floor(index / sheet.columns);
  const edge = (n: number, count: number, size: number) => Math.round((n * size) / count);
  const x = edge(column, sheet.columns, width);
  const y = edge(row, sheet.rows, height);
  return {
    x,
    y,
    w: edge(column + 1, sheet.columns, width) - x,
    h: edge(row + 1, sheet.rows, height) - y,
  };
}
