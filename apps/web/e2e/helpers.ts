// Shared helpers of the E2E tests: the sidebar, for images sizes, pixel colors from screenshots and real touches, and
// on the phone the findings on overflow and touch targets.
import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures.ts";

/** The sidebar: the main navigation and the projects are separate navigations inside it. */
export const sidebar = (page: Page) => page.locator("#sidebar");
/** Main navigation of the sidebar: start page and library. */
export const mainNav = (page: Page) => page.getByRole("navigation", { name: "Main" });
/** The projects in the sidebar. */
export const projectNav = (page: Page) => page.getByRole("navigation", { name: "Projects" });
/**
 * The notice about actions on candidate sets at the top edge (ADR 0020): "Taken: #3 · Set · Undo" while the action is
 * held back, then briefly "Open asset", on failure "Try again". `data-state` is `held`, `sending`, `failed` or `done`.
 */
export const heldNotice = (page: Page) => page.locator("[data-slot=held-notice]");

/**
 * Opens a tab next to the stage on the asset page (ADR 0029): `Details`, `Versions` or `Comments`. The names carry a
 * number after them ("Versions 2"), hence matching the start.
 */
export async function assetTab(page: Page, name: "Details" | "Versions" | "Comments") {
  const tab = page.getByRole("tab", { name: new RegExp(`^${name}`) });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Picks the entry `name` in the "…" menu of the asset page (ADR 0029). */
export async function assetAction(page: Page, name: string) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/**
 * Row (table) or card (grid) of a hit in the library and the project view, by its full name.
 */
export const hitRow = (page: Page, name: string) =>
  page
    .locator("main [data-hit-id]")
    .filter({ has: page.locator(`[data-hit-name=${JSON.stringify(name)}]`) });

/**
 * Drags files onto the page the way the browser reports a drop from the file manager (`dragenter`, `dragover`, `drop`
 * on `body`). Returns whether the page cancelled the drop (`preventDefault`): only then does the browser not open it
 * itself. A real drop that replaces the app with the file cannot be triggered synthetically.
 */
export async function dropFiles(
  page: Page,
  files: { name: string; type: string; bytes: Buffer }[],
) {
  return page.evaluate(
    (dropped) => {
      const transfer = new DataTransfer();
      for (const { name, type, base64 } of dropped) {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        transfer.items.add(new File([bytes], name, { type }));
      }
      let prevented = false;
      for (const type of ["dragenter", "dragover", "drop"]) {
        const event = new DragEvent(type, {
          dataTransfer: transfer,
          bubbles: true,
          cancelable: true,
        });
        document.body.dispatchEvent(event);
        if (type === "drop") prevented = event.defaultPrevented;
      }
      return prevented;
    },
    files.map((file) => ({ ...file, base64: file.bytes.toString("base64") })),
  );
}

/** The size of a visible element in page pixels. */
export async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error("Element not visible");
  return rect;
}

/** The distinct colors (as `r,g,b`) in an area of the page, from a real screenshot. */
export async function colorsIn(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
) {
  const shot = (await page.screenshot({ clip })).toString("base64");
  const reader = await page.context().newPage();
  try {
    return await reader.evaluate(async (data) => {
      const response = await fetch(`data:image/png;base64,${data}`);
      const bitmap = await createImageBitmap(await response.blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas");
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const colors = new Set<string>();
      for (let i = 0; i < pixels.length; i += 4) {
        colors.add(`${pixels[i]},${pixels[i + 1]},${pixels[i + 2]}`);
      }
      return [...colors];
    }, shot);
  } finally {
    await reader.close();
  }
}

/** The colors (as `r,g,b`) of a single pixel row of the page, left to right, from a real screenshot. */
export async function pixelRow(page: Page, row: { x: number; y: number; width: number }) {
  const shot = (await page.screenshot({ clip: { ...row, height: 1 } })).toString("base64");
  const reader = await page.context().newPage();
  try {
    return await reader.evaluate(async (data) => {
      const response = await fetch(`data:image/png;base64,${data}`);
      const bitmap = await createImageBitmap(await response.blob());
      const canvas = new OffscreenCanvas(bitmap.width, 1);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas");
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, 1).data;
      const colors: string[] = [];
      for (let i = 0; i < pixels.length; i += 4) {
        colors.push(`${pixels[i]},${pixels[i + 1]},${pixels[i + 2]}`);
      }
      return colors;
    }, shot);
  } finally {
    await reader.close();
  }
}

/** One finger: path from `from` to `to` (page pixels). */
export type Finger = { from: { x: number; y: number }; to: { x: number; y: number } };

/**
 * Real touches through CDP, through the same input handling as a finger on the phone (so `touch-action` applies
 * too): all fingers touch down at once, move in `steps` equal steps and lift.
 */
export async function touch(page: Page, fingers: Finger[], steps = 12) {
  const cdp = await page.context().newCDPSession(page);
  const at = (t: number) =>
    fingers.map(({ from, to }, id) => ({
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      id,
    }));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
  for (let step = 1; step <= steps; step++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: at(step / steps),
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/**
 * How different two screenshots (PNG) of an orange model look: 0 for the same silhouette, 1 without overlap (the
 * share of pixels that are "model" in exactly one of the images among all that are in either). Only the model's color
 * counts; the fine floor grid and the edges (anti-aliasing, fractions of a pixel) change with the stage's position on
 * the page and are left out. With different sizes, the shared area from the top left counts.
 */
export async function silhouetteDistance(page: Page, a: Buffer, b: Buffer) {
  const reader = await page.context().newPage();
  try {
    return await reader.evaluate(
      async ([first, second]) => {
        const decode = async (data: string) => {
          const response = await fetch(`data:image/png;base64,${data}`);
          return createImageBitmap(await response.blob());
        };
        const [one, two] = await Promise.all([decode(first as string), decode(second as string)]);
        const width = Math.min(one.width, two.width);
        const height = Math.min(one.height, two.height);
        const read = (bitmap: ImageBitmap) => {
          const canvas = new OffscreenCanvas(width, height);
          const context = canvas.getContext("2d");
          if (!context) throw new Error("No canvas");
          context.drawImage(bitmap, 0, 0);
          return context.getImageData(0, 0, width, height).data;
        };
        // Orange: clearly more red than green and more green than blue (gray, white and the blue edges do not count).
        const model = (pixels: Uint8ClampedArray, i: number) =>
          (pixels[i] ?? 0) - (pixels[i + 1] ?? 0) > 30 &&
          (pixels[i + 1] ?? 0) - (pixels[i + 2] ?? 0) > 20;
        const [x, y] = [read(one), read(two)];
        let either = 0;
        let both = 0;
        for (let i = 0; i < x.length; i += 4) {
          const [inOne, inTwo] = [model(x, i), model(y, i)];
          if (inOne || inTwo) either++;
          if (inOne && inTwo) both++;
        }
        return either === 0 ? 0 : 1 - both / either;
      },
      [a.toString("base64"), b.toString("base64")],
    );
  } finally {
    await reader.close();
  }
}

/**
 * Where the page sticks out horizontally beyond the screen, as a readable list (empty: nowhere). That is more than "does
 * the page scroll?": an element reaching past the edge is caught even when an ancestor clips it (`overflow: hidden`)
 * and the page therefore does not scroll.
 */
export async function sidewaysFindings(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const describe = (el: Element) => {
      const name =
        el.getAttribute("aria-label") ||
        (el as HTMLElement).innerText?.trim().replace(/\s+/g, " ").slice(0, 40) ||
        el.getAttribute("title") ||
        "";
      return `${el.getAttribute("role") || el.tagName.toLowerCase()} "${name}"`;
    };
    const width = document.documentElement.clientWidth;
    const found: string[] = [];
    if (document.documentElement.scrollWidth > width) {
      found.push(`page: scrollWidth ${document.documentElement.scrollWidth} > ${width}`);
    }
    window.scrollTo(40, window.scrollY);
    if (window.scrollX > 0) found.push(`page: scrolls sideways by ${window.scrollX}`);
    window.scrollTo(0, window.scrollY);
    for (const el of document.querySelectorAll("main, #root, body")) {
      if (el.scrollWidth > el.clientWidth) {
        found.push(
          `${describe(el)}: scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}`,
        );
      }
    }
    const outside: Element[] = [];
    for (const el of document.querySelectorAll("body *")) {
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      // Nobody sees the texts for screen readers (sr-only).
      if (el.closest(".sr-only")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 2 && rect.height <= 2) continue;
      if (rect.left < -0.5 || rect.right > width + 0.5) outside.push(el);
    }
    // A crop (an image in a small frame that clips it) does not stick out as long as the frame is on screen. A frame
    // that is cut at the edge of the page is different: something is missing there.
    const cropped = (el: Element) => {
      for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
        if (getComputedStyle(box).overflowX === "visible") continue;
        const rect = box.getBoundingClientRect();
        return rect.left > 1 && rect.right < width - 1;
      }
      return false;
    };
    // Only the outermost element of each chain: it is enough that something sticks out.
    for (const el of outside) {
      if (cropped(el)) continue;
      if (outside.some((other) => other !== el && other.contains(el))) continue;
      const rect = el.getBoundingClientRect();
      found.push(
        `${describe(el)} spans ${Math.round(rect.left)} to ${Math.round(rect.right)} of ${width}`,
      );
    }
    return found;
  });
}

/** Everything you tap or click. Checkboxes and radio buttons count with their label (the label is what gets hit). */
const TARGETS =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"]';

/**
 * The controls of the page that are smaller than `minimum` pixels (default 44) in one direction, as a readable list
 * with role, name and size. The element's bounding box counts; for checkboxes and radio buttons that of their label,
 * and a touch target that an absolutely positioned `::before` or `::after` enlarges beyond the edge (the pins) counts
 * too. Links in the running text of rendered Markdown (`.markdown`) do not count (WCAG 2.5.8, "inline"). `except`
 * excludes elements matched by a selector list (only with a reason at the call).
 */
export async function smallTargets(page: Page, minimum = 44, except = ""): Promise<string[]> {
  return page.evaluate(
    ({ minimum, except, targets }) => {
      const describe = (el: Element) => {
        const name =
          el.getAttribute("aria-label") ||
          (el as HTMLElement).innerText?.trim().replace(/\s+/g, " ").slice(0, 40) ||
          el.getAttribute("title") ||
          el.getAttribute("name") ||
          "";
        return `${el.getAttribute("role") || el.tagName.toLowerCase()} "${name}"`;
      };
      /** The area a finger hits: the element together with its absolutely positioned pseudo-elements. */
      const reach = (el: Element) => {
        const rect = el.getBoundingClientRect();
        let { left, top, right, bottom } = rect;
        const origin = { x: rect.left + el.clientLeft, y: rect.top + el.clientTop };
        for (const which of ["::before", "::after"]) {
          const style = getComputedStyle(el, which);
          if (style.content === "none" || style.position !== "absolute") continue;
          const shift = new DOMMatrixReadOnly(
            style.transform === "none" ? undefined : style.transform,
          );
          const x = origin.x + Number.parseFloat(style.left) + shift.m41;
          const y = origin.y + Number.parseFloat(style.top) + shift.m42;
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x + Number.parseFloat(style.width));
          bottom = Math.max(bottom, y + Number.parseFloat(style.height));
        }
        return { width: right - left, height: bottom - top };
      };
      const found: string[] = [];
      for (const el of document.querySelectorAll(targets)) {
        if (!el.checkVisibility({ visibilityProperty: true })) continue;
        if (el.closest("[inert], [aria-hidden='true']")) continue;
        if (except && el.matches(except)) continue;
        if (getComputedStyle(el).pointerEvents === "none") continue;
        // Invisible (sr-only): not a target for a finger.
        if (el.closest(".sr-only")) continue;
        // A link in the running text of rendered Markdown is as tall as the line (the "inline" exception of WCAG
        // 2.5.8); a 44 px tall target would tear the paragraph apart.
        if (el.matches(".markdown :is(p, li, td, th, blockquote) a")) continue;
        let box = reach(el);
        // A checkbox or radio button: the label is the touch target.
        if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
          const label = el.labels?.[0];
          if (label && reach(label).width * reach(label).height > box.width * box.height) {
            box = reach(label);
          }
        }
        if (box.width <= 2 && box.height <= 2) continue;
        if (box.width < minimum - 0.5 || box.height < minimum - 0.5) {
          found.push(
            `${describe(el)}: ${Math.round(box.width * 10) / 10} x ${Math.round(box.height * 10) / 10}`,
          );
        }
      }
      return found;
    },
    { minimum, except, targets: TARGETS },
  );
}

/**
 * The fields for typing and selecting whose text is smaller than 16 px: iOS zooms into them on tap (and leaves the page
 * zoomed afterwards), which contradicts "without zooming".
 */
export async function smallFields(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const selector =
      'textarea, select, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="range"])';
    for (const el of document.querySelectorAll(selector)) {
      if (!el.checkVisibility({ visibilityProperty: true }) || el.closest(".sr-only")) continue;
      const size = Number.parseFloat(getComputedStyle(el).fontSize);
      if (size < 16) {
        const name =
          el.getAttribute("aria-label") || el.getAttribute("name") || el.tagName.toLowerCase();
        found.push(`${el.tagName.toLowerCase()} "${name}": ${size} px`);
      }
    }
    return found;
  });
}

/**
 * Opens the "…" menu of a cast row and picks an entry in it (ADR 0029: comment, needed for …, history). `History` is a
 * toggle (`menuitemcheckbox`), the others are `menuitem`.
 */
export async function castRowMenu(page: Page, name: string, item: string) {
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  const menu = page.getByRole("menu");
  await menu
    .getByRole(item === "History" ? "menuitemcheckbox" : "menuitem", { name: item })
    .click();
  await expect(menu).toHaveCount(0);
}

/**
 * The verdict on a page on the phone: nothing sticks out sideways, every control is at least 44 px, and no field has
 * text so small that iOS zooms into it. With `expect.soft`, so that a run reports all pages of a flow instead of only
 * the first, and with the place (`where`) in the message.
 */
export async function expectPhoneFit(page: Page, where: string, except = "") {
  // A dialog that is still fading in (it grows from 95 % to 100 %) is 5 % too small: measure afterwards.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) =>
          Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)),
        )
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
  const sideways = await sidewaysFindings(page);
  expect.soft(sideways, `${where}: sticks out sideways`).toEqual([]);
  const small = await smallTargets(page, 44, except);
  expect.soft(small, `${where}: targets under 44 px`).toEqual([]);
  expect.soft(await smallFields(page), `${where}: fields with text under 16 px`).toEqual([]);
}

/**
 * Sets insets as with a notch and a home indicator (`env(safe-area-inset-*)`, Chromium through CDP): without them the
 * values are 0, and a test would never see whether the page respects them.
 */
export async function emulateSafeArea(
  page: Page,
  insets: { top?: number; right?: number; bottom?: number; left?: number },
) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", {
    insets: { top: 0, right: 0, bottom: 0, left: 0, ...insets },
  });
}

/**
 * Opens the library filters if they are closed (ADR 0029: popover on the desktop, sheet on the phone) and returns them.
 */
export async function libraryFilters(page: Page) {
  const filters = page.getByRole("dialog", { name: "Filters" });
  if (!(await filters.isVisible())) await page.getByRole("button", { name: /^Filters/ }).click();
  await expect(filters).toBeVisible();
  return filters;
}

/**
 * The text on the clipboard, with line ends as the page wrote them: on Windows Chromium stores text with CRLF (the
 * platform's convention) and reads it back that way, although the page copied `\n`.
 */
export const clipboardText = async (page: Page) =>
  (await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n");
