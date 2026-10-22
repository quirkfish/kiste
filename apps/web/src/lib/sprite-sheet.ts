// Sprite-Sheets im Web: welche Version eins ist, welcher Frame gerade dran ist, und die Eingaben beim Nachtragen. Ohne
// React; Player, Kacheln und Formular stehen unter `components/sprite/`. Die Form des Rasters bestimmt
// `@kiste/core/spritesheet` (`metadata.spritesheet`).
import type { VersionFile } from "@kiste/api";
import {
  isSpriteSheet,
  type ResolvedSpriteSheet,
  SPRITESHEET_DEFAULT_FPS,
  SPRITESHEET_MAX_CELLS,
  SPRITESHEET_MAX_FPS,
  type SpriteSheet,
  spriteSheetOf,
} from "@kiste/core/spritesheet";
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

/** Hintergründe hinter einem Sprite mit Alpha. */
export const SPRITE_BACKGROUNDS = ["checker", "dark", "light"] as const;
export type SpriteBackground = (typeof SPRITE_BACKGROUNDS)[number];

/** Die Version, so weit es hier zählt: Metadaten und Dateien (wie `ViewerVersion`). */
type SheetVersion = {
  files: readonly Pick<VersionFile, "role" | "mime">[];
  metadata: Record<string, unknown>;
};

/** Lässt sich die Version als Sprite-Sheet abspielen? Ein Rasterbild, das der Browser zeigt (kein SVG). */
export function isSheetImage(version: SheetVersion): boolean {
  const file = viewableImage(version);
  return file !== undefined && !isSvg(file.mime);
}

/** Das Raster der Version, wenn sie ein abspielbares Bild mit gültigem `metadata.spritesheet` ist. */
export function versionSheet(version: SheetVersion): ResolvedSpriteSheet | undefined {
  return isSheetImage(version) ? spriteSheetOf(version.metadata) : undefined;
}

/**
 * Das Raster eines Treffers der Bibliothek (`SearchHit.spritesheet` der aktuellen Version), nur bei Bild-Assets; Sets
 * haben keine aktuelle Version zum Abspielen.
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

/** `n` auf `0 … count − 1` gebracht, ringsum (−1 ist der letzte). */
export const wrap = (n: number, count: number) => ((n % count) + count) % count;

/**
 * Der Frame zur Zeit `now` einer Uhr, die bei `epoch` mit Frame 0 begann (beides `performance.now()`). Alle Kacheln mit
 * derselben `epoch` laufen im selben Takt: „Alle abspielen“ startet sie gemeinsam.
 */
export function clockFrame(epoch: number, now: number, fps: number, frames: number): number {
  return wrap(Math.floor(((now - epoch) * fps) / 1000), frames);
}

/** Die Felder des Formulars „Als Sprite-Sheet abspielen“ als Text, wie sie in den Eingaben stehen. */
export type SheetFields = { columns: string; rows: string; frames: string; fps: string };

/** Die Felder zu einem Raster (zum Bearbeiten eines vorhandenen); ohne Raster ein leeres Formular mit 24 fps. */
export function sheetFields(sheet?: SpriteSheet): SheetFields {
  return {
    columns: sheet ? String(sheet.columns) : "",
    rows: sheet ? String(sheet.rows) : "",
    frames: sheet?.frames === undefined ? "" : String(sheet.frames),
    fps: String(sheet?.fps ?? SPRITESHEET_DEFAULT_FPS),
  };
}

/**
 * Das Raster aus den Feldern, wie es gespeichert wird: leere Felder für `frames` und `fps` fehlen (dann gelten die
 * Standardwerte); `undefined`, solange etwas fehlt oder nicht stimmt (dieselbe Prüfung wie beim Server).
 */
export function sheetFromFields(fields: SheetFields): SpriteSheet | undefined {
  const number = (text: string) => (text.trim() === "" ? undefined : Number(text));
  const candidate = {
    columns: number(fields.columns),
    rows: number(fields.rows),
    ...(number(fields.frames) === undefined ? {} : { frames: number(fields.frames) }),
    ...(number(fields.fps) === undefined ? {} : { fps: number(fields.fps) }),
  };
  // Ohne Zod (`isSpriteSheet`): Dessen Objektprüfung braucht `eval`, das die Content-Security-Policy verbietet.
  return isSpriteSheet(candidate) ? candidate : undefined;
}

/** Grenzen der Felder für die Eingaben (`min`/`max`). */
export const FIELD_LIMITS = {
  columns: { min: 1, max: SPRITESHEET_MAX_CELLS },
  rows: { min: 1, max: SPRITESHEET_MAX_CELLS },
  fps: { min: 1, max: SPRITESHEET_MAX_FPS },
} as const;

/** Möchte der Mensch keine Bewegung von selbst (`prefers-reduced-motion`)? Ohne `matchMedia` (jsdom): nein. */
export const prefersReducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
