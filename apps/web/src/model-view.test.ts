import { describe, expect, test, vi } from "vitest";
import {
  applyViewKey,
  type Bounds,
  frameBounds,
  gridSpacing,
  type KeyControls,
} from "@/lib/model-view";

/** Die Box aus `packages/core/test/fixtures/box.glb`: 2 m × 1 m × 0,5 m um den Ursprung. */
const BOX: Bounds = {
  min: [-1, -0.5, -0.25],
  max: [1, 0.5, 0.25],
};
const length = (v: number[]) => Math.hypot(...v);
/** Abstand der Kamera von ihrem Ziel. */
const distanceOf = (frame: ReturnType<typeof frameBounds>) =>
  length(frame.position.map((v, i) => v - (frame.target[i] ?? 0)));

describe("frameBounds", () => {
  test("blickt auf die Mitte, mit Abstand für die ganze Box; das Gitter liegt an ihrer Unterkante", () => {
    const frame = frameBounds(BOX, 16 / 9);
    const radius = Math.hypot(2, 1, 0.5) / 2;
    expect(frame.target).toEqual([0, 0, 0]);
    expect(frame.radius).toBeCloseTo(radius);
    expect(frame.floor).toBe(-0.5);
    // Die umschließende Kugel passt in den senkrechten Öffnungswinkel (45°), mit etwas Luft.
    const distance = length(frame.position);
    expect(Math.asin(radius / distance)).toBeLessThan((22.5 * Math.PI) / 180);
    expect(distance).toBeLessThan(radius * 4);
    // Von vorn rechts oben: positive X-, Y- und Z-Anteile.
    expect(frame.position.every((v) => v > 0)).toBe(true);
    expect(frame.near).toBeLessThan(distance - radius);
    expect(frame.far).toBeGreaterThan(frame.maxDistance + radius);
    expect(frame.minDistance).toBeLessThan(frame.maxDistance);
  });

  test("im Hochformat bestimmt die schmale Seite den Abstand", () => {
    const wide = length(frameBounds(BOX, 2).position);
    const tall = length(frameBounds(BOX, 0.5).position);
    expect(tall).toBeGreaterThan(wide * 1.5);
  });

  test("der Abstand wächst mit der Größe; die Mitte folgt der Box", () => {
    const big = frameBounds({ min: [10, 0, 10], max: [30, 20, 30] }, 1);
    expect(big.target).toEqual([20, 10, 20]);
    expect(big.floor).toBe(0);
    expect(distanceOf(big)).toBeGreaterThan(distanceOf(frameBounds(BOX, 1)) * 10);
  });

  test("leere oder ungültige Box: ein Würfel von 1 m als Ersatz, kein NaN", () => {
    const empty: Bounds = {
      min: [Infinity, Infinity, Infinity],
      max: [-Infinity, -Infinity, -Infinity],
    };
    for (const bounds of [
      undefined,
      empty,
      { min: [0, Number.NaN, 0], max: [1, 1, 1] } as Bounds,
    ]) {
      const frame = frameBounds(bounds, 1);
      expect(frame.target).toEqual([0, 0.5, 0]);
      expect(Object.values(frame).flat().every(Number.isFinite)).toBe(true);
    }
    // Ein einzelner Punkt hat keine Ausdehnung, bekommt aber trotzdem Abstand.
    const point = frameBounds({ min: [1, 1, 1], max: [1, 1, 1] }, 1);
    expect(distanceOf(point)).toBeGreaterThan(0);
  });
});

test("gridSpacing: Meter-Raster, bei kleinen Modellen dazu 10 cm", () => {
  expect(gridSpacing(1.15)).toEqual({ cell: 0.1, section: 1 });
  expect(gridSpacing(5)).toEqual({ cell: 0.1, section: 1 });
  expect(gridSpacing(50)).toEqual({ cell: 1, section: 1 });
});

test("gridSpacing: kleine Modelle bekommen ein feineres Raster (10 cm/1 cm, 1 cm/1 mm)", () => {
  expect(gridSpacing(0.5)).toEqual({ cell: 0.01, section: 0.1 });
  expect(gridSpacing(0.2)).toEqual({ cell: 0.01, section: 0.1 });
  // Die Miniatur aus #286: 20 × 41,3 × 16 mm, Radius etwa 2,4 cm.
  expect(gridSpacing(0.024)).toEqual({ cell: 0.001, section: 0.01 });
});

describe("applyViewKey", () => {
  function controls() {
    return {
      getAzimuthalAngle: vi.fn(() => 1),
      setAzimuthalAngle: vi.fn<(angle: number) => void>(),
      getPolarAngle: vi.fn(() => 1),
      setPolarAngle: vi.fn<(angle: number) => void>(),
      dollyIn: vi.fn<(scale: number) => void>(),
      dollyOut: vi.fn<(scale: number) => void>(),
      reset: vi.fn<() => void>(),
    } satisfies KeyControls;
  }
  const STEP = Math.PI / 12;

  test("Pfeile drehen um 15°, + und - zoomen, 0 setzt zurück", () => {
    const c = controls();
    expect(applyViewKey("ArrowLeft", c)).toBe(true);
    expect(c.setAzimuthalAngle).toHaveBeenLastCalledWith(1 - STEP);
    applyViewKey("ArrowRight", c);
    expect(c.setAzimuthalAngle).toHaveBeenLastCalledWith(1 + STEP);
    applyViewKey("ArrowUp", c);
    expect(c.setPolarAngle).toHaveBeenLastCalledWith(1 - STEP);
    applyViewKey("ArrowDown", c);
    expect(c.setPolarAngle).toHaveBeenLastCalledWith(1 + STEP);
    // Wie beim Mausrad der OrbitControls: ein Faktor unter 1.
    applyViewKey("+", c);
    expect(c.dollyIn).toHaveBeenCalledWith(0.8);
    applyViewKey("-", c);
    expect(c.dollyOut).toHaveBeenCalledWith(0.8);
    applyViewKey("0", c);
    expect(c.reset).toHaveBeenCalledOnce();
  });

  test("andere Tasten gehören nicht zur Ansicht", () => {
    const c = controls();
    expect(applyViewKey("Tab", c)).toBe(false);
    expect(applyViewKey("a", c)).toBe(false);
    expect(Object.values(c).filter((fn) => fn.mock.calls.length > 0)).toEqual([]);
  });
});
