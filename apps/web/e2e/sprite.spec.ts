import type { Locator, Page } from "@playwright/test";
import { SPRITE_WIDE_COLORS, seed, setupAdmin, spriteColor } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Sprite sheets as a flipbook: the candidates carry `metadata.spritesheet` (4 × 4 frames, 4 fps), every frame of the
// fixture has a color of its own. The test checks what the canvas really shows: frame number and the color in its middle.

/** Tiles play from `thumb-1024`, a lossy WebP (quality 80): the colors deviate by a little over 10. */
const TILE_TOLERANCE = 24;
const tile = (page: Page, n: number) => page.locator(`li[data-number="${n}"]`);
const thumb = (page: Page, n: number) => tile(page, n).locator("[data-slot=sprite-thumb]");

/** Frame (from `data-frame`) and color of the canvas's middle; `null` as long as it has drawn nothing. */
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
 * The middle of the canvas has the color of the frame it names, within `tolerance` per channel: in the viewer
 * (original) only rounding, in tiles more (`TILE_TOLERANCE`).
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

  // Hover: the tile plays, the frame changes, and every frame shown has its color.
  await tile(page, 1).hover();
  await expect(thumb(page, 1)).toHaveAttribute("data-playing", "true");
  const canvas1 = thumb(page, 1).locator("canvas");
  await expect.poll(() => shownFrame(canvas1)).not.toBeNull();
  const first = await expectFrameColor(canvas1, TILE_TOLERANCE);
  await expect.poll(async () => (await shownFrame(canvas1))?.frame).not.toBe(first);
  await expectFrameColor(canvas1, TILE_TOLERANCE);
  await page.mouse.move(0, 0);
  await expect(thumb(page, 1)).not.toHaveAttribute("data-playing");

  // "Play all": both sprite tiles play in step.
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

  // Viewer: pause, go to the start, frames forward and back; the canvas shows the named frame.
  await tile(page, 1).getByRole("link").click();
  const stage = page.getByRole("application", { name: "Flipbook: Candidate 1 of Boom Run" });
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
  // The arrows belong to the stage: it stays on candidate 1.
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
  await expect(
    page.getByRole("application", { name: "Flipbook: Candidate 3 of Boom Run" }),
  ).toBeVisible();
  const detail = await data.candidateSet(set.id);
  expect(detail.candidates.map((c) => c.metadata.spritesheet)).toEqual([
    { columns: 2, rows: 2, fps: 24 },
    { columns: 2, rows: 2, fps: 24 },
    { columns: 2, rows: 2, fps: 24 },
  ]);
});

// Non-square cells: the canvas keeps the cell's aspect ratio (32 × 16) and fits its frame, in a wide as well as a tall
// stage and in the tile. Checked on the real pixels of a screenshot.

const CELL = { width: 32, height: 16 };

/** The colors (`[r, g, b]`) at points of the window (CSS pixels), all from a single screenshot. */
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
        if (!context) throw new Error("No canvas");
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

/** Index of the frame color that matches `color`, otherwise -1. */
const frameColorOf = (color: number[]) =>
  SPRITE_WIDE_COLORS.findIndex((expected) =>
    expected.every((value, i) => Math.abs(value - (color[i] ?? 0)) <= TILE_TOLERANCE),
  );

/**
 * The canvas shows the whole frame undistorted in `frame` (stage or tile): its rectangle has the cell's aspect ratio
 * (±1 px) and lies fully inside the frame; 2 px inside every edge there is frame content (the same frame everywhere),
 * 3 px outside – where the frame still extends – no frame color. With `lossy` (tiles from `thumb-1024`, WebP) the inner
 * points lie 2.5 image pixels from the edge: compression mixes a frame's outermost pixels with the neighboring frame.
 * Returns the size of the frame.
 */
async function expectFrameFits(page: Page, canvas: Locator, frame: Locator, lossy = false) {
  await expect(canvas).toHaveAttribute("data-loaded", "true");
  await canvas.scrollIntoViewIfNeeded();
  const [rect, outer] = await Promise.all(
    [canvas, frame].map((locator) =>
      locator.evaluate((element) => element.getBoundingClientRect().toJSON() as DOMRect),
    ),
  );
  if (!rect || !outer) throw new Error("No rectangle");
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
    // The tile (4 : 3) is taller than the cell: the frame fills the width.
    expect(thumbBox.width / thumbBox.height).toBeLessThan(CELL.width / CELL.height);

    await page.goto("/p/moon-base/sets/wide-run?c=1");
    const stage = page.getByRole("application", { name: "Flipbook: Candidate 1 of Wide Run" });
    await expect(stage).toBeVisible();
    await page.getByRole("button", { name: "Pause" }).click();
    const outer = await expectFrameFits(page, stage.locator("canvas"), stage);
    // The stage is wider than the cell: the frame fills the height, background remains left and right.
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
    await expect(
      page.getByRole("application", { name: "Flipbook: Candidate 1 of Boom Run" }),
    ).toBeVisible();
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
    const stage = page.getByRole("application", { name: "Flipbook: Candidate 1 of Wide Run" });
    await expect(stage).toBeVisible();
    await page.getByRole("button", { name: "Pause" }).tap();
    const outer = await expectFrameFits(page, stage.locator("canvas"), stage);
    // The stage is taller than the cell: the frame fills the width, background remains above and below.
    expect(outer.width / outer.height).toBeLessThan(CELL.width / CELL.height);
    await expectPhoneFit(page, "wide sprite single view");
  });
});
