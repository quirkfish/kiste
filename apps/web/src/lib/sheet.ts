import { WIDE } from "@/lib/hooks";

/** Der Punkt soll im oberen Teil des Bildschirms liegen: darunter steht das Blatt mit dem Editor (und die Tastatur). */
const UPPER = 0.4;

/** Das nächste Element über `element`, das scrollt; sonst die Seite. */
function scrollerOf(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (/auto|scroll/.test(overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return document.scrollingElement;
}

/**
 * Am Handy (unter `lg`) steht der Editor zu einem Punkt als Blatt von unten und deckt den unteren Teil des Bildschirms.
 * Der Punkt, den jemand gerade auf `stage` gesetzt hat (`y` Pixel unter ihrer Oberkante), soll darüber zu sehen bleiben:
 * Liegt er tiefer, scrollt die Seite ihn nach oben. Am Rechner und ohne `matchMedia` (jsdom) geschieht nichts.
 */
export function liftAboveSheet(stage: HTMLElement | null, y: number) {
  if (!stage || window.matchMedia?.(WIDE)?.matches !== false) return;
  const height = window.visualViewport?.height ?? window.innerHeight;
  const excess = stage.getBoundingClientRect().top + y - height * UPPER;
  if (excess <= 0) return;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  scrollerOf(stage)?.scrollBy({ top: excess, behavior: calm ? "auto" : "smooth" });
}
