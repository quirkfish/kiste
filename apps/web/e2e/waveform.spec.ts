import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin, TONE_WAV } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit, hitRow } from "./helpers.ts";

// Wellenform von Audio (F-35, #276): im Browser aus der Datei berechnet, in den Kacheln des Kontaktabzugs (WAV und FLAC
// aus #274), auf der Karte der Bibliothek und im Player der Einzelansicht, wo ein Klick an die Stelle springt.

const tile = (page: Page, n: number) => page.locator(`li[data-number="${n}"]`);

/** Wie viele Pixel des Canvas gezeichnet sind (Alpha > 0). */
const paintedPixels = (canvas: Locator) =>
  canvas.evaluate((element: HTMLCanvasElement) => {
    const context = element.getContext("2d");
    if (!context || element.width === 0 || element.height === 0) return 0;
    const { data } = context.getImageData(0, 0, element.width, element.height);
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 0) > 0) painted++;
    return painted;
  });

async function expectWaveform(canvas: Locator) {
  await expect(canvas).toHaveAttribute("data-waveform", "drawn", { timeout: 10_000 });
  await expect(canvas).toHaveAttribute("aria-hidden", "true");
  await expect.poll(() => paintedPixels(canvas)).toBeGreaterThan(50);
}

test("contact sheet: WAV and FLAC tiles show a drawn waveform; the player seeks on click", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createAudioCandidateSet("moon-base", "Engine Run");

  await page.goto("/p/moon-base/sets/engine-run");
  await expect(page.getByRole("heading", { name: "Engine Run", level: 1 })).toBeVisible();
  for (const n of [1, 2]) {
    await expectWaveform(tile(page, n).locator("canvas"));
    // Der Abspielknopf liegt über der Wellenform und bleibt bedienbar.
    await expect(tile(page, n).getByRole("button", { name: `Play candidate ${n}` })).toBeVisible();
  }

  // Einzelansicht: Wellenform über die volle Breite; ein Klick in die Mitte springt etwa zur Hälfte.
  await tile(page, 1).getByRole("link").focus();
  await page.keyboard.press("Enter");
  const viewer = page.getByRole("region", { name: "Audio player" });
  await expect(viewer).toBeVisible();
  const strip = viewer.locator('[data-slot="audio-waveform-player"]');
  await expectWaveform(strip.locator("canvas"));
  const player = viewer.locator("audio");
  await expect
    .poll(() => player.evaluate((audio: HTMLAudioElement) => Number.isFinite(audio.duration)))
    .toBe(true);
  await strip.click();
  await expect
    .poll(() =>
      player.evaluate((audio: HTMLAudioElement) =>
        Math.round((audio.currentTime / audio.duration) * 10),
      ),
    )
    .toBe(5);
});

test("library: the card of an audio asset shows its waveform", async ({ page, baseURL }) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  await data.createFile("space-boys", "Hangar Hum", {
    path: "hangar hum.wav",
    data: new Blob([TONE_WAV], { type: "audio/wav" }),
  });

  await page.goto("/bibliothek?view=grid");
  const card = hitRow(page, "Hangar Hum");
  await expectWaveform(card.locator("canvas"));
  await expect(card.getByRole("button", { name: "Play Hangar Hum" })).toBeVisible();
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("waveform tiles and the player fit the phone", async ({ page, baseURL }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Moon Base");
    await data.createAudioCandidateSet("moon-base", "Engine Run");

    await page.goto("/p/moon-base/sets/engine-run");
    await expectWaveform(tile(page, 2).locator("canvas"));
    await expectPhoneFit(page, "audio waveform contact sheet");

    await page.goto("/p/moon-base/sets/engine-run?c=2");
    const viewer = page.getByRole("region", { name: "Audio player" });
    await expectWaveform(viewer.locator("canvas"));
    await expectPhoneFit(page, "audio waveform single view");
  });
});
