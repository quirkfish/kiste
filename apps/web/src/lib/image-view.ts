// Math for the image viewer: fit, zoom, pan and pinch, without DOM. The image's position is a `View`; the viewer applies
// it as `translate(x, y) scale(scale)` with the origin at the top left.

export type Size = { width: number; height: number };
/** An image's dimensions and kind: a vector image (SVG) is also enlarged when fitting, a raster image never. */
export type ImageBox = Size & { vector?: boolean };
export type Point = { x: number; y: number };
/** The image's top left corner lies at (`x`, `y`) in the frame; `scale` converts image pixels to screen pixels. */
export type View = { scale: number; x: number; y: number };
/** Centre and distance of two fingers. */
export type Span = { mid: Point; dist: number };

/** Maximum zoom (6400 %): 16-pixel sprites still fill a large frame. */
export const MAX_SCALE = 64;
/** A key press or button changes the zoom by this factor. */
export const ZOOM_STEP = 1.25;
/** An arrow key press pans the image by this many pixels. */
export const PAN_STEP = 64;

/**
 * Fitting shrinks but never enlarges: small raster images keep their size (1:1). Vector images have no pixels that would
 * blur and fill the frame (up to the maximum zoom).
 */
export const fitScale = (container: Size, image: ImageBox) =>
  Math.min(
    container.width / image.width,
    container.height / image.height,
    image.vector ? MAX_SCALE : 1,
  );

/** No zooming below fit: the image would only get smaller, not easier to see. */
const clampScale = (scale: number, container: Size, image: ImageBox) =>
  Math.min(Math.max(scale, fitScale(container, image)), MAX_SCALE);

/** If the image fits the frame along an axis, it is centred; otherwise the frame stays fully covered by the image. */
const clampAxis = (offset: number, frame: number, content: number) =>
  content <= frame ? (frame - content) / 2 : Math.min(0, Math.max(frame - content, offset));

/** The nearest valid position: zoom between fit and maximum, image never beside the frame. */
export function clampView(view: View, container: Size, image: ImageBox): View {
  const scale = clampScale(view.scale, container, image);
  return {
    scale,
    x: clampAxis(view.x, container.width, image.width * scale),
    y: clampAxis(view.y, container.height, image.height * scale),
  };
}

/** Fitted and centred. */
export const fitView = (container: Size, image: ImageBox): View =>
  clampView({ scale: 0, x: 0, y: 0 }, container, image);

/** Is the image currently fitted (the smallest possible zoom)? */
export const isFit = (view: View, container: Size, image: ImageBox) =>
  view.scale <= fitScale(container, image) * (1 + 1e-9);

/** Sets the zoom to `scale` (clamped) so that the image point under `from` ends up under `to`. */
function place(
  view: View,
  scale: number,
  from: Point,
  to: Point,
  container: Size,
  image: ImageBox,
): View {
  const clamped = clampScale(scale, container, image);
  const ratio = clamped / view.scale;
  return clampView(
    { scale: clamped, x: to.x - (from.x - view.x) * ratio, y: to.y - (from.y - view.y) * ratio },
    container,
    image,
  );
}

/** Zooms by `factor`; the image point under `at` stays in place. */
export const zoomAt = (
  view: View,
  factor: number,
  at: Point,
  container: Size,
  image: ImageBox,
): View => place(view, view.scale * factor, at, at, container, image);

/** Zooms to exactly `scale` (e.g. 1 for the 1:1 view); the image point under `at` stays in place. */
export const zoomTo = (
  view: View,
  scale: number,
  at: Point,
  container: Size,
  image: ImageBox,
): View => place(view, scale, at, at, container, image);

/** Pans the image by (`dx`, `dy`) pixels. */
export const panBy = (view: View, dx: number, dy: number, container: Size, image: ImageBox): View =>
  clampView({ ...view, x: view.x + dx, y: view.y + dy }, container, image);

/** Two fingers move from `from` to `to`: the distance zooms, the centre pans. */
export function pinchBy(view: View, from: Span, to: Span, container: Size, image: ImageBox): View {
  // If the fingers coincide there is no ratio; then only pan.
  const factor = from.dist > 0 && to.dist > 0 ? to.dist / from.dist : 1;
  return place(view, view.scale * factor, from.mid, to.mid, container, image);
}

/**
 * Where the image area `canvas` at position `view` sits in the frame, in frame pixels. The corner is rounded to whole
 * pixels because that is how the viewer places the image (`translate(round(x), round(y))`): points are computed from where
 * it really sits.
 */
const placed = (view: View, canvas: Size) => ({
  left: Math.round(view.x),
  top: Math.round(view.y),
  width: canvas.width * view.scale,
  height: canvas.height * view.scale,
});

/**
 * The point of the image area under position `at` in the frame (pixels), as a fraction from 0 to 1 (origin top left):
 * independent of zoom and pan, which is how a comment fixes its location (F-53). `undefined` if `at` lies beside the
 * image.
 */
export function toNormalized(view: View, canvas: Size, at: Point): Point | undefined {
  const { left, top, width, height } = placed(view, canvas);
  const [x, y] = [(at.x - left) / width, (at.y - top) / height];
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : undefined;
}

/** The position in the frame (pixels) where point `point` of the image area (0 to 1) lies; the counterpart of `toNormalized`. */
export function fromNormalized(view: View, canvas: Size, point: Point): Point {
  const { left, top, width, height } = placed(view, canvas);
  return { x: left + point.x * width, y: top + point.y * height };
}

/** The same position (up to rounding)? */
export const sameView = (a: View, b: View) =>
  Math.abs(a.scale - b.scale) < 1e-6 && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

/** Centre and distance of two touch points. */
export const spanOf = (a: Point, b: Point): Span => ({
  mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
  dist: Math.hypot(a.x - b.x, a.y - b.y),
});

/** Zoom factor of one mouse wheel step; trackpad pinch arrives as a wheel with the Ctrl key held and small values. */
export function wheelFactor({
  deltaY,
  deltaMode,
  ctrlKey,
}: Pick<WheelEvent, "deltaY" | "deltaMode" | "ctrlKey">) {
  // Firefox reports lines (1) or pages (2) instead of pixels (0).
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 100 : deltaY;
  return Math.exp(-pixels * (ctrlKey ? 0.01 : 0.002));
}

/** From 100 % the viewer shows pixels as sharp squares (pixel art), below that smoothed. */
export const isPixelated = (scale: number) => scale >= 1;

/** Is it the 1:1 view (up to rounding)? */
export const isActualSize = (scale: number) => Math.abs(scale - 1) < 1e-9;

/**
 * The size at which the preview fills the original's area while only the preview is loaded: its aspect ratio is always
 * right (also for rotated EXIF images whose metadata may swap width and height), and its longer edge equals the
 * original's (`declared`).
 */
export function previewSize(preview: Size, declared?: Size): Size {
  if (!declared) return preview;
  const factor =
    Math.max(declared.width, declared.height) / Math.max(preview.width, preview.height);
  return { width: preview.width * factor, height: preview.height * factor };
}

/**
 * The area two overlaid images fill together (version comparison): the smallest one both fit into entirely. If only one
 * size is known, that one applies.
 */
export const commonSize = (a?: Size, b?: Size): Size | undefined =>
  a && b ? { width: Math.max(a.width, b.width), height: Math.max(a.height, b.height) } : (a ?? b);
