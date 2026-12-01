import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin, TONE_FLAC } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit, hitRow } from "./helpers.ts";

// Playing audio (F-35): from the contact sheet tile, in the single view (the browser's player) and from the library
// card. The fixtures are half a second of tone each as WAV and as FLAC; the FLAC was uploaded without a type
// (`application/octet-stream`) and is audio only by its extension.

const tile = (page: Page, n: number) => page.locator(`li[data-number="${n}"]`);
const tileAudio = (page: Page, n: number) => tile(page, n).locator("audio");

/**
 * Listens to the playback of `audio`: whether it ran (`playing`) and how far `currentTime` got. Half a second of tone
 * ends faster than a test can ask; the log records that it played.
 */
async function listen(audio: Locator) {
  await audio.evaluate(
    (element: HTMLAudioElement & { heard?: { playing: boolean; time: number } }) => {
      const heard = { playing: false, time: 0 };
      element.heard = heard;
      element.addEventListener("playing", () => {
        heard.playing = true;
      });
      element.addEventListener("timeupdate", () => {
        heard.time = Math.max(heard.time, element.currentTime);
      });
    },
  );
  return () =>
    audio.evaluate(
      (element: HTMLAudioElement & { heard?: { playing: boolean; time: number } }) => ({
        playing: element.heard?.playing ?? false,
        timeRose: (element.heard?.time ?? 0) > 0,
        error: element.error?.code ?? null,
      }),
    );
}

/** Playback started, the time advanced, and there was no error. */
async function expectPlayed(heard: () => Promise<unknown>) {
  await expect
    .poll(heard, { timeout: 10_000 })
    .toEqual({ playing: true, timeRose: true, error: null });
}

test("contact sheet: WAV and FLAC play from the tile, one at a time, without opening it; the single view plays FLAC", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createAudioCandidateSet("moon-base", "Engine Run");

  await page.goto("/p/moon-base/sets/engine-run");
  await expect(page.getByRole("heading", { name: "Engine Run", level: 1 })).toBeVisible();
  const play1 = tile(page, 1).getByRole("button", { name: "Play candidate 1" });
  const play2 = tile(page, 2).getByRole("button", { name: "Play candidate 2" });
  await expect(play1).toBeVisible();
  await expect(play2).toBeVisible();

  // Candidate 1 (WAV) starts from the tile. Looped, so that it is still playing when candidate 2 starts.
  const heard1 = await listen(tileAudio(page, 1));
  await tileAudio(page, 1).evaluate((audio: HTMLAudioElement) => {
    audio.loop = true;
  });
  await play1.click();
  await expectPlayed(heard1);
  await expect(tile(page, 1).getByRole("button", { name: "Pause candidate 1" })).toBeVisible();
  expect(await tileAudio(page, 1).evaluate((audio: HTMLAudioElement) => audio.paused)).toBe(false);

  // Candidate 2 (FLAC) starts; candidate 1 pauses.
  const heard2 = await listen(tileAudio(page, 2));
  await play2.click();
  await expectPlayed(heard2);
  await expect
    .poll(() => tileAudio(page, 1).evaluate((audio: HTMLAudioElement) => audio.paused))
    .toBe(true);
  await expect(play1).toBeVisible();

  // The click opened nothing.
  await expect(page).toHaveURL(/\/sets\/engine-run$/);

  // The single view of candidate 2 plays the FLAC in the browser's player; `k` starts it.
  // The middle of the tile is the play button; Enter on the link opens the tile.
  await tile(page, 2).getByRole("link").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Candidate 2 of 2" })).toBeVisible();
  const viewer = page.getByRole("region", { name: "Audio player" });
  await expect(viewer).toBeVisible();
  const player = viewer.locator("audio");
  await expect(player).toHaveAttribute("src", /\/versions\/2\/files\/engine-run_2\.flac$/);
  // The duration from the file's metadata (half a second, rounded).
  await expect(viewer.getByText("0:01")).toBeVisible();
  const heard = await listen(player);
  await page.keyboard.press("k");
  await expectPlayed(heard);
});

test("library: the card of an audio asset plays its file", async ({ page, baseURL }) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  await data.createFile("space-crew", "Hangar Hum", {
    path: "hangar hum.flac",
    data: new Blob([TONE_FLAC], { type: "audio/flac" }),
  });

  await page.goto("/bibliothek");
  const card = hitRow(page, "Hangar Hum");
  const audio = card.locator("audio");
  const heard = await listen(audio);
  await card.getByRole("button", { name: "Play Hangar Hum" }).click();
  await expectPlayed(heard);
  await expect(audio).toHaveAttribute("src", /\/versions\/1\/files\/hangar%20hum\.flac$/);
  await expect(page).toHaveURL(/\/bibliothek$/);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("audio tiles and the player fit the phone; every target is 44 px", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Moon Base");
    await data.createAudioCandidateSet("moon-base", "Engine Run");

    await page.goto("/p/moon-base/sets/engine-run");
    const play = tile(page, 2).getByRole("button", { name: "Play candidate 2" });
    await expect(play).toBeVisible();
    await expectPhoneFit(page, "audio contact sheet");
    const heard = await listen(tileAudio(page, 2));
    await play.tap();
    await expectPlayed(heard);

    // Tap beside the button in the middle (at the top, right of the checkbox): that opens the tile.
    await tile(page, 2)
      .getByRole("link")
      .tap({ position: { x: 100, y: 12 } });
    await expect(page.getByRole("region", { name: "Audio player" })).toBeVisible();
    await expectPhoneFit(page, "audio single view");
  });
});
