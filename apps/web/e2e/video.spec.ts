import type { Page } from "@playwright/test";
import { CLIP_WEBM, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Video abspielen (F-34): der Player des Browsers auf der Detailseite, Einzelbild-Schritte. Die Fixture ist eine Sekunde
// WebM mit 30 Bildern.

async function openClip(page: Page, baseURL: string | undefined) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const asset = await data.createFile("space-boys", "Intro", {
    path: "intro cut.webm",
    data: new Blob([CLIP_WEBM], { type: "video/webm" }),
  });
  await page.goto(`/p/space-boys/a/${asset.slug}`);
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

  // Abspielen: Die Zeit steigt, ohne Fehler.
  await video.evaluate((element: HTMLVideoElement) => element.play());
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime > 0))
    .toBe(true);
  expect(await video.evaluate((element: HTMLVideoElement) => element.error)).toBeNull();

  // Ein Bild vor hält an und springt 1/30 s weiter.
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

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the video player fits the phone; every target is 44 px", async ({ page, baseURL }) => {
    const viewer = await openClip(page, baseURL);
    await expect(viewer.locator("video")).toBeVisible();
    await expectPhoneFit(page, "video viewer");
  });
});
