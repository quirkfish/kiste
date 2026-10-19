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

test("Lage bleibt zwischen 0 und 1", () => {
  expect(clampPosition(-0.2)).toBe(0);
  expect(clampPosition(0.4)).toBe(0.4);
  expect(clampPosition(1.7)).toBe(1);
});

const FRAME = { width: 1000, height: 500 };

test("sichtbare Bildfläche: ein schmales Bild belegt nur seine Fläche, mittig im breiten Rahmen", () => {
  // Quer, aber schmaler als der Rahmen: Das Einpassen vergrößert nie, 800 × 400 bleibt 1:1.
  const landscape = { width: 800, height: 400 };
  expect(visibleRect(fitView(FRAME, landscape), landscape, FRAME)).toEqual({
    left: 100,
    top: 50,
    width: 800,
    height: 400,
  });
  // Hochformat: Der Rahmen ist höher begrenzt, das Bild schrumpft auf 250 × 500 und liegt in der Mitte.
  const portrait = { width: 500, height: 1000 };
  expect(visibleRect(fitView(FRAME, portrait), portrait, FRAME)).toEqual({
    left: 375,
    top: 0,
    width: 250,
    height: 500,
  });
  // Quadrat.
  const square = { width: 400, height: 400 };
  expect(visibleRect(fitView(FRAME, square), square, FRAME)).toEqual({
    left: 300,
    top: 50,
    width: 400,
    height: 400,
  });
  // Eingepasst und füllend: das ganze Bild im Rahmen, die Fläche ist der Rahmen.
  const wide = { width: 4000, height: 2000 };
  expect(visibleRect(fitView(FRAME, wide), wide, FRAME)).toEqual({
    left: 0,
    top: 0,
    width: 1000,
    height: 500,
  });
});

test("sichtbare Bildfläche: über den Rahmen hinaus gezoomt ist es der Rahmen, verschoben nur der Rest im Rahmen", () => {
  const portrait = { width: 500, height: 1000 };
  const fit = fitView(FRAME, portrait);
  // Auf 1:1 gezoomt ragt das Bild oben und unten hinaus, in der Breite (500 von 1000) noch nicht.
  const actual = zoomTo(fit, 1, { x: 500, y: 250 }, FRAME, portrait);
  expect(visibleRect(actual, portrait, FRAME)).toEqual({
    left: 250,
    top: 0,
    width: 500,
    height: 500,
  });
  // Stark gezoomt (3×: 1500 Pixel Breite): das Bild bedeckt den Rahmen, die Fläche ist der Rahmen.
  const zoomed = zoomTo(fit, 3, { x: 500, y: 250 }, FRAME, portrait);
  expect(visibleRect(zoomed, portrait, FRAME)).toEqual({
    left: 0,
    top: 0,
    width: 1000,
    height: 500,
  });
  // Nach links verschoben, bis der linke Rand des Rahmens im Bild liegt: weiterhin der ganze Rahmen.
  const panned = panBy(zoomed, -300, 0, FRAME, portrait);
  expect(visibleRect(panned, portrait, FRAME)).toEqual({
    left: 0,
    top: 0,
    width: 1000,
    height: 500,
  });
  // Eine frei gewählte Lage mit dem Bildrand mitten im Rahmen (so etwas liefert `clampView` nicht, aber
  // die Rechnung muss es können): links vom Bild ist Rand, rechts ragt es hinaus.
  const edge = { scale: 1, x: 600, y: -100 };
  expect(visibleRect(edge, { width: 800, height: 900 }, FRAME)).toEqual({
    left: 600,
    top: 0,
    width: 400,
    height: 500,
  });
  // Rechts endet das Bild vor dem Rand des Rahmens.
  expect(visibleRect({ scale: 1, x: -200, y: 0 }, { width: 800, height: 300 }, FRAME)).toEqual({
    left: 0,
    top: 0,
    width: 600,
    height: 300,
  });
});

test("die Ecke des Bildes wird wie beim Bild auf ganze Pixel gerundet", () => {
  expect(visibleRect({ scale: 1, x: 100.4, y: 0.6 }, { width: 200, height: 100 }, FRAME)).toEqual({
    left: 100,
    top: 1,
    width: 200,
    height: 100,
  });
});

test("Stelle der Linie: Anteil der sichtbaren Fläche, von deren linker Kante aus", () => {
  const rect = { left: 375, top: 0, width: 250, height: 500 };
  expect(splitX(0, rect)).toBe(375);
  expect(splitX(0.5, rect)).toBe(500);
  expect(splitX(1, rect)).toBe(625);
});

test("Lage unter dem Zeiger: Anteil der sichtbaren Fläche, begrenzt; ohne Fläche keine", () => {
  const rect = { left: 100, width: 400 };
  expect(positionAt(300, rect)).toBe(0.5);
  expect(positionAt(100, rect)).toBe(0);
  expect(positionAt(-50, rect)).toBe(0); // im Rand links
  expect(positionAt(9999, rect)).toBe(1); // im Rand rechts
  expect(positionAt(300, { left: 0, width: 0 })).toBeUndefined();
  // Umkehrung von `splitX`.
  for (const position of [0, 0.25, 0.5, 0.99, 1]) {
    expect(
      positionAt(splitX(position, { left: 375, width: 250 }), { left: 375, width: 250 }),
    ).toBeCloseTo(position, 10);
  }
});

test("Zuschnitte der beiden Bilder: links der Linie das erste, rechts das zweite, in Pixeln des Rahmens", () => {
  const rect = { left: 375, top: 0, width: 250, height: 500 };
  // Mitte des Bildes = Pixel 500 im Rahmen von 1000.
  expect(splitClips(0.5, rect, 1000)).toEqual({
    before: "inset(0 500px 0 0)",
    after: "inset(0 0 0 500px)",
  });
  // Die Ränder der Linie sind die Ränder des Bildes, nicht die des Rahmens.
  expect(splitClips(0, rect, 1000)).toEqual({
    before: "inset(0 625px 0 0)",
    after: "inset(0 0 0 375px)",
  });
  expect(splitClips(1, rect, 1000)).toEqual({
    before: "inset(0 375px 0 0)",
    after: "inset(0 0 0 625px)",
  });
  // Rahmen noch nicht gemessen: Anteil der Breite, bis es so weit ist.
  expect(splitClips(0.25)).toEqual({ before: "inset(0 75% 0 0)", after: "inset(0 0 0 25%)" });
});

test("Tasten: Pfeile 1 %, Bild auf/ab 10 %, Pos1/Ende an die Ränder, andere Tasten nichts", () => {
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

test("Tasten an den Rändern bleiben dort; viele Schritte summieren keinen Rundungsfehler", () => {
  expect(stepPosition(0, "ArrowLeft")).toBe(0);
  expect(stepPosition(1, "ArrowRight")).toBe(1);
  expect(stepPosition(0.95, "PageUp")).toBe(1);
  expect(stepPosition(0.04, "PageDown")).toBe(0);
  let position = 0;
  for (let i = 0; i < 30; i++) position = stepPosition(position, "ArrowRight") ?? position;
  expect(position).toBe(0.3);
  // Aus einer freien Lage (nach dem Ziehen) rastet die Taste auf ganze Prozent ein.
  expect(stepPosition(0.4137, "ArrowRight")).toBe(0.42);
});
