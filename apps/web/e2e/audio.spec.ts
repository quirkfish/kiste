import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin, TONE_FLAC } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit, hitRow } from "./helpers.ts";

// Audio abspielen (F-35, #274): aus der Kachel des Kontaktabzugs, in der Einzelansicht (der Player des Browsers) und von der
// Karte der Bibliothek. Die Fixtures sind je eine halbe Sekunde Ton als WAV und als FLAC; das FLAC kam ohne Typ hoch
// (`application/octet-stream`) und ist Audio nur an der Endung.

const tile = (page: Page, n: number) => page.locator(`li[data-number="${n}"]`);
const tileAudio = (page: Page, n: number) => tile(page, n).locator("audio");

/**
 * Hört auf die Wiedergabe von `audio`: ob sie lief (`playing`) und wie weit `currentTime` kam. Ein halbe Sekunde Ton ist
 * schneller zu Ende, als ein Test nachfragen kann; das Protokoll hält fest, dass es lief.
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

/** Die Wiedergabe hat begonnen, die Zeit ist gestiegen, und es gab keinen Fehler. */
async function expectPlayed(heard: () => Promise<unknown>) {
  await expect
    .poll(heard, { timeout: 10_000 })
    .toEqual({ playing: true, timeRose: true, error: null });
}

test("contact sheet: WAV and FLAC play from the tile, one at a time, without selecting; the single view plays FLAC", async ({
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

  // Kandidat 1 (WAV) startet aus der Kachel. In Schleife, damit er noch läuft, wenn Kandidat 2 startet.
  const heard1 = await listen(tileAudio(page, 1));
  await tileAudio(page, 1).evaluate((audio: HTMLAudioElement) => {
    audio.loop = true;
  });
  await play1.click();
  await expectPlayed(heard1);
  await expect(tile(page, 1).getByRole("button", { name: "Pause candidate 1" })).toBeVisible();
  expect(await tileAudio(page, 1).evaluate((audio: HTMLAudioElement) => audio.paused)).toBe(false);

  // Kandidat 2 (FLAC) startet; Kandidat 1 hält an.
  const heard2 = await listen(tileAudio(page, 2));
  await play2.click();
  await expectPlayed(heard2);
  await expect
    .poll(() => tileAudio(page, 1).evaluate((audio: HTMLAudioElement) => audio.paused))
    .toBe(true);
  await expect(play1).toBeVisible();

  // Der Klick hat nichts ausgewählt und nichts geöffnet.
  await expect(tile(page, 1).getByRole("checkbox")).not.toBeChecked();
  await expect(tile(page, 2).getByRole("checkbox")).not.toBeChecked();
  await expect(page).toHaveURL(/\/sets\/engine-run$/);
  // Die Leertaste wählt weiter die hervorgehobene Kachel aus.
  await tile(page, 1).getByRole("link").focus();
  await page.keyboard.press("Space");
  await expect(tile(page, 1).getByRole("checkbox")).toBeChecked();

  // Die Einzelansicht von Kandidat 2 spielt das FLAC im Player des Browsers; `k` startet ihn.
  // Die Mitte der Kachel ist der Abspielknopf; Enter auf dem Link öffnet sie.
  await tile(page, 2).getByRole("link").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Candidate 2 of 2" })).toBeVisible();
  const viewer = page.getByRole("region", { name: "Audio player" });
  await expect(viewer).toBeVisible();
  const player = viewer.locator("audio");
  await expect(player).toHaveAttribute("src", /\/versions\/2\/files\/engine-run_2\.flac$/);
  // Die Dauer aus den Metadaten der Datei (eine halbe Sekunde, gerundet).
  await expect(viewer.getByText("0:01")).toBeVisible();
  const heard = await listen(player);
  await page.keyboard.press("k");
  await expectPlayed(heard);
});

test("library: the card of an audio asset plays its file", async ({ page, baseURL }) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  await data.createFile("space-boys", "Hangar Hum", {
    path: "hangar hum.flac",
    data: new Blob([TONE_FLAC], { type: "audio/flac" }),
  });

  await page.goto("/bibliothek?view=grid");
  const card = hitRow(page, "Hangar Hum");
  const audio = card.locator("audio");
  const heard = await listen(audio);
  await card.getByRole("button", { name: "Play Hangar Hum" }).click();
  await expectPlayed(heard);
  await expect(audio).toHaveAttribute("src", /\/versions\/1\/files\/hangar%20hum\.flac$/);
  await expect(page).toHaveURL(/\/bibliothek\?view=grid$/);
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

    // Neben den Knopf in der Mitte (oben, rechts vom Kästchen) tippen: Das öffnet die Kachel.
    await tile(page, 2)
      .getByRole("link")
      .tap({ position: { x: 100, y: 12 } });
    await expect(page.getByRole("region", { name: "Audio player" })).toBeVisible();
    await expectPhoneFit(page, "audio single view");
  });
});
