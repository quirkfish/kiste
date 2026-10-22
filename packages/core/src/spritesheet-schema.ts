// Das Zod-Schema eines Sprite-Sheet-Rasters (`metadata.spritesheet`) und die Prüfung beim Speichern; nur für Server und
// Kern, nicht für die Weboberfläche (siehe `spritesheet.ts`).
import { z } from "zod";
import { DomainError } from "./index.ts";
import {
  SPRITESHEET_DEFAULT_FPS,
  SPRITESHEET_MAX_CELLS,
  SPRITESHEET_MAX_FPS,
  type SpriteSheet,
} from "./spritesheet.ts";

const cells = (what: string) => {
  const message = `${what} muss eine ganze Zahl von 1 bis ${SPRITESHEET_MAX_CELLS} sein`;
  return z
    .number({ error: message })
    .int(message)
    .min(1, message)
    .max(SPRITESHEET_MAX_CELLS, message);
};

/** Das Raster eines Sprite-Sheets, wie es in `metadata.spritesheet` steht (Form der API); `isSpriteSheet` prüft dasselbe ohne Zod. */
export const SpriteSheetSchema = z
  .object({
    columns: cells("columns").describe("Spalten des Rasters"),
    rows: cells("rows").describe("Zeilen des Rasters"),
    frames: z
      .number({ error: "frames muss eine ganze Zahl ab 1 sein" })
      .int("frames muss eine ganze Zahl ab 1 sein")
      .min(1, "frames muss eine ganze Zahl ab 1 sein")
      .optional()
      .describe(
        "Zahl der Frames, höchstens columns·rows; ohne Angabe columns·rows (die letzten Zellen dürfen leer sein)",
      ),
    fps: z
      .number({ error: `fps muss eine Zahl von 1 bis ${SPRITESHEET_MAX_FPS} sein` })
      .min(1, `fps muss eine Zahl von 1 bis ${SPRITESHEET_MAX_FPS} sein`)
      .max(SPRITESHEET_MAX_FPS, `fps muss eine Zahl von 1 bis ${SPRITESHEET_MAX_FPS} sein`)
      .optional()
      .describe(`Bildrate in Frames je Sekunde; ohne Angabe ${SPRITESHEET_DEFAULT_FPS}`),
  })
  .strict()
  .refine((s) => s.frames === undefined || s.frames <= s.columns * s.rows, {
    message: "frames darf höchstens columns·rows sein",
    path: ["frames"],
  });
type Issue = { code: string; path: PropertyKey[]; message: string; keys?: string[] };

/** Die Meldung zu den Fehlern von `SpriteSheetSchema`, für Menschen und Agenten. */
export function spriteSheetMessage(issues: readonly Issue[]): string {
  const parts = issues.map(({ code, message, keys }) =>
    code === "unrecognized_keys" ? `kennt ${keys?.join(", ")} nicht` : message,
  );
  return `Ungültiges metadata.spritesheet: ${parts.join("; ")}`;
}

/** Prüft ein Raster (z. B. aus einer Anfrage); `invalid` mit einer Meldung, was nicht stimmt. */
export function parseSpriteSheet(value: unknown): SpriteSheet {
  const result = SpriteSheetSchema.safeParse(value);
  if (result.success) return result.data;
  throw new DomainError("invalid", spriteSheetMessage(result.error.issues));
}

/**
 * Prüft die Nutzer-Metadaten einer Version beim Speichern: Steht `spritesheet` darin, muss es ein gültiges Raster sein
 * (sonst `invalid`). Alles andere bleibt frei.
 */
export function checkMetadata(metadata: Record<string, unknown> | undefined) {
  if (metadata && metadata.spritesheet !== undefined) parseSpriteSheet(metadata.spritesheet);
}
