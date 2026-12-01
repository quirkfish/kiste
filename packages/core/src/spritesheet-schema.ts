// The Zod schema of a sprite sheet grid (`metadata.spritesheet`) and the check on save; only for server and core, not
// for the web UI (see `spritesheet.ts`).
import { z } from "zod";
import { DomainError } from "./index.ts";
import {
  SPRITESHEET_DEFAULT_FPS,
  SPRITESHEET_MAX_CELLS,
  SPRITESHEET_MAX_FPS,
  type SpriteSheet,
} from "./spritesheet.ts";

const cells = (what: string) => {
  const message = `${what} must be an integer from 1 to ${SPRITESHEET_MAX_CELLS}`;
  return z
    .number({ error: message })
    .int(message)
    .min(1, message)
    .max(SPRITESHEET_MAX_CELLS, message);
};

/** The grid of a sprite sheet as stored in `metadata.spritesheet` (API shape); `isSpriteSheet` checks the same without Zod. */
export const SpriteSheetSchema = z
  .object({
    columns: cells("columns").describe("Columns of the grid"),
    rows: cells("rows").describe("Rows of the grid"),
    frames: z
      .number({ error: "frames must be an integer of at least 1" })
      .int("frames must be an integer of at least 1")
      .min(1, "frames must be an integer of at least 1")
      .optional()
      .describe(
        "Number of frames, at most columns·rows; columns·rows if omitted (the last cells may be empty)",
      ),
    fps: z
      .number({ error: `fps must be a number from 1 to ${SPRITESHEET_MAX_FPS}` })
      .min(1, `fps must be a number from 1 to ${SPRITESHEET_MAX_FPS}`)
      .max(SPRITESHEET_MAX_FPS, `fps must be a number from 1 to ${SPRITESHEET_MAX_FPS}`)
      .optional()
      .describe(`Frame rate in frames per second; ${SPRITESHEET_DEFAULT_FPS} if omitted`),
  })
  .strict()
  .refine((s) => s.frames === undefined || s.frames <= s.columns * s.rows, {
    message: "frames may be at most columns·rows",
    path: ["frames"],
  });
type Issue = { code: string; path: PropertyKey[]; message: string; keys?: string[] };

/** The message for errors of `SpriteSheetSchema`, for humans and agents. */
export function spriteSheetMessage(issues: readonly Issue[]): string {
  const parts = issues.map(({ code, message, keys }) =>
    code === "unrecognized_keys" ? `does not know ${keys?.join(", ")}` : message,
  );
  return `Invalid metadata.spritesheet: ${parts.join("; ")}`;
}

/** Checks a grid (e.g. from a request); `invalid` with a message saying what is wrong. */
export function parseSpriteSheet(value: unknown): SpriteSheet {
  const result = SpriteSheetSchema.safeParse(value);
  if (result.success) return result.data;
  throw new DomainError("invalid", spriteSheetMessage(result.error.issues));
}

/**
 * Checks a version's user metadata on save: if it contains `spritesheet`, it must be a valid grid (otherwise
 * `invalid`). Everything else is free.
 */
export function checkMetadata(metadata: Record<string, unknown> | undefined) {
  if (metadata && metadata.spritesheet !== undefined) parseSpriteSheet(metadata.spritesheet);
}
