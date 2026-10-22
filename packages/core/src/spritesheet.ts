// Sprite-Sheets: Animationen als Raster in einem Bild (z. B. die Frames eines Videos aus ComfyUI). Konvention: Der
// Uploader gibt `metadata.spritesheet = { columns, rows, frames?, fps? }` mit; die Frames laufen zeilenweise von links
// oben. Raster lassen sich nicht zuverlässig erraten, darum gibt es keine Erkennung.
//
// Browserfest und ohne Zod (`@kiste/core/spritesheet`): Schon das Anlegen eines Zod-Objektschemas prüft mit
// `new Function`, ob es Code erzeugen darf, und das meldet die Content-Security-Policy der Weboberfläche als Verstoß. Das
// Schema für API und Prüfung beim Speichern steht in `spritesheet-schema.ts`.

/** Höchstzahl der Spalten bzw. Zeilen eines Rasters. */
export const SPRITESHEET_MAX_CELLS = 64;
/** Höchste Bildrate (Frames je Sekunde). */
export const SPRITESHEET_MAX_FPS = 120;
/** Bildrate, wenn `fps` fehlt. */
export const SPRITESHEET_DEFAULT_FPS = 24;

/** Das Raster eines Sprite-Sheets, wie es in `metadata.spritesheet` steht (Form: `SpriteSheetSchema`). */
export type SpriteSheet = { columns: number; rows: number; frames?: number; fps?: number };

/** Ein Raster mit allen Werten: `frames` und `fps` aufgelöst. */
export type ResolvedSpriteSheet = Required<SpriteSheet>;

const KEYS = new Set(["columns", "rows", "frames", "fps"]);
const intIn = (value: unknown, max: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;

/**
 * Ist `value` ein gültiges Raster (dieselben Regeln wie `SpriteSheetSchema`)? Der Test hält beide Prüfungen gleich.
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

/** Das Raster aus den Metadaten einer Version mit aufgelösten Standardwerten; `undefined`, wenn keins (gültiges) da ist. */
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

/** Ein Rechteck in Pixeln des Bildes. */
export type FrameRect = { x: number; y: number; w: number; h: number };

/**
 * Wo Frame `i` (ab 0, zeilenweise von links oben) in einem Bild von `width` × `height` Pixeln liegt. Die Kanten liegen auf
 * ganzen Pixeln (gerundet), damit nichts vom Nachbarn hineinblutet; geht die Teilung nicht auf, sind die Zellen um
 * höchstens ein Pixel verschieden groß und schließen lückenlos aneinander. `i` außerhalb `0 … frames − 1` läuft ringsum
 * (−1 ist der letzte Frame).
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
