// Gemeinsame Helfer der E2E-Tests: die Seitenleiste sowie bei Bildern Maße, Pixelfarben aus Screenshots und echte
// Berührungen.
import type { Locator, Page } from "@playwright/test";

/** Die Seitenleiste: Hauptnavigation, Projekte und Agenten sind darin je eine eigene Navigation. */
export const sidebar = (page: Page) => page.locator("#sidebar");
/** Hauptnavigation der Seitenleiste: die Gruppen Werkstatt und Bibliothek. */
export const mainNav = (page: Page) => page.getByRole("navigation", { name: "Main" });
/** Die Projekte der Seitenleiste mit „Manage“. */
export const projectNav = (page: Page) => page.getByRole("navigation", { name: "Projects" });
/** Die Agenten der Seitenleiste. */
export const agentNav = (page: Page) => page.getByRole("navigation", { name: "Agents" });

/**
 * Zeile (Tabelle) oder Karte (Raster) eines Treffers der Bibliothek und der Projektansicht, nach dem vollen Namen. Die
 * Kandidaten-Sets der Projektansicht (Reiter „Candidate sets“) sind Karten anderer Art und haben diese Merkmale nicht.
 */
export const hitRow = (page: Page, name: string) =>
  page
    .locator("main [data-hit-id]")
    .filter({ has: page.locator(`[data-hit-name=${JSON.stringify(name)}]`) });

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
