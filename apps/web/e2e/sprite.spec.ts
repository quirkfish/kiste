import type { Locator, Page } from "@playwright/test";
import { SPRITE_WIDE_COLORS, seed, setupAdmin, spriteColor } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Sprite-Sheets als Flipbook (#277): Die Kandidaten tragen `metadata.spritesheet` (4 × 4 Frames, 4 fps), jeder Frame des
// Fixtures hat eine eigene Farbe. Geprüft wird, was das Canvas wirklich zeigt: Frame-Nummer und die Farbe in seiner Mitte.

/** Kacheln spielen aus `thumb-1024`, einem verlustbehafteten WebP (Qualität 80): Die Farben weichen um gut 10 ab. */
const TILE_TOLERANCE = 24;
const tile = (page: Page, n: number) => page.locator(`li[data-number="${n}"]`);
const thumb = (page: Page, n: number) => tile(page, n).locator("[data-slot=sprite-thumb]");

/** Frame (aus `data-frame`) und Farbe der Mitte des Canvas; `null`, solange es nichts gezeichnet hat. */
function shownFrame(canvas: Locator) {
  return canvas.evaluate((element: HTMLCanvasElement) => {
    if (!element.dataset.loaded) return null;
    const context = element.getContext("2d");
    const [r = 0, g = 0, b = 0] = context
      ? context.getImageData(element.width / 2, element.height / 2, 1, 1).data
      : [];
    return { frame: Number(element.dataset.frame), color: [r, g, b] };
  });
}

/**
 * Die Mitte des Canvas hat die Farbe des Frames, den es nennt, bis auf `tolerance` je Kanal: im Viewer (Original) nur
 * Rundung, in Kacheln mehr (`TILE_TOLERANCE`).
 */
async function expectFrameColor(canvas: Locator, tolerance = 3) {
  const shown = await shownFrame(canvas);
  expect(shown).not.toBeNull();
  const expected = spriteColor(shown?.frame ?? -1);
  shown?.color.forEach((value, i) => {
    expect(Math.abs(value - (expected[i] ?? 0))).toBeLessThanOrEqual(tolerance);
  });
  return shown?.frame ?? -1;
}

test("contact sheet: a tile plays on hover, “Play all” plays all sprite tiles in step, the viewer steps frames", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createSpriteCandidateSet("moon-base", "Boom Run");

  await page.goto("/p/moon-base/sets/boom-run");
  await expect(page.getByRole("heading", { name: "Boom Run", level: 1 })).toBeVisible();
  await expect(thumb(page, 1)).toHaveCount(1);
  await expect(thumb(page, 3)).toHaveCount(0);
  await expect(thumb(page, 1)).not.toHaveAttribute("data-playing");

  // Hover: Die Kachel spielt, der Frame wechselt, und jeder gezeigte Frame hat seine Farbe.
  await tile(page, 1).hover();
  await expect(thumb(page, 1)).toHaveAttribute("data-playing", "true");
  const canvas1 = thumb(page, 1).locator("canvas");
  await expect.poll(() => shownFrame(canvas1)).not.toBeNull();
  const first = await expectFrameColor(canvas1, TILE_TOLERANCE);
  await expect.poll(async () => (await shownFrame(canvas1))?.frame).not.toBe(first);
  await expectFrameColor(canvas1, TILE_TOLERANCE);
  await page.mouse.move(0, 0);
  await expect(thumb(page, 1)).not.toHaveAttribute("data-playing");

  // „Alle abspielen“: Beide Sprite-Kacheln spielen im selben Takt.
  const playAll = page.getByRole("button", { name: "Play all" });
  await playAll.click();
  await expect(playAll).toHaveAttribute("aria-pressed", "true");
  await expect(thumb(page, 1)).toHaveAttribute("data-playing", "true");
  await expect(thumb(page, 2)).toHaveAttribute("data-playing", "true");
  const canvas2 = thumb(page, 2).locator("canvas");
  await expect
    .poll(async () => {
      const [a, b] = [await shownFrame(canvas1), await shownFrame(canvas2)];
      return a !== null && b !== null && a.frame > 0 && a.frame === b.frame;
    })
    .toBe(true);
  await playAll.click();
  await expect(thumb(page, 2)).not.toHaveAttribute("data-playing");

  // Viewer: anhalten, an den Anfang, Frames vor und zurück; das Canvas zeigt den genannten Frame.
  await tile(page, 1).getByRole("link").click();
  const stage = page.getByRole("application", { name: "Flipbook: Boom Run" });
  await expect(stage).toBeVisible();
  const viewerCanvas = stage.locator("canvas");
  await expect.poll(() => shownFrame(viewerCanvas)).not.toBeNull();
  await page.getByRole("button", { name: "Pause" }).click();
  await stage.focus();
  await page.keyboard.press("Home");
  await expect(page.locator("[data-slot=sprite-counter]")).toHaveText("1 / 16");
  expect(await expectFrameColor(viewerCanvas)).toBe(0);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("[data-slot=sprite-counter]")).toHaveText("3 / 16");
  expect(await expectFrameColor(viewerCanvas)).toBe(2);
  await page.getByRole("button", { name: "Previous frame" }).click();
  await expect(page.locator("[data-slot=sprite-counter]")).toHaveText("2 / 16");
  expect(await expectFrameColor(viewerCanvas)).toBe(1);
  // Die Pfeile gehören der Bühne: Es bleibt Kandidat 1.
  await expect(page.getByRole("heading", { name: "Candidate 1 of 3", level: 2 })).toBeVisible();
});

test("a candidate without a grid gets one in the viewer, saved for all candidates", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const { set } = await data.createSpriteCandidateSet("moon-base", "Boom Run");

  await page.goto("/p/moon-base/sets/boom-run?c=3");
  await page.getByRole("button", { name: "Play as sprite sheet" }).click();
  const form = page.getByRole("form", { name: "Sprite sheet grid" });
  await form.getByLabel("Columns").fill("2");
  await form.getByLabel("Rows").fill("2");
  await expect(page.locator("[data-slot=sprite-counter]")).toHaveText(/ \/ 4$/);
  await form.getByRole("button", { name: "Apply to all 3 candidates" }).click();
  await expect(page.getByText("Grid saved for 3 candidates.")).toBeVisible();
  await expect(page.getByRole("application", { name: "Flipbook: Boom Run" })).toBeVisible();
  const detail = await data.candidateSet(set.id);
  expect(detail.candidates.map((c) => c.metadata.spritesheet)).toEqual([
    { columns: 2, rows: 2, fps: 24 },
    { columns: 2, rows: 2, fps: 24 },
    { columns: 2, rows: 2, fps: 24 },
  ]);
});

// Nicht-quadratische Zellen (#280): Das Canvas behält das Seitenverhältnis der Zelle (32 × 16) und passt in seinen
// Rahmen, in einer breiten wie in einer hohen Bühne und in der Kachel. Geprüft an den echten Pixeln eines Screenshots.

const CELL = { width: 32, height: 16 };

/** Die Farben (`[r, g, b]`) an Punkten des Fensters (CSS-Pixel), alle aus einem einzigen Screenshot. */
async function pixelsAt(page: Page, points: { x: number; y: number }[]) {
  const shot = (await page.screenshot({ scale: "css" })).toString("base64");
  const reader = await page.context().newPage();
  try {
    return await reader.evaluate(
      async ({ data, points }) => {
        const bitmap = await createImageBitmap(
          await (await fetch(`data:image/png;base64,${data}`)).blob(),
        );
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Kein Canvas");
        context.drawImage(bitmap, 0, 0);
        return points.map(({ x, y }) => [
          ...context.getImageData(Math.round(x), Math.round(y), 1, 1).data.slice(0, 3),
        ]);
      },
      { data: shot, points },
    );
  } finally {
    await reader.close();
  }
}

/** Index der Frame-Farbe, der `color` entspricht, sonst -1. */
const frameColorOf = (color: number[]) =>
  SPRITE_WIDE_COLORS.findIndex((expected) =>
    expected.every((value, i) => Math.abs(value - (color[i] ?? 0)) <= TILE_TOLERANCE),
  );

/**
 * Das Canvas zeigt den ganzen Frame unverzerrt in `frame` (Bühne oder Kachel): Sein Rechteck hat das Seitenverhältnis der
 * Zelle (±1 px) und liegt ganz im Rahmen; 2 px innerhalb jeder Kante liegt Frame-Inhalt (überall derselbe Frame), 3 px
 * außerhalb – sofern dort noch Rahmen ist – keine Frame-Farbe. Mit `lossy` (Kacheln aus `thumb-1024`, WebP) liegen die
 * Punkte innen 2,5 Bildpixel vom Rand: Die Kompression mischt die äußersten Pixel eines Frames mit dem Nachbarframe.
 * Liefert die Maße des Rahmens.
 */
async function expectFrameFits(page: Page, canvas: Locator, frame: Locator, lossy = false) {
  await expect(canvas).toHaveAttribute("data-loaded", "true");
  await canvas.scrollIntoViewIfNeeded();
  const [rect, outer] = await Promise.all(
    [canvas, frame].map((locator) =>
      locator.evaluate((element) => element.getBoundingClientRect().toJSON() as DOMRect),
    ),
  );
  if (!rect || !outer) throw new Error("Kein Rechteck");
  expect(
    Math.abs(rect.width - (rect.height * CELL.width) / CELL.height),
    `canvas ${rect.width} × ${rect.height}`,
  ).toBeLessThanOrEqual(1);
  expect(rect.left).toBeGreaterThanOrEqual(outer.left - 0.5);
  expect(rect.top).toBeGreaterThanOrEqual(outer.top - 0.5);
  expect(rect.right).toBeLessThanOrEqual(outer.right + 0.5);
  expect(rect.bottom).toBeLessThanOrEqual(outer.bottom + 0.5);

  const inset = lossy ? (2.5 * rect.width) / CELL.width : 2;
  const midX = rect.left + rect.width / 2;
  const midY = rect.top + rect.height / 2;
  const inside = [
    { x: rect.left + inset, y: midY },
    { x: rect.right - inset - 1, y: midY },
    { x: midX, y: rect.top + inset },
    { x: midX, y: rect.bottom - inset - 1 },
  ];
  const outside = [
    { x: rect.left - 3, y: midY },
    { x: rect.right + 2, y: midY },
    { x: midX, y: rect.top - 3 },
    { x: midX, y: rect.bottom + 2 },
  ].filter(
    ({ x, y }) =>
      x > outer.left + 1 && x < outer.right - 1 && y > outer.top + 1 && y < outer.bottom - 1,
  );
  const colors = await pixelsAt(page, [...inside, ...outside]);
  const frames = colors.map(frameColorOf);
  const shown = frames.slice(0, inside.length);
  expect(shown[0], `frame edges ${JSON.stringify(colors)}`).toBeGreaterThanOrEqual(0);
  expect(shown, `frame edges ${JSON.stringify(colors)}`).toEqual(shown.map(() => shown[0]));
  expect(frames.slice(inside.length), `around the frame ${JSON.stringify(colors)}`).toEqual(
    outside.map(() => -1),
  );
  return outer;
}

test.describe("non-square cells, wide stage", () => {
  test.use({ viewport: { width: 1920, height: 800 } });

  test("the flipbook and a contact sheet tile keep the cell’s aspect ratio and fit", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Moon Base");
    await data.createWideSpriteCandidateSet("moon-base", "Wide Run");

    await page.goto("/p/moon-base/sets/wide-run");
    await tile(page, 1).hover();
    await expect(thumb(page, 1)).toHaveAttribute("data-playing", "true");
    const thumbBox = await expectFrameFits(
      page,
      thumb(page, 1).locator("canvas"),
      thumb(page, 1),
      true,
    );
    // Die Kachel (4 : 3) ist höher als die Zelle: Der Frame füllt die Breite.
    expect(thumbBox.width / thumbBox.height).toBeLessThan(CELL.width / CELL.height);

    await page.goto("/p/moon-base/sets/wide-run?c=1");
    const stage = page.getByRole("application", { name: "Flipbook: Wide Run" });
    await expect(stage).toBeVisible();
    await page.getByRole("button", { name: "Pause" }).click();
    const outer = await expectFrameFits(page, stage.locator("canvas"), stage);
    // Die Bühne ist breiter als die Zelle: Der Frame füllt die Höhe, links und rechts bleibt Hintergrund.
    expect(outer.width / outer.height).toBeGreaterThan(CELL.width / CELL.height);
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("sprite tiles and the flipbook fit the phone; every target is 44 px", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Moon Base");
    await data.createSpriteCandidateSet("moon-base", "Boom Run");

    await page.goto("/p/moon-base/sets/boom-run");
    await expect(page.getByRole("button", { name: "Play all" })).toBeVisible();
    await expectPhoneFit(page, "sprite contact sheet");
    await page.getByRole("button", { name: "Play all" }).tap();
    await expect(thumb(page, 1)).toHaveAttribute("data-playing", "true");

    await page.goto("/p/moon-base/sets/boom-run?c=1");
    await expect(page.getByRole("application", { name: "Flipbook: Boom Run" })).toBeVisible();
    await expectPhoneFit(page, "sprite single view");
  });

  test("non-square cells: the flipbook in a tall stage keeps the cell’s aspect ratio and fits", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Moon Base");
    await data.createWideSpriteCandidateSet("moon-base", "Wide Run");

    await page.goto("/p/moon-base/sets/wide-run");
    await page.getByRole("button", { name: "Play all" }).tap();
    await expect(thumb(page, 1)).toHaveAttribute("data-playing", "true");
    await expectFrameFits(page, thumb(page, 1).locator("canvas"), thumb(page, 1), true);
    await expectPhoneFit(page, "wide sprite contact sheet");

    await page.goto("/p/moon-base/sets/wide-run?c=1");
    const stage = page.getByRole("application", { name: "Flipbook: Wide Run" });
    await expect(stage).toBeVisible();
    await page.getByRole("button", { name: "Pause" }).tap();
    const outer = await expectFrameFits(page, stage.locator("canvas"), stage);
    // Die Bühne ist höher als die Zelle: Der Frame füllt die Breite, oben und unten bleibt Hintergrund.
    expect(outer.width / outer.height).toBeLessThan(CELL.width / CELL.height);
    await expectPhoneFit(page, "wide sprite single view");
  });
});
