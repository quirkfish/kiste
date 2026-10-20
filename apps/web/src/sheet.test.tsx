// Die Handy-Fassung (F-110): Wann gilt sie (`useWide`), wie heißt das Blatt von unten (`PhoneSheet`), und wie bleibt ein
// gesetzter Punkt über ihm (`liftAboveSheet`)?
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PhoneSheet } from "@/components/phone-sheet";
import { useWide } from "@/lib/hooks";
import { liftAboveSheet } from "@/lib/sheet";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** `matchMedia` mit einem Zustand, den der Test ändern kann: `matches` und die Zuhörer, die ihn melden. */
function stubWidth(wide: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: wide,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", () => query);
  return {
    set(next: boolean) {
      query.matches = next;
      for (const listener of listeners) listener();
    },
    listeners,
  };
}

test("useWide: ohne matchMedia gilt der Rechner; sonst folgt es der Breite, auch beim Drehen des Geräts", () => {
  expect(renderHook(() => useWide()).result.current).toBe(true);

  const width = stubWidth(false);
  const { result, unmount } = renderHook(() => useWide());
  expect(result.current).toBe(false);
  act(() => width.set(true));
  expect(result.current).toBe(true);
  act(() => width.set(false));
  expect(result.current).toBe(false);
  // Wer geht, hört nicht mehr zu.
  unmount();
  expect(width.listeners.size).toBe(0);
});

/** Eine Bühne an `top` im Fenster (800 hoch), in einem Container, der scrollt. */
function stage(top: number) {
  const scroller = document.createElement("div");
  scroller.style.overflowY = "auto";
  Object.defineProperty(scroller, "scrollHeight", { value: 2000 });
  Object.defineProperty(scroller, "clientHeight", { value: 800 });
  scroller.scrollBy = vi.fn();
  const element = document.createElement("div");
  element.getBoundingClientRect = () => ({ top }) as DOMRect;
  scroller.append(element);
  vi.stubGlobal("innerHeight", 800);
  return { element, scrollBy: scroller.scrollBy as ReturnType<typeof vi.fn> };
}

test("liftAboveSheet: am Handy rückt ein tief gesetzter Punkt in die obere Hälfte (40 % der Höhe)", () => {
  // Schmal (nicht breit), und die Person wünscht wenig Bewegung: Die Seite springt, statt zu gleiten.
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
  const { element, scrollBy } = stage(500);
  // Der Punkt liegt 200 unter der Oberkante der Bühne, also bei 700; die Marke ist 0,4 · 800 = 320.
  liftAboveSheet(element, 200);
  expect(scrollBy).toHaveBeenCalledWith({ top: 380, behavior: "auto" });
});

test("liftAboveSheet: ein Punkt im oberen Teil, am Rechner und ohne matchMedia lassen die Seite in Ruhe", () => {
  stubWidth(false);
  const high = stage(100);
  liftAboveSheet(high.element, 50);
  expect(high.scrollBy).not.toHaveBeenCalled();

  stubWidth(true);
  const wide = stage(500);
  liftAboveSheet(wide.element, 200);
  expect(wide.scrollBy).not.toHaveBeenCalled();

  vi.unstubAllGlobals();
  const jsdom = stage(500);
  liftAboveSheet(jsdom.element, 200);
  expect(jsdom.scrollBy).not.toHaveBeenCalled();
  expect(() => liftAboveSheet(null, 0)).not.toThrow();
});

test("PhoneSheet: am Handy ein benanntes Blatt, am Rechner nur der Inhalt an seiner Stelle ohne zweiten Namen", () => {
  // Am Rechner (und in jsdom) ist der Inhalt da, aber das Blatt heißt nicht: Das Formular darin hat seinen eigenen Namen.
  stubWidth(true);
  const { unmount } = render(
    <PhoneSheet label="New comment">
      <button type="button">Inhalt</button>
    </PhoneSheet>,
  );
  expect(screen.getByRole("button", { name: "Inhalt" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "New comment" })).toBeNull();
  unmount();

  stubWidth(false);
  render(
    <PhoneSheet label="New comment">
      <button type="button">Inhalt</button>
    </PhoneSheet>,
  );
  expect(
    screen.getByRole("group", { name: "New comment" }).contains(screen.getByText("Inhalt")),
  ).toBe(true);
});
