import type { Locator, Page } from "@playwright/test";
import { CLIP_WEBM, seed, seedAsAgent, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, heldNotice } from "./helpers.ts";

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

/**
 * Eine Urteilstaste (Enter, X, C): Sie gilt erst 300 ms nach dem Erscheinen des Assets (ADR 0025, Nachtrag); bis dahin
 * steht `data-keys="off"` am Asset.
 */
async function pressVerdict(page: Page, key: string) {
  await expect(page.locator("[data-slot=pass-asset]")).toHaveAttribute("data-keys", "on");
  await page.keyboard.press(key);
}
const variants = (page: Page) => page.getByRole("group", { name: "Variants" });

test("keyboard only: eight sounds judged; 2 then Enter takes candidate 2, B plays the comparison version; the summary follows the last verdict", async ({
  page,
  baseURL,
}) => {
  const { data, assets, set } = await project(page, baseURL);
  const played = await recordPlayback(page);
  await page.goto("/p/kritzel");
  // Kopf und Dock tragen denselben Namen; hier der im Kopf.
  await page
    .locator("[data-slot=project-heading]")
    .getByRole("link", { name: "Start pass, 8 new" })
    .click();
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
    await pressVerdict(page, "Enter");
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
  await expect(page.getByRole("link", { name: /^Start pass/ })).toHaveCount(0);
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
  await pressVerdict(page, "Enter");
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

test("many new assets: one progress strip of equal pieces without jump instead of a button per asset, nothing scrolls sideways", async ({
  page,
  baseURL,
}) => {
  const names = Array.from({ length: 45 }, (_, i) => `Ton${String(i + 1).padStart(2, "0")}`);
  await project(page, baseURL, ["Boom", ...names]);
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/p/kritzel/durchgang");
    await expect(page.getByText("1 of 46", { exact: true })).toBeVisible();
    const bar = page.locator("[data-slot=pass-progress-bar]");
    await expect(bar).toBeVisible();
    await expect(bar.locator("> *")).toHaveCount(46);
    await expect(bar.locator("button")).toHaveCount(0);
    await expect(page.locator("[data-slot=pass-tally]")).toHaveText("46 open");
    await expect(page.getByRole("navigation", { name: "Progress" })).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
  }
});

// #399: Das Urteil als Fettstift-Zeichen auf dem Inhalt und der Fortschritt als Streifen (ADR 0029, Abschnitt 5).

const marks = (page: Page) => page.locator("[data-slot=pass-marks] [data-slot=verdict-mark]");
const tally = (page: Page) => page.locator("[data-slot=pass-tally]");
/** Die Animationen eines Zeichens: Dauer in ms und ob sie noch laufen. */
const markAnimations = (mark: Locator) =>
  mark.evaluate((element) =>
    element.getAnimations({ subtree: true }).map((animation) => ({
      duration: Number(animation.effect?.getComputedTiming().duration ?? 0),
    })),
  );

test("verdict marks: the ring is drawn on the judged asset for 0.4 s, then the pass moves on and the next asset carries no mark; None fits is a cross; going back shows the mark without drawing; Undo removes it", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL, ["Boom", "Klick", "Zisch"]);
  await page.goto("/p/kritzel/durchgang");
  await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
  await expect(marks(page)).toHaveCount(0);
  const first = (await heading(page).textContent()) ?? "";

  await pressVerdict(page, "Enter");
  // Der Ring wird auf dem beurteilten Asset gezogen (0,4 s), dann schaltet der Durchgang weiter.
  const ring = marks(page);
  await expect(ring).toHaveCount(1);
  await expect(heading(page)).toHaveText(first);
  await expect(ring).toHaveAttribute("data-kind", "ring");
  await expect(ring).toHaveAttribute("data-draw", "");
  expect((await markAnimations(ring)).map((animation) => animation.duration)).toEqual([400]);
  await expect(page.getByText("2 of 3", { exact: true })).toBeVisible();
  // Über dem nächsten Asset steht kein Zeichen des vorigen, auch nicht kurz.
  expect(await marks(page).count()).toBe(0);
  await expect(tally(page)).toHaveText("1 confirmed · 2 open");
  const second = (await heading(page).textContent()) ?? "";

  await pressVerdict(page, "x");
  await page.getByRole("dialog").getByRole("button", { name: "Reject" }).click();
  await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
  expect(await marks(page).count()).toBe(0);
  await expect(tally(page)).toHaveText("1 confirmed · 1 none fits · 1 open");

  // Zurückgeblättert: das Zeichen des Assets, fertig, ohne Zeichnen.
  await page.keyboard.press("ArrowLeft");
  await expect(heading(page)).toHaveText(second);
  const cross = marks(page);
  await expect(cross).toHaveCount(1);
  await expect(cross).toHaveAttribute("data-kind", "cross");
  await expect(cross).not.toHaveAttribute("data-draw");
  expect(await markAnimations(cross)).toEqual([]);
  expect(
    await cross
      .locator("path")
      .evaluateAll((paths) => paths.map((path) => getComputedStyle(path).strokeDashoffset)),
  ).toEqual(["0px", "0px"]);
  await page.keyboard.press("ArrowLeft");
  await expect(heading(page)).toHaveText(first);
  await expect(marks(page)).toHaveAttribute("data-kind", "ring");

  // Rückgängig nimmt das Urteil und sein Zeichen.
  await heldNotice(page).filter({ hasText: second }).getByRole("button", { name: "Undo" }).click();
  await expect(heading(page)).toHaveText(second);
  await expect(marks(page)).toHaveCount(0);
  await expect(tally(page)).toHaveText("1 confirmed · 2 open");
});

test("verdict marks with reduced motion: the mark stands at once without drawing and leaves with the change", async ({
  page,
  baseURL,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await project(page, baseURL, ["Boom", "Klick"]);
  await page.goto("/p/kritzel/durchgang");
  await expect(page.getByText("1 of 2", { exact: true })).toBeVisible();
  await pressVerdict(page, "Enter");
  const ring = marks(page);
  await expect(ring).toHaveAttribute("data-kind", "ring");
  // Keine Zeichenbewegung: jede Animation dauert praktisch nichts, das Zeichen steht voll da.
  for (const animation of await markAnimations(ring)) {
    expect(animation.duration).toBeLessThan(1);
  }
  expect(await ring.evaluate((element) => getComputedStyle(element).opacity)).toBe("1");
  await expect(page.getByText("2 of 2", { exact: true })).toBeVisible();
  expect(await marks(page).count()).toBe(0);
});

test("progress up to 40 assets: a stroke per asset in the colour of its verdict, the current one outlined; a click jumps there; the tally counts", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL, ["Boom", "Klick", "Zisch"]);
  await page.goto("/p/kritzel/durchgang");
  await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
  const progress = page.getByRole("navigation", { name: "Progress" });
  const strokes = progress.getByRole("button");
  await expect(strokes).toHaveCount(3);
  await expect(strokes.nth(0)).toHaveAttribute("aria-current", "step");
  await expect(tally(page)).toHaveText("3 open");
  await pressVerdict(page, "Enter");
  await expect(page.getByText("2 of 3", { exact: true })).toBeVisible();
  await expect(strokes.nth(0)).toHaveAttribute("data-mark", "confirmed");
  await expect(strokes.nth(1)).toHaveAttribute("aria-current", "step");
  // Ein Klick springt (auch zurück zu einem beurteilten).
  await strokes.nth(2).click();
  await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
  await strokes.nth(0).click();
  await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
  await expect(marks(page)).toHaveAttribute("data-kind", "ring");
  await expect(tally(page)).toHaveText("1 confirmed · 2 open");
});

// #353: Bild, 3D, Video und Text im Durchgang, und die Hinweise, wenn ein Urteil scheitert.

const stage = (page: Page) => page.locator("[data-slot=pass-stage]");
/** Die Pfade der Bilder in der großen Ansicht (Vorschau und Original). */
const stageImages = (page: Page) =>
  stage(page)
    .locator("img")
    .evaluateAll((images) => images.map((img) => new URL((img as HTMLImageElement).src).pathname));

test("one asset of each type through the pass: the image with the slider (B) and a candidate, 3D, video with Space, text, sound", async ({
  page,
  baseURL,
}) => {
  test.slow();
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  const image = await data.createImage("kritzel", "Held");
  await data.createHull("kritzel", "Rumpf");
  const clip = await data.createFile("kritzel", "Clip", {
    path: "clip.webm",
    data: new Blob([CLIP_WEBM], { type: "video/webm" }),
  });
  await data.createNote("kritzel", "Notiz");
  await data.createAudio("kritzel", "Ton");
  // Ein Lauf für das Bild: Der Favorit #1 wird v2, „Bisher“ ist v1.
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  const { set } = await agent.createCandidateSet("kritzel", "Held, Lauf 1", 2, {
    target: "kritzel/held",
  });
  await agent.setFavorite(set.id, 1);
  const played = await recordPlayback(page);

  await page.goto("/p/kritzel/durchgang");
  await expect(page.getByText("1 of 5", { exact: true })).toBeVisible();
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) {
    await expect(page.getByText(`${i + 1} of 5`, { exact: true })).toBeVisible();
    const name = (await heading(page).textContent()) ?? "";
    seen.push(name);
    // Jeder Typ hat den Filmstreifen unter der Bühne bzw. der Lesefläche.
    await expect(variants(page).getByRole("button", { name: /^Before/ })).toBeVisible();
    if (name === "Held") {
      await expect
        .poll(() => stageImages(page))
        .toContainEqual(expect.stringMatching(`/api/v1/assets/${image.id}/versions/2/files/`));
      // B: der Schieberegler mit Bisher (v1) und der aktuellen Version (v2); noch einmal B: wieder das Bild.
      await page.keyboard.press("b");
      await expect(
        stage(page).getByRole("slider", {
          name: "Comparison slider: version 1 on the left, version 2 on the right",
        }),
      ).toBeVisible();
      await page.keyboard.press("b");
      await expect(stage(page).getByRole("slider")).toHaveCount(0);
      // Ein Kandidat zeigt sein Bild; Enter nimmt ihn.
      await page.keyboard.press("2");
      await expect
        .poll(() => stageImages(page))
        .toContainEqual(expect.stringMatching(`/api/v1/assets/${set.id}/versions/2/files/`));
      await expect(page.getByRole("button", { name: "Take #2" })).toBeVisible();
    } else if (name === "Rumpf") {
      await expect(stage(page).locator("canvas")).toBeVisible({ timeout: 15_000 });
    } else if (name === "Clip") {
      const video = stage(page).locator("video");
      await expect(video).toBeVisible();
      // Nach einem Urteil spielt kein Video von selbst.
      await page.waitForTimeout(500);
      expect(await played()).not.toContainEqual(expect.stringContaining(clip.id));
      await video.evaluate((element: HTMLVideoElement) => {
        element.loop = true;
      });
      await page.keyboard.press(" ");
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
      await page.keyboard.press(" ");
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    } else if (name === "Notiz") {
      await expect(stage(page).getByText("Notiz", { exact: true })).toBeVisible();
    } else {
      await expect(page.locator("audio[data-slot=pass-audio]")).toHaveCount(1);
    }
    await pressVerdict(page, "Enter");
  }
  expect([...seen].sort()).toEqual(["Clip", "Held", "Notiz", "Rumpf", "Ton"]);
  await expect(page.getByRole("heading", { level: 1, name: "5 assets judged" })).toBeVisible();
  await expect(page.getByText("4 confirmed, 1 repicked, 0 none fits, 0 commented.")).toBeVisible();
  await expect(page.locator("[data-slot=pass-to-agent] li")).toHaveText([
    "Held: Picked: #2 instead of #1",
  ]);
});

test("the filmstrip selects a variant by click and by digit without taking the arrows; ? and the help button list the keys of the pass", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await project(page, baseURL, ["Boom", "Klick"]);
  const played = await recordPlayback(page);
  await page.goto("/p/kritzel/durchgang");
  await expect(heading(page)).toHaveText("Boom");
  const strip = variants(page);
  const first = strip.getByRole("button", { name: "Candidate 1, favorite of Claude" });
  const second = strip.getByRole("button", { name: "Candidate 2" });
  await expect(first.locator("[data-slot=filmstrip-favorite]")).toBeVisible();
  // Anfangs zeigt die Bühne die aktuelle Version, die Kopie des Favoriten: Er trägt den weißen Rahmen (#422).
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(second).toHaveAttribute("aria-pressed", "false");

  // Klick: gewählt und gespielt; Enter bleibt danach das Urteil („#2 nehmen“).
  await second.click();
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await expect.poll(played).toContainEqual(expect.stringMatching(/\/versions\/2\/files\//));
  await expect(page.getByRole("button", { name: "Take #2" })).toBeVisible();
  // Ziffer: wählt den Favoriten.
  await page.keyboard.press("1");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(second).toHaveAttribute("aria-pressed", "false");
  // Tab erreicht jedes Bild; ein Pfeil auf einem Bild blättert zum nächsten Asset.
  await first.focus();
  await page.keyboard.press("Tab");
  await expect(second).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(heading(page)).toHaveText("Klick");
  await page.keyboard.press("ArrowLeft");
  await expect(heading(page)).toHaveText("Boom");

  // Die Tastenhilfe: mit „?“ und mit dem Knopf in der Kopfzeile.
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.locator("dt")).toHaveText([
    "Esc",
    "Space",
    "b",
    "1–2",
    "Enter",
    "x",
    "c",
    "←",
    "→",
    "?",
  ]);
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await expect(page).toHaveURL(/durchgang/);
  await page.getByRole("button", { name: "Show keyboard shortcuts" }).click();
  await expect(help).toBeVisible();
});

/**
 * Kein Hinweis der Urteile reicht über den oberen Rand von `target`. Geprüft wird der Anfang der Seite (der Link zur
 * Projektseite): Liegt er frei, liegen es Name und Zusammenfassung darunter erst recht.
 */
async function expectClearOfNotices(page: Page, target: Locator) {
  await expect
    .poll(async () => {
      const top = (await box(target)).y;
      const bottoms = await Promise.all(
        (await heldNotice(page).all()).map(async (notice) => {
          const rect = await box(notice);
          return rect.y + rect.height;
        }),
      );
      return Math.max(0, ...bottoms) <= top;
    })
    .toBe(true);
}

for (const [where, viewport] of [
  ["at desktop width", { width: 1280, height: 800 }],
  ["on the phone", { width: 390, height: 844 }],
] as const) {
  test(`a failed verdict and the newest held one ${where}: the two notices cover neither the name nor the summary`, async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await page.setViewportSize(viewport);
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Kritzel");
    for (const name of ["Alarm", "Klick", "Zisch"]) await data.createAudio("kritzel", name);
    // Das erste Urteil scheitert beim Server.
    let fail = true;
    await page.route("**/api/v1/assets/*/versions/*/status", (route) => {
      if (fail && route.request().method() === "POST") {
        fail = false;
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "internal", message: "Kaputt" } }),
        });
      }
      return route.fallback();
    });
    await page.goto("/p/kritzel/durchgang");
    await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
    const back = page.getByRole("link", { name: "Kritzel", exact: true });
    const first = (await heading(page).textContent()) ?? "";
    await pressVerdict(page, "Enter");
    await expect(page.getByText("2 of 3", { exact: true })).toBeVisible();
    await expect(heldNotice(page).and(page.locator("[data-state=failed]"))).toBeVisible({
      timeout: 15_000,
    });
    // Ein zweites Urteil: der gescheiterte Hinweis mit seiner Fehlerzeile und der jüngste.
    await pressVerdict(page, "Enter");
    await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
    await expect(heldNotice(page)).toHaveCount(2);
    await expectClearOfNotices(page, back);
    await expectClearOfNotices(page, heading(page));
    // Nach dem dritten geht es zum gescheiterten zurück.
    await pressVerdict(page, "Enter");
    await expect(heading(page)).toHaveText(first);
    await expectClearOfNotices(page, heading(page));
    await pressVerdict(page, "Enter");
    const end = page.getByRole("heading", { level: 1, name: "3 assets judged" });
    await expect(end).toBeVisible();
    await expect(heldNotice(page)).toHaveCount(2);
    await expectClearOfNotices(page, back);
    await expectClearOfNotices(page, end);
  });
}

// #419: Die Bühne bekommt am Rechner die Höhe aus dem Layout; Tasten, Filmstreifen und Fortschritt liegen im Fenster.
const LONG_NAME =
  "Held mit dem sehr langen Namen, der über die Breite der Seite hinaus in eine zweite Zeile umbricht";

test("one asset is one screen at 1440 × 900 and 1280 × 720: heading, stage, variants, Looks good and the progress fit without scrolling, for images (with candidates, a long note, a two-line title), a 3D model, a video and a text; the stage takes the rest", async ({
  page,
  baseURL,
}) => {
  test.slow();
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  const held = await data.createImage("kritzel", "Held");
  // Eine lange Notiz (zwei Zeilen und „Mehr“) passt mit auf den Bildschirm.
  await data.addImageVersion(
    held.id,
    "held2.png",
    "Der Held schwingt die Axt: drei Bilder mehr für den Ausholschwung, die Klinge heller, der Schatten weicher. ".repeat(
      4,
    ),
  );
  // Ein Lauf mit Kandidaten im Filmstreifen.
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  const { set } = await agent.createCandidateSet("kritzel", "Held, Lauf 1", 3, {
    target: "kritzel/held",
  });
  await agent.setFavorite(set.id, 1);
  await data.createImage("kritzel", "Bild");
  await data.createImage("kritzel", LONG_NAME);
  await data.createHull("kritzel", "Rumpf");
  await data.createFile("kritzel", "Clip", {
    path: "clip.webm",
    data: new Blob([CLIP_WEBM], { type: "video/webm" }),
  });
  await data.createFile("kritzel", "Notiz", {
    path: "notiz.txt",
    data: new Blob([Array.from({ length: 300 }, (_, i) => `Zeile ${i + 1}`).join("\n")], {
      type: "text/plain",
    }),
  });
  const total = 6;
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize(size);
    await page.goto("/p/kritzel/durchgang");
    for (let i = 0; i < total; i++) {
      await expect(page.getByText(`${i + 1} of ${total}`, { exact: true })).toBeVisible();
      const name = (await heading(page).textContent()) ?? "";
      const where = `${name.slice(0, 12)} at ${size.width} × ${size.height}`;
      // Erst wenn der Viewer steht, hat die Bühne ihre Höhe.
      if (name === "Rumpf")
        await expect(stage(page).locator("canvas")).toBeVisible({ timeout: 15_000 });
      else if (name === "Clip") await expect(stage(page).locator("video")).toBeVisible();
      else if (name === "Notiz")
        await expect(stage(page).getByText("Zeile 1", { exact: true })).toBeVisible();
      else await expect(stage(page).locator("img").first()).toBeVisible();
      const looksGood = page
        .getByRole("group", { name: `Verdict on ${name}` })
        .getByRole("button", { name: "Looks good" });
      for (const [what, target] of [
        ["heading", heading(page)],
        ["variants", variants(page)],
        ["Looks good", looksGood],
        ["progress", page.getByRole("navigation", { name: "Progress" })],
        ["tally", tally(page)],
      ] as const) {
        const rect = await box(target);
        expect(rect.y, `${where}: ${what} below the top`).toBeGreaterThanOrEqual(0);
        expect(rect.y + rect.height, `${where}: ${what} inside the window`).toBeLessThanOrEqual(
          size.height,
        );
      }
      expect(
        await page.evaluate(() => document.querySelector("main")?.scrollTop ?? 0),
        `${where}: not scrolled`,
      ).toBe(0);
      // Die Bühne nimmt den Rest: mindestens ihre Mindesthöhe (10 rem), und zwischen dem Viewer (Werkzeugleiste, Bühne,
      // Knöpfe des Videos) und dem Filmstreifen bleibt kein leerer Platz (höchstens der Abstand der Spalte).
      if (name !== "Notiz") {
        const area = await box(stage(page).locator("[data-slot=stage]").first());
        expect(area.height, `${where}: stage height`).toBeGreaterThanOrEqual(160);
        const [viewer, film] = [await box(stage(page)), await box(variants(page))];
        const gap = film.y - (viewer.y + viewer.height);
        expect(gap, `${where}: the viewer ends above the variants`).toBeGreaterThanOrEqual(0);
        expect(gap, `${where}: the viewer reaches the variants`).toBeLessThanOrEqual(16);
      }
      // Die Fläche der Bühne (`useStageFit`) läuft nicht über: Alles im Viewer passt hinein, ohne dass sie scrollt.
      expect(
        await stage(page).evaluate((element) => {
          const slot = element.parentElement?.parentElement;
          return slot ? slot.scrollHeight - slot.clientHeight : Number.NaN;
        }),
        `${where}: the stage area does not scroll`,
      ).toBeLessThanOrEqual(0);
      // Ohne Notiz und mit kurzem Namen ist die Bühne eines Bilds bei 1440 × 900 mindestens so hoch wie vor ADR 0029.
      if (name === "Bild" && size.height === 900) {
        expect(Math.round((await box(stage(page))).height), where).toBeGreaterThanOrEqual(508);
      }
      await page.keyboard.press("ArrowRight");
    }
  }
});

// Nachtrag zu ADR 0025 (Gesamtprüfung, #369): Der Durchgang hat ein Ende, auch wenn nicht jedes Asset ein Urteil hat.

test("a pass with skipped assets reaches the end with → and with End pass; the button names the unjudged assets of the snapshot, and afterwards New is empty", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL, ["Boom", "Klick", "Zisch"]);
  await page.goto("/p/kritzel/durchgang");
  await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
  const first = (await heading(page).textContent()) ?? "";
  await pressVerdict(page, "Enter");
  await expect(page.getByText("2 of 3", { exact: true })).toBeVisible();
  // Zwei überspringen: → hinter dem letzten Asset führt zum Ende.
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
  const last = (await heading(page).textContent()) ?? "";
  expect(last).not.toBe(first);
  await page.keyboard.press("ArrowRight");
  const end = page.getByRole("heading", { level: 1, name: "1 asset judged" });
  await expect(end).toBeVisible();
  await expect(end).toBeFocused();
  await expect(page.getByText("2 not judged.", { exact: true })).toBeVisible();
  const markRest = page.getByRole("button", { name: "Mark the rest as seen (2 in the project)" });
  await expect(markRest).toBeVisible();

  // ← führt zurück zum letzten Asset, „End pass“ wieder zum Ende; nichts davon schickt etwas.
  await page.keyboard.press("ArrowLeft");
  await expect(heading(page)).toHaveText(last);
  await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "End pass" }).click();
  await expect(end).toBeVisible();

  const seen = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" && response.url().endsWith("/projects/kritzel/seen"),
    { timeout: 15_000 },
  );
  await markRest.click();
  expect((await seen).status()).toBe(200);

  await page.goto("/p/kritzel?state=new");
  await expect(
    page.getByRole("navigation", { name: "States" }).getByRole("link", { name: /^New/ }),
  ).toHaveText(/New\s*0/);
  await expect(page.getByRole("link", { name: /^Start pass/ })).toHaveCount(0);
});

test("a long name without spaces wraps on the desktop: main does not scroll sideways and the heading stays inside (#422)", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  const name = `tavern_ambience_loop_variant_${"0123456789".repeat(6)}`;
  await data.createImage("kritzel", name);
  await page.goto("/p/kritzel/durchgang");
  await expect(heading(page)).toHaveText(name);
  const main = page.locator("main");
  const overflow = await main.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const title = await box(heading(page));
  const area = await box(main);
  expect(title.x + title.width).toBeLessThanOrEqual(area.x + area.width);
});
