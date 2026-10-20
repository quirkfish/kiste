// Rechnen für den Bild-Viewer: Einpassen, Zoomen, Verschieben und Pinch, ohne DOM. Die Lage des Bildes ist
// eine `View`; der Viewer setzt sie als `translate(x, y) scale(scale)` mit Ursprung oben links.

export type Size = { width: number; height: number };
/** Maße eines Bildes und seine Art: Ein Vektorbild (SVG) wird beim Einpassen auch vergrößert, ein Rasterbild nie. */
export type ImageBox = Size & { vector?: boolean };
export type Point = { x: number; y: number };
/** Das Bild liegt mit seiner oberen linken Ecke bei (`x`, `y`) im Rahmen; `scale` rechnet Bild- in Bildschirmpixel. */
export type View = { scale: number; x: number; y: number };
/** Mitte und Abstand zweier Finger. */
export type Span = { mid: Point; dist: number };

/** Größte Vergrößerung (6400 %): 16-Pixel-Sprites füllen noch einen großen Rahmen. */
export const MAX_SCALE = 64;
/** Ein Tastendruck oder Knopf ändert den Zoom um diesen Faktor. */
export const ZOOM_STEP = 1.25;
/** Ein Pfeiltastendruck verschiebt das Bild um so viele Pixel. */
export const PAN_STEP = 64;

/**
 * Einpassen verkleinert, vergrößert aber nie: Kleine Rasterbilder bleiben in ihrer Größe (1:1). Vektorbilder haben keine
 * Pixel, die unscharf würden, und füllen den Rahmen (bis zur größten Vergrößerung).
 */
export const fitScale = (container: Size, image: ImageBox) =>
  Math.min(
    container.width / image.width,
    container.height / image.height,
    image.vector ? MAX_SCALE : 1,
  );

/** Kleiner als eingepasst wird nicht gezoomt: Dann wäre das Bild nur kleiner, aber nicht besser zu sehen. */
const clampScale = (scale: number, container: Size, image: ImageBox) =>
  Math.min(Math.max(scale, fitScale(container, image)), MAX_SCALE);

/** Passt das Bild in einer Achse in den Rahmen, steht es mittig; sonst bleibt der Rahmen ganz vom Bild bedeckt. */
const clampAxis = (offset: number, frame: number, content: number) =>
  content <= frame ? (frame - content) / 2 : Math.min(0, Math.max(frame - content, offset));

/** Die nächstgelegene gültige Lage: Zoom zwischen Einpassen und Maximum, Bild nie neben dem Rahmen. */
export function clampView(view: View, container: Size, image: ImageBox): View {
  const scale = clampScale(view.scale, container, image);
  return {
    scale,
    x: clampAxis(view.x, container.width, image.width * scale),
    y: clampAxis(view.y, container.height, image.height * scale),
  };
}

/** Eingepasst und mittig. */
export const fitView = (container: Size, image: ImageBox): View =>
  clampView({ scale: 0, x: 0, y: 0 }, container, image);

/** Ist das Bild gerade eingepasst (die kleinste mögliche Vergrößerung)? */
export const isFit = (view: View, container: Size, image: ImageBox) =>
  view.scale <= fitScale(container, image) * (1 + 1e-9);

/** Setzt den Zoom auf `scale` (begrenzt) so, dass der Bildpunkt unter `from` danach unter `to` liegt. */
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

/** Vergrößert um `factor`; der Bildpunkt unter `at` bleibt dort liegen. */
export const zoomAt = (
  view: View,
  factor: number,
  at: Point,
  container: Size,
  image: ImageBox,
): View => place(view, view.scale * factor, at, at, container, image);

/** Zoomt auf genau `scale` (z. B. 1 für die 1:1-Ansicht); der Bildpunkt unter `at` bleibt dort liegen. */
export const zoomTo = (
  view: View,
  scale: number,
  at: Point,
  container: Size,
  image: ImageBox,
): View => place(view, scale, at, at, container, image);

/** Verschiebt das Bild um (`dx`, `dy`) Pixel. */
export const panBy = (view: View, dx: number, dy: number, container: Size, image: ImageBox): View =>
  clampView({ ...view, x: view.x + dx, y: view.y + dy }, container, image);

/** Zwei Finger bewegen sich von `from` nach `to`: Der Abstand zoomt, die Mitte verschiebt. */
export function pinchBy(view: View, from: Span, to: Span, container: Size, image: ImageBox): View {
  // Fallen die Finger aufeinander, gibt es kein Verhältnis; dann nur verschieben.
  const factor = from.dist > 0 && to.dist > 0 ? to.dist / from.dist : 1;
  return place(view, view.scale * factor, from.mid, to.mid, container, image);
}

/**
 * Wo die Bildfläche `canvas` in der Lage `view` im Rahmen steht, in Pixeln des Rahmens. Die Ecke ist auf ganze Pixel
 * gerundet, denn so setzt der Viewer das Bild (`translate(round(x), round(y))`): Punkte rechnen mit der Stelle, an
 * der es wirklich steht.
 */
const placed = (view: View, canvas: Size) => ({
  left: Math.round(view.x),
  top: Math.round(view.y),
  width: canvas.width * view.scale,
  height: canvas.height * view.scale,
});

/**
 * Der Punkt der Bildfläche unter der Stelle `at` im Rahmen (Pixel), als Anteil von 0 bis 1 (Ursprung links oben):
 * unabhängig von Zoom und Verschiebung, so legt ein Kommentar seinen Ort fest (F-53). `undefined`, wenn `at` neben
 * dem Bild liegt.
 */
export function toNormalized(view: View, canvas: Size, at: Point): Point | undefined {
  const { left, top, width, height } = placed(view, canvas);
  const [x, y] = [(at.x - left) / width, (at.y - top) / height];
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : undefined;
}

/** Die Stelle im Rahmen (Pixel), an der der Punkt `point` der Bildfläche (0 bis 1) liegt; Gegenstück zu `toNormalized`. */
export function fromNormalized(view: View, canvas: Size, point: Point): Point {
  const { left, top, width, height } = placed(view, canvas);
  return { x: left + point.x * width, y: top + point.y * height };
}

/** Dieselbe Lage (bis auf Rundung)? */
export const sameView = (a: View, b: View) =>
  Math.abs(a.scale - b.scale) < 1e-6 && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

/** Mitte und Abstand zweier Berührpunkte. */
export const spanOf = (a: Point, b: Point): Span => ({
  mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
  dist: Math.hypot(a.x - b.x, a.y - b.y),
});

/** Zoomfaktor eines Mausrad-Schritts; Trackpad-Pinch kommt als Rad mit gedrückter Strg-Taste und kleinen Werten. */
export function wheelFactor({
  deltaY,
  deltaMode,
  ctrlKey,
}: Pick<WheelEvent, "deltaY" | "deltaMode" | "ctrlKey">) {
  // Firefox meldet Zeilen (1) oder Seiten (2) statt Pixeln (0).
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 100 : deltaY;
  return Math.exp(-pixels * (ctrlKey ? 0.01 : 0.002));
}

/** Ab 100 % zeigt der Viewer Pixel als scharfe Quadrate (Pixelkunst), darunter geglättet. */
export const isPixelated = (scale: number) => scale >= 1;

/** Ist es die 1:1-Ansicht (bis auf Rundung)? */
export const isActualSize = (scale: number) => Math.abs(scale - 1) < 1e-9;

/**
 * Größe, mit der das Vorschaubild die Fläche des Originals füllt, solange nur die Vorschau geladen ist: Ihr
 * Seitenverhältnis stimmt immer (auch bei gedrehten EXIF-Bildern, deren Metadaten Breite und Höhe
 * vertauschen können), die längere Kante gleicht der des Originals (`declared`).
 */
export function previewSize(preview: Size, declared?: Size): Size {
  if (!declared) return preview;
  const factor =
    Math.max(declared.width, declared.height) / Math.max(preview.width, preview.height);
  return { width: preview.width * factor, height: preview.height * factor };
}

/**
 * Die Fläche, die zwei übereinandergelegte Bilder gemeinsam füllen (Versionsvergleich): die kleinste, in die
 * beide ganz hineinpassen. Kennt man nur ein Maß, gilt dieses.
 */
export const commonSize = (a?: Size, b?: Size): Size | undefined =>
  a && b ? { width: Math.max(a.width, b.width), height: Math.max(a.height, b.height) } : (a ?? b);
