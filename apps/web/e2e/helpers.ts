// Gemeinsame Helfer der E2E-Tests: die Seitenleiste sowie bei Bildern Maße, Pixelfarben aus Screenshots und echte
// Berührungen, am Handy die Befunde zu Überlauf und Tippflächen.
import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures.ts";

/** Die Seitenleiste: Hauptnavigation und Projekte sind darin je eine eigene Navigation. */
export const sidebar = (page: Page) => page.locator("#sidebar");
/** Hauptnavigation der Seitenleiste: Start und Bibliothek. */
export const mainNav = (page: Page) => page.getByRole("navigation", { name: "Main" });
/** Die Projekte der Seitenleiste. */
export const projectNav = (page: Page) => page.getByRole("navigation", { name: "Projects" });
/**
 * Die Hinweise zu den Aktionen an Kandidaten-Sets am oberen Rand (ADR 0020): „Taken: #3 · Set · Undo“, solange die Aktion
 * zurückgehalten wird, danach kurz „Open asset“, gescheitert „Try again“. `data-state` ist `held`, `sending`, `failed` oder
 * `done`.
 */
export const heldNotice = (page: Page) => page.locator("[data-slot=held-notice]");

/**
 * Öffnet auf der Asset-Seite einen Reiter neben der Bühne (ADR 0029): `Details`, `Versions` oder `Comments`. Die Namen
 * tragen eine Zahl dahinter („Versions 2“), darum der Anfang.
 */
export async function assetTab(page: Page, name: "Details" | "Versions" | "Comments") {
  const tab = page.getByRole("tab", { name: new RegExp(`^${name}`) });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Wählt im Menü „…“ der Asset-Seite (ADR 0029) den Eintrag `name`; früher war er ein Knopf im Kopf. */
export async function assetAction(page: Page, name: string) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/**
 * Zeile (Tabelle) oder Karte (Raster) eines Treffers der Bibliothek und der Projektansicht, nach dem vollen Namen.
 */
export const hitRow = (page: Page, name: string) =>
  page
    .locator("main [data-hit-id]")
    .filter({ has: page.locator(`[data-hit-name=${JSON.stringify(name)}]`) });

/**
 * Zieht Dateien auf die Seite, wie der Browser es bei einem Drop aus dem Dateimanager meldet (`dragenter`, `dragover`,
 * `drop` an `body`). Gibt zurück, ob die Seite den Drop abgebrochen hat (`preventDefault`): Nur dann öffnet ihn der
 * Browser nicht selbst. Ein echter Drop, der die App durch die Datei ersetzt, lässt sich synthetisch nicht auslösen.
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

/** Die Maße eines sichtbaren Elements in Pixeln der Seite. */
export async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error("Element nicht sichtbar");
  return rect;
}

/** Die verschiedenen Farben (als `r,g,b`) in einem Bereich der Seite, aus einem echten Screenshot. */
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
      if (!context) throw new Error("Kein Canvas");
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

/** Die Farben (als `r,g,b`) einer einzelnen Pixelzeile der Seite, von links nach rechts, aus einem echten Screenshot. */
export async function pixelRow(page: Page, row: { x: number; y: number; width: number }) {
  const shot = (await page.screenshot({ clip: { ...row, height: 1 } })).toString("base64");
  const reader = await page.context().newPage();
  try {
    return await reader.evaluate(async (data) => {
      const response = await fetch(`data:image/png;base64,${data}`);
      const bitmap = await createImageBitmap(await response.blob());
      const canvas = new OffscreenCanvas(bitmap.width, 1);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Kein Canvas");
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

/** Ein Finger: Weg von `from` nach `to` (Pixel der Seite). */
export type Finger = { from: { x: number; y: number }; to: { x: number; y: number } };

/**
 * Echte Berührungen über CDP, durch dieselbe Eingabeverarbeitung wie ein Finger auf dem Handy (so gilt auch
 * `touch-action`): Alle Finger setzen zugleich auf, bewegen sich in `steps` gleichen Schritten und heben ab.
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
 * Wie verschieden zwei Bildschirmfotos (PNG) eines orangen Modells aussehen: 0 bei gleicher Silhouette, 1 ohne Überlappung
 * (der Anteil der Pixel, die in genau einem der Bilder „Modell“ sind, an allen, die es in einem sind). Nur die Farbe des
 * Modells zählt; das feine Gitter des Bodens und die Kanten (Glättung, Bruchteile eines Pixels) ändern sich mit der Lage der
 * Bühne auf der Seite und bleiben außen vor. Bei verschiedener Größe zählt der gemeinsame Ausschnitt von links oben.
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
          if (!context) throw new Error("Kein Canvas");
          context.drawImage(bitmap, 0, 0);
          return context.getImageData(0, 0, width, height).data;
        };
        // Orange: deutlich mehr Rot als Grün und mehr Grün als Blau (grau, weiß und das Blau der Ränder zählen nicht).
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
 * Wo die Seite waagerecht über den Bildschirm hinausragt, als lesbare Liste (leer: nirgends). Das ist mehr als „scrollt die
 * Seite?“: Ein Element, das über den Rand reicht, fällt auch auf, wenn ein Vorfahre es abschneidet (`overflow: hidden`) und
 * die Seite deshalb nicht scrollt.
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
      // Die Texte für Screenreader (sr-only) sieht niemand.
      if (el.closest(".sr-only")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 2 && rect.height <= 2) continue;
      if (rect.left < -0.5 || rect.right > width + 0.5) outside.push(el);
    }
    // Ein Ausschnitt (ein Bild in einem kleinen Rahmen, der es beschneidet) ragt nicht heraus, solange der Rahmen im Bild
    // liegt. Anders ein Rahmen, der am Rand der Seite schneidet: Dort fehlt etwas.
    const cropped = (el: Element) => {
      for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
        if (getComputedStyle(box).overflowX === "visible") continue;
        const rect = box.getBoundingClientRect();
        return rect.left > 1 && rect.right < width - 1;
      }
      return false;
    };
    // Nur das äußerste Element jeder Kette: Es genügt, dass etwas übersteht.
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

/** Alles, was man antippt oder anklickt. Kästchen und Auswahlknöpfe zählen mit ihrer Beschriftung (dem Label, das trifft). */
const TARGETS =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"]';

/**
 * Die Bedienelemente der Seite, die in einer Richtung kleiner sind als `minimum` Pixel (Standard 44), als lesbare Liste mit
 * Rolle, Name und Maß. Es zählt die Bounding Box des Elements; bei Kästchen und Auswahlknöpfen die ihres Labels, und eine
 * Tippfläche, die ein absolut gesetztes `::before` oder `::after` über den Rand hinaus vergrößert (die Marker), zählt mit.
 * Links im Fließtext von gerendertem Markdown (`.markdown`) zählen nicht (WCAG 2.5.8, „inline“). `except` nimmt Elemente
 * aus, die eine Selektorliste trifft (nur mit Begründung am Aufruf).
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
      /** Die Fläche, die ein Finger trifft: das Element samt seinen absolut gesetzten Pseudo-Elementen. */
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
        // Unsichtbar (sr-only): Das ist kein Ziel für einen Finger.
        if (el.closest(".sr-only")) continue;
        // Ein Link im Fließtext von gerendertem Markdown ist so hoch wie die Zeile (Ausnahme „inline“ von WCAG 2.5.8);
        // eine 44 px hohe Fläche risse den Absatz auseinander.
        if (el.matches(".markdown :is(p, li, td, th, blockquote) a")) continue;
        let box = reach(el);
        // Ein Kästchen oder Auswahlknopf: Das Label ist die Tippfläche.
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
 * Die Felder zum Schreiben und Auswählen, deren Text kleiner ist als 16 px: iOS zoomt beim Antippen in sie hinein (und
 * lässt die Seite danach vergrößert stehen), das widerspricht „ohne Zoomen“.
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
 * Der Befund einer Seite am Handy: nichts ragt seitlich hinaus, jedes Bedienelement ist mindestens 44 px groß, und kein
 * Feld ist so klein geschrieben, dass iOS in es hineinzoomt. Mit
 * `expect.soft`, damit ein Lauf alle Seiten eines Ablaufs meldet statt nur der ersten, und mit dem Ort (`where`) in der
 * Meldung.
 */
/**
 * Öffnet das Menü „…“ einer Zeile der Besetzung und wählt darin einen Eintrag (ADR 0029: Kommentieren, Gebraucht für …,
 * Verlauf). `History` ist ein Schalter (`menuitemcheckbox`), die übrigen sind `menuitem`.
 */
export async function castRowMenu(page: Page, name: string, item: string) {
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  const menu = page.getByRole("menu");
  await menu
    .getByRole(item === "History" ? "menuitemcheckbox" : "menuitem", { name: item })
    .click();
  await expect(menu).toHaveCount(0);
}

export async function expectPhoneFit(page: Page, where: string, except = "") {
  // Ein Dialog, der noch einblendet (er wächst von 95 % auf 100 %), ist 5 % zu klein: Gemessen wird danach.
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
 * Stellt Ränder wie bei einer Kerbe und einem Home-Balken ein (`env(safe-area-inset-*)`, Chromium über CDP): Ohne sie
 * sind die Werte 0, und ein Test sähe nie, ob die Seite sie beachtet.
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
 * Öffnet die Filter der Bibliothek, wenn sie zu sind (ADR 0029: Popover am Rechner, Blatt auf dem Handy), und gibt sie
 * zurück.
 */
export async function libraryFilters(page: Page) {
  const filters = page.getByRole("dialog", { name: "Filters" });
  if (!(await filters.isVisible())) await page.getByRole("button", { name: /^Filters/ }).click();
  await expect(filters).toBeVisible();
  return filters;
}
