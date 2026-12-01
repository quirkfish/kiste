// The phone layout (F-110): when does it apply (`useWide`), what is the bottom sheet called (`PhoneSheet`), and how does a
// placed pin stay above it (`liftAboveSheet`)?
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PhoneSheet } from "@/components/phone-sheet";
import { useWide } from "@/lib/hooks";
import { liftAboveSheet } from "@/lib/sheet";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** `matchMedia` with state the test can change: `matches` and the listeners that report it. */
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

test("useWide: without matchMedia the desktop applies; otherwise it follows the width, also when the device rotates", () => {
  expect(renderHook(() => useWide()).result.current).toBe(true);

  const width = stubWidth(false);
  const { result, unmount } = renderHook(() => useWide());
  expect(result.current).toBe(false);
  act(() => width.set(true));
  expect(result.current).toBe(true);
  act(() => width.set(false));
  expect(result.current).toBe(false);
  // Unmounting removes the listener.
  unmount();
  expect(width.listeners.size).toBe(0);
});

/** A stage at `top` in the window (800 high), inside a scrolling container. */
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

test("liftAboveSheet: on a phone a pin placed low moves into the upper half (40 % of the height)", () => {
  // Narrow (not wide), and the person prefers reduced motion: the page jumps instead of gliding.
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
  const { element, scrollBy } = stage(500);
  // The pin is 200 below the top of the stage, i.e. at 700; the mark is 0.4 · 800 = 320.
  liftAboveSheet(element, 200);
  expect(scrollBy).toHaveBeenCalledWith({ top: 380, behavior: "auto" });
});

test("liftAboveSheet: a pin in the upper part, the desktop and a missing matchMedia leave the page alone", () => {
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

test("PhoneSheet: on a phone a named sheet, on the desktop just the content in place without a second name", () => {
  // On the desktop (and in jsdom) the content is there but the sheet has no name: the form inside has its own.
  stubWidth(true);
  const { unmount } = render(
    <PhoneSheet label="New comment">
      <button type="button">Content</button>
    </PhoneSheet>,
  );
  expect(screen.getByRole("button", { name: "Content" })).toBeTruthy();
  expect(screen.queryByRole("group", { name: "New comment" })).toBeNull();
  unmount();

  stubWidth(false);
  render(
    <PhoneSheet label="New comment">
      <button type="button">Content</button>
    </PhoneSheet>,
  );
  expect(
    screen.getByRole("group", { name: "New comment" }).contains(screen.getByText("Content")),
  ).toBe(true);
});
