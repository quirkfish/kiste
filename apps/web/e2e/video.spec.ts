import type { Page } from "@playwright/test";
import { CLIP_WEBM, LANDSCAPE_WEBM, PORTRAIT_WEBM, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, expectPhoneFit } from "./helpers.ts";

// Video abspielen (F-34): der Player des Browsers auf der Detailseite, Einzelbild-Schritte. Die Fixture ist eine Sekunde
// WebM mit 30 Bildern.

async function openClip(page: Page, baseURL: string, clip: Uint8Array = CLIP_WEBM) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const asset = await data.createFile("space-boys", "Intro", {
    path: "intro cut.webm",
    data: new Blob([clip as Uint8Array<ArrayBuffer>], { type: "video/webm" }),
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

/** Die Bühne des Videos (ADR 0029) mit ihren Maßen, sobald der Player das Seitenverhältnis kennt. */
async function stageOfVideo(page: Page) {
  const stage = page.locator("[data-slot=video-viewer] [data-slot=stage]");
  await expect(stage).toHaveAttribute("data-ratio", /\d+ \/ \d+/);
  return box(stage);
}

// Am Rechner hat die Bühne die feste Höhe der Viewer, gleich ob das Video quer oder hochkant ist; der Player passt es ein.
test("desktop: the video stage has the fixed viewer height for landscape and portrait videos", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openClip(page, baseURL, PORTRAIT_WEBM);
  const portrait = await stageOfVideo(page);
  // Die Asset-Seite füllt das Fenster (ADR 0029, #419): Die Bühne bekommt aus dem Layout, was neben Kopf, Knöpfen und
  // Versionsleiste bleibt, ohne dass die Seite scrollt; quer wäre sie gleich hoch.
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
    // Volle Breite; die Höhe folgt 9:16 bis zur Grenze von 70 % der Fensterhöhe (591 px).
    expect(portrait.width).toBeGreaterThan(350);
    expect(Math.round(portrait.height)).toBe(Math.round(844 * 0.7));
    const video = await box(page.locator("[data-slot=video-viewer] video"));
    expect(video.height).toBeGreaterThan(580);
    await expectPhoneFit(page, "portrait video viewer");

    const landscape = await seed(baseURL).createFile("space-boys", "Wide", {
      path: "wide.webm",
      data: new Blob([LANDSCAPE_WEBM], { type: "video/webm" }),
    });
    await page.goto(`/p/space-boys/a/${landscape.slug}`);
    const flat = await stageOfVideo(page);
    // 16:9 über die volle Breite: rund 358 × 201 px.
    expect(Math.abs(flat.height - (flat.width * 72) / 128)).toBeLessThan(3);
  });

  test("the video player fits the phone; every target is 44 px", async ({ page, baseURL }) => {
    const viewer = await openClip(page, baseURL);
    await expect(viewer.locator("video")).toBeVisible();
    await expectPhoneFit(page, "video viewer");
  });
});
