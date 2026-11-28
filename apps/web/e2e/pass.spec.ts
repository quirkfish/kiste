import type { Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

// Der Durchgang durch die neuen Töne eines Projekts (ADR 0025, Abschnitt 4, #352), nur mit der Tastatur.

const NAMES = ["Alarm", "Boom", "Klick", "Laser", "Pfiff", "Schritt", "Tuer", "Zisch"];

/**
 * „Kritzel“ ohne Durchgang (alles ist neu): acht Töne. Boom hat einen Lauf des Agenten mit zwei Kandidaten, dessen Favorit #1
 * die aktuelle Version v2 ist; „Bisher“ ist v1. Die übrigen haben keinen Lauf.
 */
async function project(page: Page, baseURL: string, names = NAMES) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  const assets = Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, await data.createAudio("kritzel", name)])),
  );
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  const { set } = await agent.createAudioCandidateSet("kritzel", "Boom, Lauf 1", {
    target: "kritzel/boom",
  });
  await agent.setFavorite(set.id, 1);
  return { data, assets, set };
}

/** Hält fest, welche Dateien die Seite abgespielt hat (`playing`, in der Capture-Phase am Dokument). */
async function recordPlayback(page: Page) {
  await page.addInitScript(() => {
    const played: string[] = [];
    (window as unknown as { played: string[] }).played = played;
    document.addEventListener(
      "playing",
      (event) => {
        if (event.target instanceof HTMLMediaElement) {
          played.push(new URL(event.target.currentSrc).pathname);
        }
      },
      true,
    );
  });
  return () => page.evaluate(() => (window as unknown as { played: string[] }).played);
}

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const variants = (page: Page) => page.getByRole("group", { name: "Variants" });

test("keyboard only: eight sounds judged; 2 then Enter takes candidate 2, B plays the comparison version; the summary follows the last verdict", async ({
  page,
  baseURL,
}) => {
  const { data, assets, set } = await project(page, baseURL);
  const played = await recordPlayback(page);
  await page.goto("/p/kritzel");
  await page.getByRole("link", { name: "Go through new (8)" }).click();
  await expect(page).toHaveURL(/\/p\/kritzel\/durchgang$/);
  await expect(page.getByText("1 of 8", { exact: true })).toBeVisible();
  // Ohne Geste auf dieser Seite spielt nichts von selbst; der Knopf zum Abspielen steht da.
  await expect(page.getByRole("button", { name: /^Play: Current · v\d$/ })).toBeVisible();
  await page.waitForTimeout(500);
  expect(await played()).toEqual([]);

  const seen: string[] = [];
  for (let i = 0; i < NAMES.length; i++) {
    await expect(page.getByText(`${i + 1} of 8`, { exact: true })).toBeVisible();
    const name = (await heading(page).textContent()) ?? "";
    const asset = assets[name] as { id: string };
    seen.push(name);
    if (i > 0) {
      // Nach einem Urteil spielt der Ton des nächsten Assets sofort (die aktuelle Version).
      const file =
        name === "Boom"
          ? `versions/2/files/boom-lauf-1_1.wav`
          : `versions/1/files/${name.toLowerCase()}.wav`;
      await expect
        .poll(played, { timeout: 10_000 })
        .toContain(`/api/v1/assets/${asset.id}/${file}`);
    }
    if (name === "Boom") {
      await expect(variants(page).getByRole("button", { name: "Candidate 2" })).toBeVisible();
      await expect(
        variants(page).getByRole("button", { name: "Candidate 1, favorite of Claude" }),
      ).toBeVisible();
      await page.keyboard.press("b");
      await expect
        .poll(played, { timeout: 10_000 })
        .toContain(`/api/v1/assets/${asset.id}/versions/1/files/boom.wav`);
      await page.keyboard.press("2");
      await expect(page.getByRole("button", { name: "Take #2" })).toBeVisible();
      await expect
        .poll(played, { timeout: 10_000 })
        .toContain(`/api/v1/assets/${set.id}/versions/2/files/boom-lauf-1_2.flac`);
    } else {
      // Ohne Lauf der aktuellen Version keine Kandidaten: nur „Bisher“ (gesperrt, es gibt nur v1) und „Aktuell“.
      await expect(variants(page).getByRole("button")).toHaveCount(2);
      await expect(variants(page).getByRole("button", { name: "Before" })).toBeDisabled();
      await expect(variants(page).getByRole("button", { name: "Current · v1" })).toBeVisible();
    }
    await page.keyboard.press("Enter");
  }
  expect([...seen].sort()).toEqual(NAMES);

  await expect(page.getByRole("heading", { level: 1, name: "8 assets judged" })).toBeVisible();
  await expect(page.getByText("7 confirmed, 1 repicked, 0 none fits, 0 commented.")).toBeVisible();
  await expect(page.locator("[data-slot=pass-to-agent] li")).toHaveText([
    "Boom: Picked: #2 instead of #1",
  ]);
  // Die Hinweise der Urteile stapeln sich nicht und verdecken die Zusammenfassung nicht.
  const notices = page.locator("[data-slot=held-notice]");
  expect(await notices.count()).toBeLessThanOrEqual(1);
  if ((await notices.count()) === 1) {
    const box = await notices.first().boundingBox();
    const title = await heading(page).boundingBox();
    expect(box && title && box.y + box.height <= title.y).toBe(true);
  }

  // Nach 5 s gehen die Urteile raus: Boom bekommt Kandidat 2 als neue, freigegebene Version, die anderen sind freigegeben.
  await expect
    .poll(async () => (await data.candidateSet(set.id)).decision?.kind, { timeout: 15_000 })
    .toBe("picked");
  const boom = assets.Boom as { id: string };
  await expect
    .poll(async () => (await data.versions(boom.id)).map((v) => v.status), { timeout: 15_000 })
    .toEqual(["draft", "draft", "approved"]);
  const klick = assets.Klick as { id: string };
  await expect
    .poll(async () => (await data.versions(klick.id)).map((v) => v.status))
    .toEqual(["approved"]);

  // Die Projektseite hat nichts Neues mehr.
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/p\/kritzel$/);
  await expect(page.getByRole("link", { name: /^Go through new/ })).toHaveCount(0);
});

test("?at= restores the position after a reload", async ({ page, baseURL }) => {
  await project(page, baseURL, ["Boom", "Klick", "Zisch"]);
  await page.goto("/p/kritzel/durchgang");
  await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
  const name = (await heading(page).textContent()) ?? "";
  await expect(page).toHaveURL(new RegExp(`\\?at=${name.toLowerCase()}$`));

  await page.reload();
  await expect(heading(page)).toHaveText(name);
  await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
});

const passAudio = (page: Page) => page.locator("audio[data-slot=pass-audio]");
/** Der Ton läuft in Schleife: Eine halbe Sekunde wäre vorbei, ehe die Leertaste ankommt. */
const loop = (page: Page) =>
  passAudio(page).evaluate((audio: HTMLAudioElement) => {
    audio.loop = true;
  });

test("after a mouse click Enter and Space keep their meaning: click the wave, then Enter is Looks good; click a variant, then Space pauses", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL, ["Boom", "Klick"]);
  const played = await recordPlayback(page);
  await page.goto("/p/kritzel/durchgang?at=boom");
  await expect(heading(page)).toHaveText("Boom");
  await loop(page);
  await page.getByRole("button", { name: /^Play: Current · v2$/ }).click();
  await expect.poll(played, { timeout: 10_000 }).toHaveLength(1);
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-slot=held-notice]")).toContainText(
    "Looks good: #1 · Boom, Lauf 1",
  );
  await expect(heading(page)).toHaveText("Klick");
  // Nach dem Wechsel liegt der Fokus auf dem Namen.
  await expect(heading(page)).toBeFocused();

  await loop(page);
  await variants(page).getByRole("button", { name: "Current · v1" }).click();
  await expect
    .poll(() => passAudio(page).evaluate((audio: HTMLAudioElement) => audio.paused))
    .toBe(false);
  await page.keyboard.press(" ");
  await expect
    .poll(() => passAudio(page).evaluate((audio: HTMLAudioElement) => audio.paused))
    .toBe(true);
  await expect(page.getByRole("button", { name: "Play: Current · v1" })).toBeVisible();
});

test("many new assets: one progress bar instead of a button per asset, nothing scrolls sideways", async ({
  page,
  baseURL,
}) => {
  const names = Array.from({ length: 45 }, (_, i) => `Ton${String(i + 1).padStart(2, "0")}`);
  await project(page, baseURL, ["Boom", ...names]);
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/p/kritzel/durchgang");
    await expect(page.getByText("1 of 46", { exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: "0 of 46 judged" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Progress" })).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
  }
});
