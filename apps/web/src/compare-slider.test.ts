import { expect, test } from "vitest";
import {
  clampPosition,
  positionAt,
  SLIDER_PAGE,
  SLIDER_STEP,
  splitClips,
  splitX,
  stepPosition,
  visibleRect,
} from "@/lib/compare-slider";
import { fitView, panBy, zoomTo } from "@/lib/image-view";

test("position stays between 0 and 1", () => {
  expect(clampPosition(-0.2)).toBe(0);
  expect(clampPosition(0.4)).toBe(0.4);
  expect(clampPosition(1.7)).toBe(1);
});

const FRAME = { width: 1000, height: 500 };

test("visible image area: a narrow image covers only its own area, centred in the wide frame", () => {
  // Landscape but narrower than the frame: fitting never enlarges, 800 × 400 stays 1:1.
  const landscape = { width: 800, height: 400 };
  expect(visibleRect(fitView(FRAME, landscape), landscape, FRAME)).toEqual({
    left: 100,
    top: 50,
    width: 800,
    height: 400,
  });
  // Portrait: the frame height limits it, the image shrinks to 250 × 500 and sits in the middle.
  const portrait = { width: 500, height: 1000 };
  expect(visibleRect(fitView(FRAME, portrait), portrait, FRAME)).toEqual({
    left: 375,
    top: 0,
    width: 250,
    height: 500,
  });
  // Square.
  const square = { width: 400, height: 400 };
  expect(visibleRect(fitView(FRAME, square), square, FRAME)).toEqual({
    left: 300,
    top: 50,
    width: 400,
    height: 400,
  });
  // Fitted and filling: the whole image in the frame, the area is the frame.
  const wide = { width: 4000, height: 2000 };
  expect(visibleRect(fitView(FRAME, wide), wide, FRAME)).toEqual({
    left: 0,
    top: 0,
    width: 1000,
    height: 500,
  });
});

test("visible image area: zoomed beyond the frame it is the frame, panned only the part left in the frame", () => {
  const portrait = { width: 500, height: 1000 };
  const fit = fitView(FRAME, portrait);
  // Zoomed to 1:1 the image extends beyond top and bottom, but not yet in width (500 of 1000).
  const actual = zoomTo(fit, 1, { x: 500, y: 250 }, FRAME, portrait);
  expect(visibleRect(actual, portrait, FRAME)).toEqual({
    left: 250,
    top: 0,
    width: 500,
    height: 500,
  });
  // Zoomed far in (3×: 1500 pixels wide): the image covers the frame, the area is the frame.
  const zoomed = zoomTo(fit, 3, { x: 500, y: 250 }, FRAME, portrait);
  expect(visibleRect(zoomed, portrait, FRAME)).toEqual({
    left: 0,
    top: 0,
    width: 1000,
    height: 500,
  });
  // Panned left until the left edge of the frame lies inside the image: still the whole frame.
  const panned = panBy(zoomed, -300, 0, FRAME, portrait);
  expect(visibleRect(panned, portrait, FRAME)).toEqual({
    left: 0,
    top: 0,
    width: 1000,
    height: 500,
  });
  // An arbitrary position with the image edge in the middle of the frame (`clampView` never produces
  // this, but the calculation must handle it): margin left of the image, overflow on the right.
  const edge = { scale: 1, x: 600, y: -100 };
  expect(visibleRect(edge, { width: 800, height: 900 }, FRAME)).toEqual({
    left: 600,
    top: 0,
    width: 400,
    height: 500,
  });
  // The image ends before the right edge of the frame.
  expect(visibleRect({ scale: 1, x: -200, y: 0 }, { width: 800, height: 300 }, FRAME)).toEqual({
    left: 0,
    top: 0,
    width: 600,
    height: 300,
  });
});

test("the image corner is rounded to whole pixels, as for the image itself", () => {
  expect(visibleRect({ scale: 1, x: 100.4, y: 0.6 }, { width: 200, height: 100 }, FRAME)).toEqual({
    left: 100,
    top: 1,
    width: 200,
    height: 100,
  });
});

test("line position: fraction of the visible area, measured from its left edge", () => {
  const rect = { left: 375, top: 0, width: 250, height: 500 };
  expect(splitX(0, rect)).toBe(375);
  expect(splitX(0.5, rect)).toBe(500);
  expect(splitX(1, rect)).toBe(625);
});

test("position under the pointer: fraction of the visible area, clamped; none without an area", () => {
  const rect = { left: 100, width: 400 };
  expect(positionAt(300, rect)).toBe(0.5);
  expect(positionAt(100, rect)).toBe(0);
  expect(positionAt(-50, rect)).toBe(0); // in the left margin
  expect(positionAt(9999, rect)).toBe(1); // in the right margin
  expect(positionAt(300, { left: 0, width: 0 })).toBeUndefined();
  // Inverse of `splitX`.
  for (const position of [0, 0.25, 0.5, 0.99, 1]) {
    expect(
      positionAt(splitX(position, { left: 375, width: 250 }), { left: 375, width: 250 }),
    ).toBeCloseTo(position, 10);
  }
});

test("clips of the two images: the first left of the line, the second right of it, in frame pixels", () => {
  const rect = { left: 375, top: 0, width: 250, height: 500 };
  // Middle of the image = pixel 500 in a frame of 1000.
  expect(splitClips(0.5, rect, 1000)).toEqual({
    before: "inset(0 500px 0 0)",
    after: "inset(0 0 0 500px)",
  });
  // The line's limits are the image edges, not the frame edges.
  expect(splitClips(0, rect, 1000)).toEqual({
    before: "inset(0 625px 0 0)",
    after: "inset(0 0 0 375px)",
  });
  expect(splitClips(1, rect, 1000)).toEqual({
    before: "inset(0 375px 0 0)",
    after: "inset(0 0 0 625px)",
  });
  // Frame not measured yet: a fraction of the width until it is.
  expect(splitClips(0.25)).toEqual({ before: "inset(0 75% 0 0)", after: "inset(0 0 0 25%)" });
});

test("keys: arrows 1 %, Page Up/Down 10 %, Home/End to the edges, other keys nothing", () => {
  expect(stepPosition(0.5, "ArrowRight")).toBe(0.5 + SLIDER_STEP);
  expect(stepPosition(0.5, "ArrowUp")).toBe(0.51);
  expect(stepPosition(0.5, "ArrowLeft")).toBe(0.49);
  expect(stepPosition(0.5, "ArrowDown")).toBe(0.49);
  expect(stepPosition(0.5, "PageUp")).toBe(0.5 + SLIDER_PAGE);
  expect(stepPosition(0.5, "PageDown")).toBe(0.4);
  expect(stepPosition(0.5, "Home")).toBe(0);
  expect(stepPosition(0.5, "End")).toBe(1);
  for (const key of ["a", "Tab", "Enter", "+", " "]) expect(stepPosition(0.5, key)).toBeUndefined();
});

test("keys at the edges stay there; many steps accumulate no rounding error", () => {
  expect(stepPosition(0, "ArrowLeft")).toBe(0);
  expect(stepPosition(1, "ArrowRight")).toBe(1);
  expect(stepPosition(0.95, "PageUp")).toBe(1);
  expect(stepPosition(0.04, "PageDown")).toBe(0);
  let position = 0;
  for (let i = 0; i < 30; i++) position = stepPosition(position, "ArrowRight") ?? position;
  expect(position).toBe(0.3);
  // From an arbitrary position (after dragging) a key snaps to whole percent.
  expect(stepPosition(0.4137, "ArrowRight")).toBe(0.42);
});
