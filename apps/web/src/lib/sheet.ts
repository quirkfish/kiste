import { WIDE } from "@/lib/hooks";

/** The point should lie in the upper part of the screen: below it is the sheet with the editor (and the keyboard). */
const UPPER = 0.4;

/** The nearest element above `element` that scrolls; otherwise the page. */
function scrollerOf(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (/auto|scroll/.test(overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return document.scrollingElement;
}

/**
 * On a phone (below `lg`) the editor for a point is a sheet from the bottom and covers the lower part of the screen. The
 * point someone has just placed on `stage` (`y` pixels below its top edge) should stay visible above it: if it lies
 * lower, the page scrolls it up. On desktop and without `matchMedia` (jsdom) nothing happens.
 */
export function liftAboveSheet(stage: HTMLElement | null, y: number) {
  if (!stage || window.matchMedia?.(WIDE)?.matches !== false) return;
  const height = window.visualViewport?.height ?? window.innerHeight;
  const excess = stage.getBoundingClientRect().top + y - height * UPPER;
  if (excess <= 0) return;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  scrollerOf(stage)?.scrollBy({ top: excess, behavior: calm ? "auto" : "smooth" });
}
