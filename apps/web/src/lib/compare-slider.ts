// Rechnen für die Trennlinie des Bildvergleichs, ohne DOM. Die Lage ist ein Anteil von 0 bis 1 der sichtbaren
// Bildfläche (`visibleRect`), nicht des Rahmens: Links davon ist die erste Version zu sehen, rechts die zweite.
// So bewegt jeder Schritt der Linie das Bild, auch wenn es schmaler ist als der Rahmen.
import type { Size, View } from "@/lib/image-view";

/** Ein Pfeiltastendruck verschiebt die Trennlinie um 1 % der Bildbreite. */
export const SLIDER_STEP = 0.01;
/** Bild auf/ab verschiebt um 10 %. */
export const SLIDER_PAGE = 0.1;

/** Ein Rechteck in Pixeln des Rahmens (von dessen oberer linker Ecke aus). */
export type Rect = { left: number; top: number; width: number; height: number };

/**
 * Der Teil der Bildfläche (`canvas` in Bildpixeln, in der Lage `view`), der im Rahmen `frame` zu sehen ist: Ein
 * Bild, das kleiner ist als der Rahmen, belegt nur seine eigene Fläche; ragt es darüber hinaus, füllt es den
 * Rahmen. Die Ecke ist wie beim Bild auf ganze Pixel gerundet, damit Linie und Zuschnitt auf dessen Kante liegen.
 */
export function visibleRect(view: View, canvas: Size, frame: Size): Rect {
  const [x, y] = [Math.round(view.x), Math.round(view.y)];
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(frame.width, x + canvas.width * view.scale);
  const bottom = Math.min(frame.height, y + canvas.height * view.scale);
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

export const clampPosition = (position: number) => Math.min(1, Math.max(0, position));

/** Die Stelle im Rahmen (Pixel von links), an der die Trennlinie bei `position` über `rect` liegt. */
export const splitX = (position: number, rect: Pick<Rect, "left" | "width">) =>
  rect.left + position * rect.width;

/** Die Lage für die Stelle `x` im Rahmen (Pixel von links); `undefined`, solange nichts von `rect` zu sehen ist. */
export function positionAt(x: number, rect: Pick<Rect, "left" | "width">) {
  return rect.width > 0 ? clampPosition((x - rect.left) / rect.width) : undefined;
}

/**
 * Die Zuschnitte (CSS `clip-path` in Rahmen-Koordinaten) der beiden Bilder: `before` zeigt, was links der Linie
 * liegt, `after` was rechts davon. Solange der Rahmen unbekannt ist, gilt die Lage als Anteil seiner Breite.
 */
export function splitClips(position: number, rect?: Rect, frameWidth?: number) {
  if (!rect || frameWidth === undefined) {
    return {
      before: `inset(0 ${(1 - position) * 100}% 0 0)`,
      after: `inset(0 0 0 ${position * 100}%)`,
    };
  }
  const x = splitX(position, rect);
  return { before: `inset(0 ${frameWidth - x}px 0 0)`, after: `inset(0 0 0 ${x}px)` };
}

/**
 * Die Lage nach einer Taste, auf ganze Prozent gerundet (sonst summieren sich Rundungsfehler auf);
 * `undefined` für Tasten, die die Trennlinie nicht bewegen. Pfeile ±1 %, Bild auf/ab ±10 %, Pos1/Ende an die Ränder.
 */
export function stepPosition(position: number, key: string): number | undefined {
  const deltas: Record<string, number> = {
    ArrowRight: SLIDER_STEP,
    ArrowUp: SLIDER_STEP,
    ArrowLeft: -SLIDER_STEP,
    ArrowDown: -SLIDER_STEP,
    PageUp: SLIDER_PAGE,
    PageDown: -SLIDER_PAGE,
  };
  if (key === "Home") return 0;
  if (key === "End") return 1;
  const delta = deltas[key];
  return delta === undefined
    ? undefined
    : clampPosition(Math.round((position + delta) * 100) / 100);
}
