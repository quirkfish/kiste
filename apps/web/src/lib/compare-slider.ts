// Math for the divider of the image comparison, without DOM. The position is a fraction from 0 to 1 of the visible image
// area (`visibleRect`), not of the frame: to its left the first version is visible, to its right the second. This way
// every step of the divider moves across the image, even when it is narrower than the frame.
import type { Size, View } from "@/lib/image-view";

/** One arrow key press moves the divider by 1 % of the image width. */
export const SLIDER_STEP = 0.01;
/** Page up/down moves by 10 %. */
export const SLIDER_PAGE = 0.1;

/** A rectangle in frame pixels (from its top left corner). */
export type Rect = { left: number; top: number; width: number; height: number };

/**
 * The part of the image area (`canvas` in image pixels, at position `view`) visible in the frame `frame`: an image
 * smaller than the frame only covers its own area; if it extends beyond, it fills the frame. The corner is rounded to
 * whole pixels as for the image, so divider and clipping sit on its edge.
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

/** The point in the frame (pixels from the left) where the divider lies at `position` over `rect`. */
export const splitX = (position: number, rect: Pick<Rect, "left" | "width">) =>
  rect.left + position * rect.width;

/** The position for point `x` in the frame (pixels from the left); `undefined` while nothing of `rect` is visible. */
export function positionAt(x: number, rect: Pick<Rect, "left" | "width">) {
  return rect.width > 0 ? clampPosition((x - rect.left) / rect.width) : undefined;
}

/**
 * The clippings (CSS `clip-path` in frame coordinates) of the two images: `before` shows what lies left of the divider,
 * `after` what lies right of it. While the frame is unknown, the position counts as a fraction of its width.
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
 * The position after a key press, rounded to whole percent (otherwise rounding errors add up); `undefined` for keys that
 * do not move the divider. Arrows ±1 %, page up/down ±10 %, Home/End to the edges.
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
