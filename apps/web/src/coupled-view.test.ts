import { describe, expect, test } from "vitest";
import { fromShared, toShared, zoomShared } from "@/lib/coupled-view";
import { fitScale, isFit, MAX_SCALE, sameView } from "@/lib/image-view";

const frame = { width: 400, height: 300 };
const image = { width: 1024, height: 768 };
const fit = fitScale(frame, image);

describe("toShared", () => {
  test("eingepasst gibt es keine gemeinsame Lage: Die Karten folgen ihrem Rahmen", () => {
    expect(toShared({ scale: fit, x: 0, y: 0 }, frame, image)).toBeUndefined();
  });

  test("vergrößert: Zoom gegenüber dem Einpassen und die Mitte des Rahmens als Anteil des Bildes", () => {
    // Doppelt so groß wie eingepasst, das Bild links oben bei (-100, -50) im Rahmen.
    const scale = fit * 2;
    const shared = toShared({ scale, x: -100, y: -50 }, frame, image);
    expect(shared?.zoom).toBeCloseTo(2, 9);
    expect(shared?.cx).toBeCloseTo((200 + 100) / (image.width * scale), 9);
    expect(shared?.cy).toBeCloseTo((150 + 50) / (image.height * scale), 9);
  });
});

describe("fromShared", () => {
  test("Hin und zurück ergibt dieselbe Lage", () => {
    const view = { scale: fit * 3, x: -300, y: -120 };
    const shared = toShared(view, frame, image);
    expect(shared).toBeDefined();
    if (shared) expect(sameView(fromShared(shared, frame, image), view)).toBe(true);
  });

  test("eine andere Karte zeigt dieselbe Stelle im selben Maßstab: anderes Bild, anderer Rahmen", () => {
    const shared = { zoom: 2, cx: 0.25, cy: 0.75 };
    const otherFrame = { width: 300, height: 300 };
    const otherImage = { width: 512, height: 512 };
    const view = fromShared(shared, otherFrame, otherImage);
    const otherFit = fitScale(otherFrame, otherImage);
    expect(view.scale).toBeCloseTo(otherFit * 2, 9);
    // Die Mitte des Rahmens liegt auf (25 %, 75 %) des Bildes.
    expect((otherFrame.width / 2 - view.x) / (otherImage.width * view.scale)).toBeCloseTo(0.25, 9);
    expect((otherFrame.height / 2 - view.y) / (otherImage.height * view.scale)).toBeCloseTo(
      0.75,
      9,
    );
  });

  test("die Lage bleibt gültig: Das Bild lässt den Rahmen nie frei, der Zoom nie unter dem Einpassen", () => {
    const edge = fromShared({ zoom: 4, cx: 0, cy: 1 }, frame, image);
    expect(edge.x).toBe(0);
    expect(edge.y).toBeCloseTo(frame.height - image.height * edge.scale, 9);
    const small = fromShared({ zoom: 0.2, cx: 0.5, cy: 0.5 }, frame, image);
    expect(isFit(small, frame, image)).toBe(true);
  });
});

describe("zoomShared", () => {
  test("aus dem Einpassen heraus zoomt um die Mitte des Bildes", () => {
    expect(zoomShared(undefined, 1.25)).toEqual({ zoom: 1.25, cx: 0.5, cy: 0.5 });
  });

  test("hinein und heraus: Die Mitte bleibt, bei 1 ist es wieder eingepasst", () => {
    const zoomed = zoomShared({ zoom: 1.25, cx: 0.3, cy: 0.6 }, 1.25);
    expect(zoomed?.zoom).toBeCloseTo(1.5625, 9);
    expect(zoomed).toMatchObject({ cx: 0.3, cy: 0.6 });
    expect(zoomShared({ zoom: 1.25, cx: 0.3, cy: 0.6 }, 1 / 1.25)).toBeUndefined();
    expect(zoomShared(undefined, 0.8)).toBeUndefined();
  });

  test("nicht über die größte Vergrößerung hinaus", () => {
    expect(zoomShared({ zoom: MAX_SCALE, cx: 0.5, cy: 0.5 }, 2)?.zoom).toBe(MAX_SCALE);
  });
});
