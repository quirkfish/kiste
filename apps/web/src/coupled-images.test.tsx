import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ImageDisplay } from "@/components/asset-detail/image-display";
import type { SharedView } from "@/lib/coupled-view";
import "./test-utils";

/** Der Rahmen jeder Karte hat in jsdom keine Größe; hier misst er 800 × 600. */
beforeEach(() => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  Element.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
});

const stage = (name: string) => screen.getByRole("application", { name: `Image view: ${name}` });
/** Die Lage des Bildes einer Karte: Verschiebung und Maßstab aus dem `transform` seiner Fläche. */
function placement(name: string) {
  const img = screen.getByRole("img", { name }) as HTMLImageElement;
  const style = (img.parentElement as HTMLElement).style.transform;
  const [, x, y, scale] =
    /translate\((-?\d+)px, (-?\d+)px\)(?: scale\(([\d.]+)\))?/.exec(style) ?? [];
  return { x: Number(x), y: Number(y), scale: Number(scale) };
}
const press = (name: string, key: string) => fireEvent.keyDown(stage(name), { key });

/** Zwei Karten, die sich eine Lage teilen (`coupled`); das erste Bild ist 4000 × 3000, das zweite 2000 × 1000. */
function Pair({ coupled = true, third = false }: { coupled?: boolean; third?: boolean }) {
  const [value, onChange] = useState<SharedView>();
  const shared = coupled ? { value, onChange } : undefined;
  return (
    <>
      <ImageDisplay src="/a.png" width={4000} height={3000} alt="A" compact shared={shared} />
      <ImageDisplay src="/b.png" width={2000} height={1000} alt="B" compact shared={shared} />
      {third && (
        <ImageDisplay src="/c.png" width={1000} height={1000} alt="C" compact shared={shared} />
      )}
    </>
  );
}

/** Der Anteil des Bildes (0 bis 1), der in der Mitte des Rahmens liegt. */
const middleOf = (name: string, width: number, height: number) => {
  const { x, y, scale } = placement(name);
  return { x: (400 - x) / (width * scale), y: (300 - y) / (height * scale) };
};

test("eingepasst hat jede Karte ihren eigenen Maßstab", () => {
  render(<Pair />);
  expect(placement("A").scale).toBeCloseTo(0.2, 6);
  expect(placement("B").scale).toBeCloseTo(0.4, 6);
});

test("Zoomen in einer Karte zoomt alle: derselbe Maßstab gegenüber dem Einpassen", () => {
  render(<Pair />);
  press("A", "+");
  expect(placement("A").scale).toBeCloseTo(0.25, 6);
  expect(placement("B").scale).toBeCloseTo(0.5, 6);
  press("B", "+");
  expect(placement("A").scale).toBeCloseTo(0.3125, 6);
  expect(placement("B").scale).toBeCloseTo(0.625, 6);
});

test("Verschieben in einer Karte verschiebt den Ausschnitt in allen: dieselbe Stelle des Bildes liegt in der Mitte", () => {
  render(<Pair />);
  for (let i = 0; i < 4; i++) press("A", "+");
  press("A", "ArrowLeft"); // der Ausschnitt wandert nach links
  press("A", "ArrowUp");
  const a = middleOf("A", 4000, 3000);
  const b = middleOf("B", 2000, 1000);
  expect(a.x).toBeLessThan(0.5);
  expect(b.x).toBeCloseTo(a.x, 2);
  expect(b.y).toBeCloseTo(a.y, 2);
});

test("Einpassen in einer Karte passt alle ein", () => {
  render(<Pair />);
  press("A", "+");
  press("B", "0");
  expect(placement("A").scale).toBeCloseTo(0.2, 6);
  expect(placement("B").scale).toBeCloseTo(0.4, 6);
});

test("ohne Kopplung bleibt jede Karte für sich", () => {
  render(<Pair coupled={false} />);
  press("A", "+");
  expect(placement("A").scale).toBeCloseTo(0.25, 6);
  expect(placement("B").scale).toBeCloseTo(0.4, 6);
});

test("wer die Kopplung löst, behält die Ansicht: Keine Karte springt zurück", () => {
  const { rerender } = render(<Pair />);
  press("A", "+");
  press("A", "+");
  expect(placement("B").scale).toBeCloseTo(0.625, 6);
  rerender(<Pair coupled={false} />);
  expect(placement("A").scale).toBeCloseTo(0.3125, 6);
  expect(placement("B").scale).toBeCloseTo(0.625, 6);
  // Danach ändert jede Karte nur sich.
  press("B", "0");
  expect(placement("B").scale).toBeCloseTo(0.4, 6);
  expect(placement("A").scale).toBeCloseTo(0.3125, 6);
});

test("eine Karte, die später dazukommt, übernimmt die gemeinsame Ansicht", () => {
  const { rerender } = render(<Pair />);
  press("A", "+");
  rerender(<Pair third />);
  // 1000 × 1000 im Rahmen 800 × 600: eingepasst 0,6; mit Zoom 1,25 bleibt es 0,75.
  expect(placement("C").scale).toBeCloseTo(0.75, 6);
});

test("das Werkzeug eines Bildes bleibt bei den Tasten der Bühne: Esc nimmt nichts zurück, was die anderen betrifft", () => {
  render(<Pair />);
  press("A", "+");
  press("A", "Escape");
  expect(placement("B").scale).toBeCloseTo(0.5, 6);
});

test("eine kompakte Karte hat keine eigene Werkzeugleiste: Zoom, Maß und Schachbrett gehören der Ansicht darüber", () => {
  render(<Pair />);
  expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Fit to window" })).toBeNull();
  expect(screen.queryByText(/px$/)).toBeNull();
});
