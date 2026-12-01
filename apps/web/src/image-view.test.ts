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
const PHOTO = { width: 4000, height: 3000 }; // fit: 0.2
const ICON = { width: 64, height: 64 };

/** Image point (in image pixels) that lies at position `at` of the frame in this view. */
const imagePointAt = (view: View, at: { x: number; y: number }) => ({
  x: (at.x - view.x) / view.scale,
  y: (at.y - view.y) / view.scale,
});

test("fit shrinks large images, never enlarges small ones and centers", () => {
  expect(fitScale(FRAME, PHOTO)).toBeCloseTo(0.2);
  expect(fitScale(FRAME, { width: 3000, height: 6000 })).toBeCloseTo(0.1); // height limits
  expect(fitScale(FRAME, ICON)).toBe(1);

  expect(fitView(FRAME, PHOTO)).toEqual({ scale: 0.2, x: 0, y: 0 });
  expect(fitView(FRAME, { width: 1600, height: 600 })).toEqual({ scale: 0.5, x: 0, y: 150 });
  expect(fitView(FRAME, ICON)).toEqual({ scale: 1, x: 368, y: 268 });
});

test("fit enlarges vector images up to the frame, at most up to the maximum zoom", () => {
  const logo = { width: 100, height: 100, vector: true };
  expect(fitScale(FRAME, logo)).toBe(6); // the height limits: 600 / 100
  expect(fitView(FRAME, logo)).toEqual({ scale: 6, x: 100, y: 0 });
  // The same image as a raster stays at 1:1.
  expect(fitScale(FRAME, { width: 100, height: 100 })).toBe(1);
  // Large vector images shrink like raster images.
  expect(fitScale(FRAME, { ...PHOTO, vector: true })).toBeCloseTo(0.2);
  // A tiny vector image does not fill the frame beyond the maximum.
  expect(fitScale(FRAME, { width: 2, height: 2, vector: true })).toBe(MAX_SCALE);

  // Here too, no zooming below fit; zooming in goes up to the maximum.
  const start = fitView(FRAME, logo);
  const center = { x: 400, y: 300 };
  expect(zoomAt(start, 0.5, center, FRAME, logo)).toEqual(start);
  expect(isFit(start, FRAME, logo)).toBe(true);
  expect(zoomAt(start, 1e6, center, FRAME, logo).scale).toBe(MAX_SCALE);
});

test("same view up to rounding", () => {
  const view: View = { scale: 0.2, x: 10, y: 20 };
  expect(sameView(view, { ...view })).toBe(true);
  expect(sameView(view, { ...view, x: view.x + 1e-9 })).toBe(true);
  expect(sameView(view, { ...view, scale: 0.2001 })).toBe(false);
  expect(sameView(view, { ...view, y: 21 })).toBe(false);
});

test("zoom keeps the point under the mouse pointer in place", () => {
  const start = fitView(FRAME, PHOTO);
  const anchor = { x: 600, y: 150 };
  const before = imagePointAt(start, anchor);

  const zoomed = zoomAt(start, 4, anchor, FRAME, PHOTO);
  expect(zoomed.scale).toBeCloseTo(0.8);
  const after = imagePointAt(zoomed, anchor);
  expect(after.x).toBeCloseTo(before.x);
  expect(after.y).toBeCloseTo(before.y);

  // Further in, then out again around the same point: back at the starting view.
  const back = zoomAt(zoomAt(zoomed, 2, anchor, FRAME, PHOTO), 0.5, anchor, FRAME, PHOTO);
  expect(back.scale).toBeCloseTo(zoomed.scale);
  expect(back.x).toBeCloseTo(zoomed.x);
  expect(back.y).toBeCloseTo(zoomed.y);
});

test("1:1 hits exactly 100 %, around the chosen point", () => {
  const start = fitView(FRAME, PHOTO);
  const anchor = { x: 400, y: 300 };
  const before = imagePointAt(start, anchor);
  const actual = zoomTo(start, 1, anchor, FRAME, PHOTO);
  expect(actual.scale).toBe(1);
  expect(isActualSize(actual.scale)).toBe(true);
  expect(imagePointAt(actual, anchor)).toEqual(before);
  expect(isActualSize(0.99)).toBe(false);
  // A small image is already 1:1 when fitted.
  expect(zoomTo(fitView(FRAME, ICON), 1, anchor, FRAME, ICON)).toEqual(fitView(FRAME, ICON));
});

test("zoom stays between fit and maximum", () => {
  const start = fitView(FRAME, PHOTO);
  const center = { x: 400, y: 300 };

  const out = zoomAt(start, 0.01, center, FRAME, PHOTO);
  expect(out).toEqual(start);
  expect(isFit(out, FRAME, PHOTO)).toBe(true);

  const far = zoomAt(start, 1e6, center, FRAME, PHOTO);
  expect(far.scale).toBe(MAX_SCALE);
  expect(isFit(far, FRAME, PHOTO)).toBe(false);

  // A small image cannot be shrunk below 100 %.
  expect(zoomAt(fitView(FRAME, ICON), 0.5, center, FRAME, ICON).scale).toBe(1);
});

test("panning stops at the image edge; what fits into the frame stays centered", () => {
  const view: View = { scale: 1, x: -1000, y: -500 }; // 4000 × 3000 at 100 %
  expect(panBy(view, 400, 300, FRAME, PHOTO)).toEqual({ scale: 1, x: -600, y: -200 });
  // Beyond the edge: top left corner flush with the frame, bottom right likewise.
  expect(panBy(view, 1e6, 1e6, FRAME, PHOTO)).toEqual({ scale: 1, x: 0, y: 0 });
  expect(panBy(view, -1e6, -1e6, FRAME, PHOTO)).toEqual({ scale: 1, x: -3200, y: -2400 });

  // An image that fits cannot be dragged off center.
  const centered = fitView(FRAME, ICON);
  expect(panBy(centered, 100, -100, FRAME, ICON)).toEqual(centered);
  // If only the width fits, it can only be panned vertically.
  const tall = { width: 400, height: 2000 };
  const zoomed = zoomAt(fitView(FRAME, tall), 5, { x: 400, y: 300 }, FRAME, tall);
  expect(zoomed.scale).toBeCloseTo(1.5);
  expect(panBy(zoomed, 50, 0, FRAME, tall).x).toBeCloseTo(zoomed.x);
  expect(panBy(zoomed, 0, 50, FRAME, tall).y).not.toBeCloseTo(zoomed.y);
});

test("frame change: a view is adjusted to the new frame", () => {
  const zoomed = zoomAt(fitView(FRAME, PHOTO), 8, { x: 400, y: 300 }, FRAME, PHOTO);
  const phone = { width: 375, height: 500 };
  const fitted = clampView(zoomed, phone, PHOTO);
  expect(fitted.scale).toBeCloseTo(1.6); // the zoom stays as long as it is above the fit of the new frame
  expect(fitted.x).toBeLessThanOrEqual(0);
  expect(fitted.x).toBeGreaterThanOrEqual(phone.width - PHOTO.width * fitted.scale);
  // If the zoom is below the fit of the new frame, it is raised to it (here: the whole image fits).
  const half = zoomAt(fitView(FRAME, PHOTO), 2.5, { x: 400, y: 300 }, FRAME, PHOTO);
  expect(half.scale).toBeCloseTo(0.5);
  const huge = { width: 5000, height: 4000 };
  expect(clampView(half, huge, PHOTO)).toEqual(fitView(huge, PHOTO));
});

test("pinch: the finger distance zooms, the center follows, the point between the fingers stays there", () => {
  const start = zoomAt(fitView(FRAME, PHOTO), 2, { x: 400, y: 300 }, FRAME, PHOTO); // 0.4
  const from = spanOf({ x: 300, y: 300 }, { x: 500, y: 300 }); // center (400, 300), distance 200
  const to = spanOf({ x: 200, y: 300 }, { x: 600, y: 300 }); // center stays, distance 400
  const before = imagePointAt(start, from.mid);

  const spread = pinchBy(start, from, to, FRAME, PHOTO);
  expect(spread.scale).toBeCloseTo(0.8);
  const after = imagePointAt(spread, to.mid);
  expect(after.x).toBeCloseTo(before.x);
  expect(after.y).toBeCloseTo(before.y);

  // Pinching in zooms out.
  expect(pinchBy(spread, to, from, FRAME, PHOTO).scale).toBeCloseTo(0.4);

  // If the center of the fingers moves, the image moves along (same distance: pure panning).
  const moved = pinchBy(spread, from, spanOf({ x: 350, y: 250 }, { x: 550, y: 250 }), FRAME, PHOTO);
  expect(moved.scale).toBeCloseTo(spread.scale);
  expect(moved.x).toBeCloseTo(spread.x + 50);
  expect(moved.y).toBeCloseTo(spread.y - 50);

  // If the fingers coincide (distance 0), there is no ratio: no zoom, no invalid numbers.
  const together = spanOf({ x: 400, y: 300 }, { x: 400, y: 300 });
  const stuck = pinchBy(spread, together, to, FRAME, PHOTO);
  expect(stuck.scale).toBe(spread.scale);
  expect(Number.isFinite(stuck.x) && Number.isFinite(stuck.y)).toBe(true);
});

test("mouse wheel: forward zooms in, backward out; trackpad pinch zooms more; line mode like pixels", () => {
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

test("sharp pixels from 100 % on", () => {
  expect(isPixelated(0.99)).toBe(false);
  expect(isPixelated(1)).toBe(true);
  expect(isPixelated(8)).toBe(true);
});

test("a preview without the original's size keeps its own; with the size it fills the original's longer edge", () => {
  const thumb = { width: 1024, height: 768 };
  expect(previewSize(thumb)).toEqual(thumb);
  expect(previewSize(thumb, { width: 4096, height: 3072 })).toEqual({ width: 4096, height: 3072 });
  // Metadata of a rotated photo can swap width and height: the preview stays undistorted.
  expect(previewSize(thumb, { width: 3072, height: 4096 })).toEqual({ width: 4096, height: 3072 });
});

test("common area of two images: the smallest both fit into; an unknown size does not count", () => {
  expect(commonSize(PHOTO, PHOTO)).toEqual(PHOTO);
  // Same aspect ratio: the larger image sets the area.
  expect(commonSize(ICON, { width: 128, height: 128 })).toEqual({ width: 128, height: 128 });
  // Different shape: neither width nor height has to shrink.
  expect(commonSize({ width: 1024, height: 512 }, { width: 512, height: 1024 })).toEqual({
    width: 1024,
    height: 1024,
  });
  expect(commonSize(ICON, undefined)).toEqual(ICON);
  expect(commonSize(undefined, ICON)).toEqual(ICON);
  expect(commonSize(undefined, undefined)).toBeUndefined();
});

/** How precisely a placed point must stay at the same relative position (F-53). */
const TOLERANCE = 0.005;

/** The views in which points are placed: fitted (1×), zoomed in 3× (also panned) and 1:1. */
function views() {
  const fit = fitView(FRAME, PHOTO);
  const center = { x: 400, y: 300 };
  const corner = { x: 700, y: 100 };
  const triple = zoomAt(fit, 3, corner, FRAME, PHOTO);
  return {
    "fitted (1×)": fit,
    "3×": triple,
    "3× and panned": panBy(triple, -240, 130, FRAME, PHOTO),
    "1:1": zoomTo(fit, 1, center, FRAME, PHOTO),
    "1:1 at a corner": panBy(zoomTo(fit, 1, center, FRAME, PHOTO), 9999, 9999, FRAME, PHOTO),
  } satisfies Record<string, View>;
}

test("points are fractions of the image area (0 to 1, origin top left), measured in pixels in the frame", () => {
  // Fitted, the image covers the whole frame: 488 / 800 = 0.61 and 336 / 600 = 0.56.
  const fit = fitView(FRAME, PHOTO);
  expect(toNormalized(fit, PHOTO, { x: 488, y: 336 })).toEqual({ x: 0.61, y: 0.56 });
  expect(toNormalized(fit, PHOTO, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
  expect(toNormalized(fit, PHOTO, { x: 800, y: 600 })).toEqual({ x: 1, y: 1 });

  // 1:1 around the center: 4000 × 3000 pixels, the frame shows the middle 800 × 600.
  const actual = zoomTo(fit, 1, { x: 400, y: 300 }, FRAME, PHOTO);
  expect(actual).toEqual({ scale: 1, x: -1600, y: -1200 });
  expect(toNormalized(actual, PHOTO, { x: 400, y: 300 })).toEqual({ x: 0.5, y: 0.5 });
  expect(toNormalized(actual, PHOTO, { x: 500, y: 240 })).toEqual({ x: 0.525, y: 0.48 });
  expect(fromNormalized(actual, PHOTO, { x: 0.525, y: 0.48 })).toEqual({ x: 500, y: 240 });
});

test("a point beside the image (margin of a smaller image) is none", () => {
  const icon = fitView(FRAME, ICON); // 64 × 64 centered in the frame: from (368, 268) to (432, 332)
  expect(toNormalized(icon, ICON, { x: 400, y: 300 })).toEqual({ x: 0.5, y: 0.5 });
  expect(toNormalized(icon, ICON, { x: 368, y: 268 })).toEqual({ x: 0, y: 0 });
  expect(toNormalized(icon, ICON, { x: 432, y: 332 })).toEqual({ x: 1, y: 1 });
  expect(toNormalized(icon, ICON, { x: 10, y: 10 })).toBeUndefined();
  expect(toNormalized(icon, ICON, { x: 400, y: 340 })).toBeUndefined();
  expect(toNormalized(icon, ICON, { x: 367.9, y: 300 })).toBeUndefined();
});

test.each(Object.entries(views()))(
  "%s: the same image point stays the same fraction, there and back",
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

test("zooming and panning do not change which fraction lies under a frame point when zooming around it", () => {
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

test("the same point lands at the same relative position of the image at 1×, 3× and 1:1", () => {
  // The image point (0.61, 0.56) is clicked in every view where it currently is and comes back unchanged.
  const target = { x: 0.61, y: 0.56 };
  for (const [name, view] of Object.entries(views())) {
    const at = fromNormalized(view, PHOTO, target);
    const found = toNormalized(view, PHOTO, { x: Math.round(at.x), y: Math.round(at.y) });
    expect(Math.abs((found?.x ?? 9) - target.x), name).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs((found?.y ?? 9) - target.y), name).toBeLessThanOrEqual(TOLERANCE);
  }
});

test("marker and click use the rounded corner where the image actually sits", () => {
  // The image sits on whole pixels (`translate(round(x), round(y))`); otherwise the marker would be off by up to half a pixel.
  const view = { scale: 2, x: 10.4, y: -20.6 };
  const canvas = { width: 100, height: 50 };
  expect(fromNormalized(view, canvas, { x: 0, y: 0 })).toEqual({ x: 10, y: -21 });
  expect(fromNormalized(view, canvas, { x: 0.5, y: 1 })).toEqual({ x: 110, y: 79 });
  expect(toNormalized(view, canvas, { x: 110, y: 79 })).toEqual({ x: 0.5, y: 1 });
});
