import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin, spriteColor } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Sprite-Sheets als Flipbook (#277): Die Kandidaten tragen `metadata.spritesheet` (4 × 4 Frames, 4 fps), jeder Frame des
// Fixtures hat eine eigene Farbe. Geprüft wird, was das Canvas wirklich zeigt: Frame-Nummer und die Farbe in seiner Mitte.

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

/** Die Mitte des Canvas hat die Farbe des Frames, den es nennt (bis auf Rundung beim Verkleinern). */
async function expectFrameColor(canvas: Locator) {
  const shown = await shownFrame(canvas);
  expect(shown).not.toBeNull();
  const expected = spriteColor(shown?.frame ?? -1);
  shown?.color.forEach((value, i) => {
    expect(Math.abs(value - (expected[i] ?? 0))).toBeLessThanOrEqual(3);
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
  const first = await expectFrameColor(canvas1);
  await expect.poll(async () => (await shownFrame(canvas1))?.frame).not.toBe(first);
  await expectFrameColor(canvas1);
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
});
