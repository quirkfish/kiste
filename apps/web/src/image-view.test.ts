import { expect, test } from "vitest";
import {
  clampView,
  commonSize,
  fitScale,
  fitView,
  fromNormalized,
  isActualSize,
  isFit,
  isPixelated,
  MAX_SCALE,
  panBy,
  pinchBy,
  previewSize,
  sameView,
  spanOf,
  toNormalized,
  type View,
  wheelFactor,
  zoomAt,
  zoomTo,
} from "@/lib/image-view";

const FRAME = { width: 800, height: 600 };
const PHOTO = { width: 4000, height: 3000 }; // Einpassen: 0,2
const ICON = { width: 64, height: 64 };

/** Bildpunkt (in Bildpixeln), der in der Ansicht an der Stelle `at` des Rahmens liegt. */
const imagePointAt = (view: View, at: { x: number; y: number }) => ({
  x: (at.x - view.x) / view.scale,
  y: (at.y - view.y) / view.scale,
});

test("Einpassen verkleinert große Bilder, vergrößert kleine nie und zentriert", () => {
  expect(fitScale(FRAME, PHOTO)).toBeCloseTo(0.2);
  expect(fitScale(FRAME, { width: 3000, height: 6000 })).toBeCloseTo(0.1); // Höhe begrenzt
  expect(fitScale(FRAME, ICON)).toBe(1);

  expect(fitView(FRAME, PHOTO)).toEqual({ scale: 0.2, x: 0, y: 0 });
  expect(fitView(FRAME, { width: 1600, height: 600 })).toEqual({ scale: 0.5, x: 0, y: 150 });
  expect(fitView(FRAME, ICON)).toEqual({ scale: 1, x: 368, y: 268 });
});

test("Einpassen vergrößert Vektorbilder bis zum Rahmen, höchstens bis zur größten Vergrößerung", () => {
  const logo = { width: 100, height: 100, vector: true };
  expect(fitScale(FRAME, logo)).toBe(6); // die Höhe begrenzt: 600 / 100
  expect(fitView(FRAME, logo)).toEqual({ scale: 6, x: 100, y: 0 });
  // Dasselbe Bild als Raster bleibt bei 1:1.
  expect(fitScale(FRAME, { width: 100, height: 100 })).toBe(1);
  // Große Vektorbilder werden wie Rasterbilder verkleinert.
  expect(fitScale(FRAME, { ...PHOTO, vector: true })).toBeCloseTo(0.2);
  // Ein winziges Vektorbild füllt den Rahmen nicht über das Maximum hinaus.
  expect(fitScale(FRAME, { width: 2, height: 2, vector: true })).toBe(MAX_SCALE);

  // Kleiner als eingepasst wird auch hier nicht gezoomt; größer geht bis zum Maximum.
  const start = fitView(FRAME, logo);
  const center = { x: 400, y: 300 };
  expect(zoomAt(start, 0.5, center, FRAME, logo)).toEqual(start);
  expect(isFit(start, FRAME, logo)).toBe(true);
  expect(zoomAt(start, 1e6, center, FRAME, logo).scale).toBe(MAX_SCALE);
});

test("gleiche Lage bis auf Rundung", () => {
  const view: View = { scale: 0.2, x: 10, y: 20 };
  expect(sameView(view, { ...view })).toBe(true);
  expect(sameView(view, { ...view, x: view.x + 1e-9 })).toBe(true);
  expect(sameView(view, { ...view, scale: 0.2001 })).toBe(false);
  expect(sameView(view, { ...view, y: 21 })).toBe(false);
});

test("Zoom hält den Punkt unter dem Mauszeiger fest", () => {
  const start = fitView(FRAME, PHOTO);
  const anchor = { x: 600, y: 150 };
  const before = imagePointAt(start, anchor);

  const zoomed = zoomAt(start, 4, anchor, FRAME, PHOTO);
  expect(zoomed.scale).toBeCloseTo(0.8);
  const after = imagePointAt(zoomed, anchor);
  expect(after.x).toBeCloseTo(before.x);
  expect(after.y).toBeCloseTo(before.y);

  // Weiter hinein, dann wieder heraus um denselben Punkt: zurück bei der Ausgangslage.
  const back = zoomAt(zoomAt(zoomed, 2, anchor, FRAME, PHOTO), 0.5, anchor, FRAME, PHOTO);
  expect(back.scale).toBeCloseTo(zoomed.scale);
  expect(back.x).toBeCloseTo(zoomed.x);
  expect(back.y).toBeCloseTo(zoomed.y);
});

test("1:1 trifft genau 100 %, um den gewählten Punkt", () => {
  const start = fitView(FRAME, PHOTO);
  const anchor = { x: 400, y: 300 };
  const before = imagePointAt(start, anchor);
  const actual = zoomTo(start, 1, anchor, FRAME, PHOTO);
  expect(actual.scale).toBe(1);
  expect(isActualSize(actual.scale)).toBe(true);
  expect(imagePointAt(actual, anchor)).toEqual(before);
  expect(isActualSize(0.99)).toBe(false);
  // Ein kleines Bild ist eingepasst bereits 1:1.
  expect(zoomTo(fitView(FRAME, ICON), 1, anchor, FRAME, ICON)).toEqual(fitView(FRAME, ICON));
});

test("Zoom bleibt zwischen Einpassen und Maximum", () => {
  const start = fitView(FRAME, PHOTO);
  const center = { x: 400, y: 300 };

  const out = zoomAt(start, 0.01, center, FRAME, PHOTO);
  expect(out).toEqual(start);
  expect(isFit(out, FRAME, PHOTO)).toBe(true);

  const far = zoomAt(start, 1e6, center, FRAME, PHOTO);
  expect(far.scale).toBe(MAX_SCALE);
  expect(isFit(far, FRAME, PHOTO)).toBe(false);

  // Ein kleines Bild lässt sich nicht unter 100 % verkleinern.
  expect(zoomAt(fitView(FRAME, ICON), 0.5, center, FRAME, ICON).scale).toBe(1);
});

test("Verschieben endet am Bildrand; was in den Rahmen passt, bleibt mittig", () => {
  const view: View = { scale: 1, x: -1000, y: -500 }; // 4000 × 3000 bei 100 %
  expect(panBy(view, 400, 300, FRAME, PHOTO)).toEqual({ scale: 1, x: -600, y: -200 });
  // Über den Rand hinaus: linke obere Ecke bündig mit dem Rahmen, rechte untere ebenso.
  expect(panBy(view, 1e6, 1e6, FRAME, PHOTO)).toEqual({ scale: 1, x: 0, y: 0 });
  expect(panBy(view, -1e6, -1e6, FRAME, PHOTO)).toEqual({ scale: 1, x: -3200, y: -2400 });

  // Ein Bild, das hineinpasst, lässt sich nicht aus der Mitte ziehen.
  const centered = fitView(FRAME, ICON);
  expect(panBy(centered, 100, -100, FRAME, ICON)).toEqual(centered);
  // Passt nur die Breite hinein, lässt es sich nur senkrecht verschieben.
  const tall = { width: 400, height: 2000 };
  const zoomed = zoomAt(fitView(FRAME, tall), 5, { x: 400, y: 300 }, FRAME, tall);
  expect(zoomed.scale).toBeCloseTo(1.5);
  expect(panBy(zoomed, 50, 0, FRAME, tall).x).toBeCloseTo(zoomed.x);
  expect(panBy(zoomed, 0, 50, FRAME, tall).y).not.toBeCloseTo(zoomed.y);
});

test("Rahmenwechsel: Eine Lage wird auf den neuen Rahmen zurechtgerückt", () => {
  const zoomed = zoomAt(fitView(FRAME, PHOTO), 8, { x: 400, y: 300 }, FRAME, PHOTO);
  const phone = { width: 375, height: 500 };
  const fitted = clampView(zoomed, phone, PHOTO);
  expect(fitted.scale).toBeCloseTo(1.6); // der Zoom bleibt, solange er über dem Einpassen des neuen Rahmens liegt
  expect(fitted.x).toBeLessThanOrEqual(0);
  expect(fitted.x).toBeGreaterThanOrEqual(phone.width - PHOTO.width * fitted.scale);
  // Liegt der Zoom unter dem Einpassen des neuen Rahmens, wird er darauf angehoben (hier: das Bild passt ganz hinein).
  const half = zoomAt(fitView(FRAME, PHOTO), 2.5, { x: 400, y: 300 }, FRAME, PHOTO);
  expect(half.scale).toBeCloseTo(0.5);
  const huge = { width: 5000, height: 4000 };
  expect(clampView(half, huge, PHOTO)).toEqual(fitView(huge, PHOTO));
});

test("Pinch: Der Fingerabstand zoomt, die Mitte folgt, der Punkt zwischen den Fingern bleibt dort", () => {
  const start = zoomAt(fitView(FRAME, PHOTO), 2, { x: 400, y: 300 }, FRAME, PHOTO); // 0,4
  const from = spanOf({ x: 300, y: 300 }, { x: 500, y: 300 }); // Mitte (400, 300), Abstand 200
  const to = spanOf({ x: 200, y: 300 }, { x: 600, y: 300 }); // Mitte bleibt, Abstand 400
  const before = imagePointAt(start, from.mid);

  const spread = pinchBy(start, from, to, FRAME, PHOTO);
  expect(spread.scale).toBeCloseTo(0.8);
  const after = imagePointAt(spread, to.mid);
  expect(after.x).toBeCloseTo(before.x);
  expect(after.y).toBeCloseTo(before.y);

  // Zusammenziehen verkleinert.
  expect(pinchBy(spread, to, from, FRAME, PHOTO).scale).toBeCloseTo(0.4);

  // Wandert die Mitte der Finger, wandert das Bild mit (bei gleichem Abstand: reines Verschieben).
  const moved = pinchBy(spread, from, spanOf({ x: 350, y: 250 }, { x: 550, y: 250 }), FRAME, PHOTO);
  expect(moved.scale).toBeCloseTo(spread.scale);
  expect(moved.x).toBeCloseTo(spread.x + 50);
  expect(moved.y).toBeCloseTo(spread.y - 50);

  // Fallen die Finger zusammen (Abstand 0), gibt es kein Verhältnis: kein Zoom, keine ungültigen Zahlen.
  const together = spanOf({ x: 400, y: 300 }, { x: 400, y: 300 });
  const stuck = pinchBy(spread, together, to, FRAME, PHOTO);
  expect(stuck.scale).toBe(spread.scale);
  expect(Number.isFinite(stuck.x) && Number.isFinite(stuck.y)).toBe(true);
});

test("Mausrad: vorwärts zoomt hinein, rückwärts heraus; Trackpad-Pinch zoomt stärker; Zeilenmodus wie Pixel", () => {
  const notch = { deltaMode: 0, ctrlKey: false };
  expect(wheelFactor({ ...notch, deltaY: -100 })).toBeGreaterThan(1);
  expect(wheelFactor({ ...notch, deltaY: 100 })).toBeLessThan(1);
  expect(
    wheelFactor({ ...notch, deltaY: 100 }) * wheelFactor({ ...notch, deltaY: -100 }),
  ).toBeCloseTo(1);
  expect(wheelFactor({ deltaMode: 0, ctrlKey: true, deltaY: -5 })).toBeGreaterThan(
    wheelFactor({ ...notch, deltaY: -5 }),
  );
  expect(wheelFactor({ deltaMode: 1, ctrlKey: false, deltaY: -3 })).toBeCloseTo(
    wheelFactor({ ...notch, deltaY: -48 }),
  );
});

test("scharfe Pixel ab 100 %", () => {
  expect(isPixelated(0.99)).toBe(false);
  expect(isPixelated(1)).toBe(true);
  expect(isPixelated(8)).toBe(true);
});

test("Vorschau ohne Maße des Originals behält ihre; mit Maßen füllt sie dessen längere Kante", () => {
  const thumb = { width: 1024, height: 768 };
  expect(previewSize(thumb)).toEqual(thumb);
  expect(previewSize(thumb, { width: 4096, height: 3072 })).toEqual({ width: 4096, height: 3072 });
  // Metadaten eines gedrehten Fotos können Breite und Höhe vertauschen: Die Vorschau bleibt unverzerrt.
  expect(previewSize(thumb, { width: 3072, height: 4096 })).toEqual({ width: 4096, height: 3072 });
});

test("gemeinsame Fläche zweier Bilder: die kleinste, in die beide hineinpassen; ein unbekanntes Maß zählt nicht", () => {
  expect(commonSize(PHOTO, PHOTO)).toEqual(PHOTO);
  // Gleiches Seitenverhältnis: das größere Bild gibt die Fläche vor.
  expect(commonSize(ICON, { width: 128, height: 128 })).toEqual({ width: 128, height: 128 });
  // Verschiedene Form: weder Breite noch Höhe müssen schrumpfen.
  expect(commonSize({ width: 1024, height: 512 }, { width: 512, height: 1024 })).toEqual({
    width: 1024,
    height: 1024,
  });
  expect(commonSize(ICON, undefined)).toEqual(ICON);
  expect(commonSize(undefined, ICON)).toEqual(ICON);
  expect(commonSize(undefined, undefined)).toBeUndefined();
});

/** So genau muss ein gesetzter Punkt an derselben relativen Stelle bleiben (F-53). */
const TOLERANCE = 0.005;

/** Die Ansichten, in denen Punkte gesetzt werden: eingepasst (1×), 3× hineingezoomt (auch verschoben) und 1:1. */
function views() {
  const fit = fitView(FRAME, PHOTO);
  const center = { x: 400, y: 300 };
  const corner = { x: 700, y: 100 };
  const triple = zoomAt(fit, 3, corner, FRAME, PHOTO);
  return {
    "eingepasst (1×)": fit,
    "3×": triple,
    "3× und verschoben": panBy(triple, -240, 130, FRAME, PHOTO),
    "1:1": zoomTo(fit, 1, center, FRAME, PHOTO),
    "1:1 an einer Ecke": panBy(zoomTo(fit, 1, center, FRAME, PHOTO), 9999, 9999, FRAME, PHOTO),
  } satisfies Record<string, View>;
}

test("Punkte sind Anteile der Bildfläche (0 bis 1, Ursprung links oben), im Rahmen gemessen in Pixeln", () => {
  // Eingepasst deckt das Bild den ganzen Rahmen: 488 / 800 = 0,61 und 336 / 600 = 0,56.
  const fit = fitView(FRAME, PHOTO);
  expect(toNormalized(fit, PHOTO, { x: 488, y: 336 })).toEqual({ x: 0.61, y: 0.56 });
  expect(toNormalized(fit, PHOTO, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
  expect(toNormalized(fit, PHOTO, { x: 800, y: 600 })).toEqual({ x: 1, y: 1 });

  // 1:1 um die Mitte: 4000 × 3000 Pixel, der Rahmen zeigt die mittleren 800 × 600.
  const actual = zoomTo(fit, 1, { x: 400, y: 300 }, FRAME, PHOTO);
  expect(actual).toEqual({ scale: 1, x: -1600, y: -1200 });
  expect(toNormalized(actual, PHOTO, { x: 400, y: 300 })).toEqual({ x: 0.5, y: 0.5 });
  expect(toNormalized(actual, PHOTO, { x: 500, y: 240 })).toEqual({ x: 0.525, y: 0.48 });
  expect(fromNormalized(actual, PHOTO, { x: 0.525, y: 0.48 })).toEqual({ x: 500, y: 240 });
});

test("ein Punkt neben dem Bild (Rand eines kleineren Bildes) ist keiner", () => {
  const icon = fitView(FRAME, ICON); // 64 × 64 mittig im Rahmen: von (368, 268) bis (432, 332)
  expect(toNormalized(icon, ICON, { x: 400, y: 300 })).toEqual({ x: 0.5, y: 0.5 });
  expect(toNormalized(icon, ICON, { x: 368, y: 268 })).toEqual({ x: 0, y: 0 });
  expect(toNormalized(icon, ICON, { x: 432, y: 332 })).toEqual({ x: 1, y: 1 });
  expect(toNormalized(icon, ICON, { x: 10, y: 10 })).toBeUndefined();
  expect(toNormalized(icon, ICON, { x: 400, y: 340 })).toBeUndefined();
  expect(toNormalized(icon, ICON, { x: 367.9, y: 300 })).toBeUndefined();
});

test.each(Object.entries(views()))(
  "%s: derselbe Bildpunkt bleibt derselbe Anteil, hin und zurück",
  (_name, view) => {
    for (const point of [
      { x: 0, y: 0 },
      { x: 0.61, y: 0.56 },
      { x: 0.5, y: 0.5 },
      { x: 0.999, y: 0.001 },
      { x: 1, y: 1 },
    ]) {
      const there = fromNormalized(view, PHOTO, point);
      const back = toNormalized(view, PHOTO, there);
      expect(back?.x).toBeCloseTo(point.x, 2);
      expect(back?.y).toBeCloseTo(point.y, 2);
      expect(Math.abs((back?.x ?? 9) - point.x)).toBeLessThanOrEqual(TOLERANCE);
      expect(Math.abs((back?.y ?? 9) - point.y)).toBeLessThanOrEqual(TOLERANCE);
    }
  },
);

test("Zoomen und Verschieben ändern nicht, welcher Anteil unter einem Rahmenpunkt liegt, wenn der Zoom um ihn geht", () => {
  const fit = fitView(FRAME, PHOTO);
  const at = { x: 488, y: 336 };
  const before = toNormalized(fit, PHOTO, at);
  for (const factor of [1.25, 3, 8, 20]) {
    const zoomed = zoomAt(fit, factor, at, FRAME, PHOTO);
    const after = toNormalized(zoomed, PHOTO, at);
    expect(Math.abs((after?.x ?? 9) - (before?.x ?? 0)), `${factor}×`).toBeLessThanOrEqual(
      TOLERANCE,
    );
    expect(Math.abs((after?.y ?? 9) - (before?.y ?? 0)), `${factor}×`).toBeLessThanOrEqual(
      TOLERANCE,
    );
  }
});

test("derselbe Punkt landet bei 1×, 3× und 1:1 an derselben relativen Stelle des Bildes", () => {
  // Der Bildpunkt (0,61; 0,56) wird in jeder Ansicht dort angeklickt, wo er gerade liegt, und kommt als derselbe zurück.
  const target = { x: 0.61, y: 0.56 };
  for (const [name, view] of Object.entries(views())) {
    const at = fromNormalized(view, PHOTO, target);
    const found = toNormalized(view, PHOTO, { x: Math.round(at.x), y: Math.round(at.y) });
    expect(Math.abs((found?.x ?? 9) - target.x), name).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs((found?.y ?? 9) - target.y), name).toBeLessThanOrEqual(TOLERANCE);
  }
});

test("Marker und Klick rechnen mit der gerundeten Ecke, an der das Bild wirklich steht", () => {
  // Das Bild steht auf ganzen Pixeln (`translate(round(x), round(y))`); sonst säße der Marker bis zu ein halbes Pixel daneben.
  const view = { scale: 2, x: 10.4, y: -20.6 };
  const canvas = { width: 100, height: 50 };
  expect(fromNormalized(view, canvas, { x: 0, y: 0 })).toEqual({ x: 10, y: -21 });
  expect(fromNormalized(view, canvas, { x: 0.5, y: 1 })).toEqual({ x: 110, y: 79 });
  expect(toNormalized(view, canvas, { x: 110, y: 79 })).toEqual({ x: 0.5, y: 1 });
});
