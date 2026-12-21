// Sprite sheets on the web: which version is one, which frame is current, and the input when adding one later. No React;
// player, tiles and form live in `components/sprite/`. The shape of the grid is defined by `@kiste/core/spritesheet`
// (`metadata.spritesheet`).

import {
  isSpriteSheet,
  type ResolvedSpriteSheet,
  SPRITESHEET_DEFAULT_FPS,
  SPRITESHEET_MAX_CELLS,
  SPRITESHEET_MAX_FPS,
  type SpriteSheet,
  spriteSheetOf,
} from "@kiste/core/spritesheet";
import type { VersionFile } from "@quirkfish/kiste-api";
import { isSvg, viewableImage } from "@/lib/version-info";

export {
  frameRect,
  type ResolvedSpriteSheet,
  SPRITESHEET_DEFAULT_FPS,
  SPRITESHEET_MAX_CELLS,
  SPRITESHEET_MAX_FPS,
  type SpriteSheet,
  spriteSheetOf,
} from "@kiste/core/spritesheet";

/** Backgrounds behind a sprite with alpha. */
export const SPRITE_BACKGROUNDS = ["checker", "dark", "light"] as const;
export type SpriteBackground = (typeof SPRITE_BACKGROUNDS)[number];

/** The version, as far as it matters here: metadata and files (like `ViewerVersion`). */
type SheetVersion = {
  files: readonly Pick<VersionFile, "role" | "mime">[];
  metadata: Record<string, unknown>;
};

/** Can the version be played as a sprite sheet? A raster image the browser displays (not SVG). */
export function isSheetImage(version: SheetVersion): boolean {
  const file = viewableImage(version);
  return file !== undefined && !isSvg(file.mime);
}

/** The version's grid if it is a playable image with a valid `metadata.spritesheet`. */
export function versionSheet(version: SheetVersion): ResolvedSpriteSheet | undefined {
  return isSheetImage(version) ? spriteSheetOf(version.metadata) : undefined;
}

/**
 * The grid of a library result (`SearchHit.spritesheet` of the current version), for image assets only; sets have no
 * current version to play.
 */
export function hitSheet(hit: {
  kind: string;
  type: string;
  spritesheet?: SpriteSheet;
}): ResolvedSpriteSheet | undefined {
  return hit.kind === "asset" && hit.type === "image"
    ? spriteSheetOf({ spritesheet: hit.spritesheet })
    : undefined;
}

/** `n` wrapped to `0 … count − 1` (−1 is the last). */
export const wrap = (n: number, count: number) => ((n % count) + count) % count;

/**
 * The frame at time `now` of a clock that started with frame 0 at `epoch` (both `performance.now()`). All tiles with the
 * same `epoch` run in step: "Play all" starts them together.
 */
export function clockFrame(epoch: number, now: number, fps: number, frames: number): number {
  return wrap(Math.floor(((now - epoch) * fps) / 1000), frames);
}

/** The fields of the "Play as sprite sheet" form as text, as they are in the inputs. */
export type SheetFields = { columns: string; rows: string; frames: string; fps: string };

/** The fields for a grid (to edit an existing one); without a grid an empty form with 24 fps. */
export function sheetFields(sheet?: SpriteSheet): SheetFields {
  return {
    columns: sheet ? String(sheet.columns) : "",
    rows: sheet ? String(sheet.rows) : "",
    frames: sheet?.frames === undefined ? "" : String(sheet.frames),
    fps: String(sheet?.fps ?? SPRITESHEET_DEFAULT_FPS),
  };
}

/**
 * The grid from the fields as it is stored: empty fields for `frames` and `fps` are omitted (then the defaults apply);
 * `undefined` while something is missing or wrong (the same check as on the server).
 */
export function sheetFromFields(fields: SheetFields): SpriteSheet | undefined {
  const number = (text: string) => (text.trim() === "" ? undefined : Number(text));
  const candidate = {
    columns: number(fields.columns),
    rows: number(fields.rows),
    ...(number(fields.frames) === undefined ? {} : { frames: number(fields.frames) }),
    ...(number(fields.fps) === undefined ? {} : { fps: number(fields.fps) }),
  };
  // Without Zod (`isSpriteSheet`): its object check needs `eval`, which the Content Security Policy forbids.
  return isSpriteSheet(candidate) ? candidate : undefined;
}

/** Field limits for the inputs (`min`/`max`). */
export const FIELD_LIMITS = {
  columns: { min: 1, max: SPRITESHEET_MAX_CELLS },
  rows: { min: 1, max: SPRITESHEET_MAX_CELLS },
  fps: { min: 1, max: SPRITESHEET_MAX_FPS },
} as const;

/** Does the person want no motion on its own (`prefers-reduced-motion`)? Without `matchMedia` (jsdom): no. */
export const prefersReducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
