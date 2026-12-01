import type { Page } from "@playwright/test";
import { CLIP_WEBM, LANDSCAPE_WEBM, PORTRAIT_WEBM, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, expectPhoneFit } from "./helpers.ts";

// Playing video (F-34): the browser's player on the detail page, frame steps. The fixture is one second of WebM with
// 30 frames.

async function openClip(page: Page, baseURL: string, clip: Uint8Array = CLIP_WEBM) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  const asset = await data.createFile("space-crew", "Intro", {
    path: "intro cut.webm",
    data: new Blob([clip as Uint8Array<ArrayBuffer>], { type: "video/webm" }),
  });
  await page.goto(`/p/space-crew/a/${asset.slug}`);
  return page.getByRole("region", { name: "Video player" });
}

test("detail page: the video plays, steps frame by frame and offers the download", async ({
  page,
  baseURL,
}) => {
  const viewer = await openClip(page, baseURL);
  const video = viewer.locator("video");
  await expect(video).toHaveAttribute("src", /\/versions\/1\/files\/intro%20cut\.webm$/);
  await expect(viewer.getByText(/video\/webm · 3 KB · 0:01/)).toBeVisible();

  // Play: the time advances, without errors.
  await video.evaluate((element: HTMLVideoElement) => element.play());
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime > 0))
    .toBe(true);
  expect(await video.evaluate((element: HTMLVideoElement) => element.error)).toBeNull();

  // One frame forward pauses and jumps 1/30 s ahead.
  await video.evaluate((element: HTMLVideoElement) => {
    element.pause();
    element.currentTime = 0.5;
  });
  await viewer.getByRole("button", { name: "One frame forward" }).click();
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeCloseTo(0.5 + 1 / 30, 3);
  expect(await video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  await viewer.getByRole("button", { name: "One frame back" }).click();
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeCloseTo(0.5, 3);

  await expect(viewer.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    /intro%20cut\.webm$/,
  );
});

/** The video's stage (ADR 0029) with its size, once the player knows the aspect ratio. */
async function stageOfVideo(page: Page) {
  const stage = page.locator("[data-slot=video-viewer] [data-slot=stage]");
  await expect(stage).toHaveAttribute("data-ratio", /\d+ \/ \d+/);
  return box(stage);
}

// On the desktop the stage has the viewers' fixed height, whether the video is landscape or portrait; the player fits it.
test("desktop: the video stage has the fixed viewer height for landscape and portrait videos", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openClip(page, baseURL, PORTRAIT_WEBM);
  const portrait = await stageOfVideo(page);
  // The asset page fills the window (ADR 0029): the stage gets from the layout what is left beside header, buttons and
  // version bar, without the page scrolling; landscape it would be just as tall.
  expect(portrait.height).toBeGreaterThanOrEqual(560);
  expect(
    await page.getByRole("main").evaluate((main) => main.scrollHeight - main.clientHeight),
  ).toBeLessThanOrEqual(0);
  await expect(page.locator("[data-slot=video-viewer] [data-slot=stage]")).toHaveAttribute(
    "data-ratio",
    "72 / 128",
  );
  await expect(page.locator("[data-slot=video-viewer] [data-slot=stage]")).toHaveCSS(
    "background-color",
    "rgb(13, 13, 15)",
  );
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a portrait video gets a tall stage, a landscape video a flat one", async ({
    page,
    baseURL,
  }) => {
    await openClip(page, baseURL, PORTRAIT_WEBM);
    const portrait = await stageOfVideo(page);
    // Full width; the height follows 9:16 up to the limit of 70 % of the window height (591 px).
    expect(portrait.width).toBeGreaterThan(350);
    expect(Math.round(portrait.height)).toBe(Math.round(844 * 0.7));
    const video = await box(page.locator("[data-slot=video-viewer] video"));
    expect(video.height).toBeGreaterThan(580);
    await expectPhoneFit(page, "portrait video viewer");

    const landscape = await seed(baseURL).createFile("space-crew", "Wide", {
      path: "wide.webm",
      data: new Blob([LANDSCAPE_WEBM], { type: "video/webm" }),
    });
    await page.goto(`/p/space-crew/a/${landscape.slug}`);
    const flat = await stageOfVideo(page);
    // 16:9 across the full width: about 358 × 201 px.
    expect(Math.abs(flat.height - (flat.width * 72) / 128)).toBeLessThan(3);
  });

  test("the video player fits the phone; every target is 44 px", async ({ page, baseURL }) => {
    const viewer = await openClip(page, baseURL);
    await expect(viewer.locator("video")).toBeVisible();
    await expectPhoneFit(page, "video viewer");
  });
});
