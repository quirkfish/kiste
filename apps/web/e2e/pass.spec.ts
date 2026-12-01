import type { Locator, Page } from "@playwright/test";
import { CLIP_WEBM, seed, seedAsAgent, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, heldNotice } from "./helpers.ts";

// The pass through a project's new sounds (ADR 0025, section 4), with the keyboard only.

const NAMES = ["Alarm", "Boom", "Click", "Laser", "Ping", "Step", "Thud", "Zap"];

/**
 * "Kestrel" without a pass (everything is new): eight sounds. Boom has an agent run with two candidates whose favorite #1
 * is the current version v2; "Before" is v1. The others have no run.
 */
async function project(page: Page, baseURL: string, names = NAMES) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kestrel");
  const assets = Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, await data.createAudio("kestrel", name)])),
  );
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  const { set } = await agent.createAudioCandidateSet("kestrel", "Boom, run 1", {
    target: "kestrel/boom",
  });
  await agent.setFavorite(set.id, 1);
  return { data, assets, set };
}

/** Records which files the page played (`playing`, in the capture phase on the document). */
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
 * A verdict key (Enter, X, C): it only counts 300 ms after the asset appears (ADR 0025, addendum); until then the asset
 * carries `data-keys="off"`.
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
  await page.goto("/p/kestrel");
  // Header and dock carry the same name; here the one in the header.
  await page
    .locator("[data-slot=project-heading]")
    .getByRole("link", { name: "Start pass, 8 new" })
    .click();
  await expect(page).toHaveURL(/\/p\/kestrel\/durchgang$/);
  await expect(page.getByText("1 of 8", { exact: true })).toBeVisible();
  // Without a gesture on this page nothing plays by itself; the play button is there.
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
      // After a verdict the next asset's sound plays at once (the current version).
      const file =
        name === "Boom"
          ? `versions/2/files/boom-run-1_1.wav`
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
        .toContain(`/api/v1/assets/${set.id}/versions/2/files/boom-run-1_2.flac`);
    } else {
      // Without a run for the current version no candidates: only "Before" (disabled, there is only v1) and "Current".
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
  // The verdict notices do not pile up and do not cover the summary.
  const notices = page.locator("[data-slot=held-notice]");
  expect(await notices.count()).toBeLessThanOrEqual(1);
  if ((await notices.count()) === 1) {
    const box = await notices.first().boundingBox();
    const title = await heading(page).boundingBox();
    expect(box && title && box.y + box.height <= title.y).toBe(true);
  }

  // After 5 s the verdicts are sent: Boom gets candidate 2 as a new, approved version, the others are approved.
  await expect
    .poll(async () => (await data.candidateSet(set.id)).decision?.kind, { timeout: 15_000 })
    .toBe("picked");
  const boom = assets.Boom as { id: string };
  await expect
    .poll(async () => (await data.versions(boom.id)).map((v) => v.status), { timeout: 15_000 })
    .toEqual(["draft", "draft", "approved"]);
  const click = assets.Click as { id: string };
  await expect
    .poll(async () => (await data.versions(click.id)).map((v) => v.status))
    .toEqual(["approved"]);

  // The project page has nothing new any more.
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/p\/kestrel$/);
  await expect(page.getByRole("link", { name: /^Start pass/ })).toHaveCount(0);
});

test("?at= restores the position after a reload", async ({ page, baseURL }) => {
  await project(page, baseURL, ["Boom", "Click", "Zap"]);
  await page.goto("/p/kestrel/durchgang");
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
/** The sound loops: half a second would be over before the space key arrives. */
const loop = (page: Page) =>
  passAudio(page).evaluate((audio: HTMLAudioElement) => {
    audio.loop = true;
  });

test("after a mouse click Enter and Space keep their meaning: click the wave, then Enter is Looks good; click a variant, then Space pauses", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL, ["Boom", "Click"]);
  const played = await recordPlayback(page);
  await page.goto("/p/kestrel/durchgang?at=boom");
  await expect(heading(page)).toHaveText("Boom");
  await loop(page);
  await page.getByRole("button", { name: /^Play: Current · v2$/ }).click();
  await expect.poll(played, { timeout: 10_000 }).toHaveLength(1);
  await pressVerdict(page, "Enter");
  await expect(page.locator("[data-slot=held-notice]")).toContainText(
    "Looks good: #1 · Boom, run 1",
  );
  await expect(heading(page)).toHaveText("Click");
  // After the change the focus is on the name.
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
  const names = Array.from({ length: 45 }, (_, i) => `Tone${String(i + 1).padStart(2, "0")}`);
  await project(page, baseURL, ["Boom", ...names]);
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/p/kestrel/durchgang");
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

// The verdict as a marker stroke on the content and the progress as a strip (ADR 0029, section 5).

const marks = (page: Page) => page.locator("[data-slot=pass-marks] [data-slot=verdict-mark]");
const tally = (page: Page) => page.locator("[data-slot=pass-tally]");
/** The animations of a mark: duration in ms. */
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
  await project(page, baseURL, ["Boom", "Click", "Zap"]);
  await page.goto("/p/kestrel/durchgang");
  await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
  await expect(marks(page)).toHaveCount(0);
  const first = (await heading(page).textContent()) ?? "";

  await pressVerdict(page, "Enter");
  // The ring is drawn on the judged asset (0.4 s), then the pass moves on.
  const ring = marks(page);
  await expect(ring).toHaveCount(1);
  await expect(heading(page)).toHaveText(first);
  await expect(ring).toHaveAttribute("data-kind", "ring");
  await expect(ring).toHaveAttribute("data-draw", "");
  expect((await markAnimations(ring)).map((animation) => animation.duration)).toEqual([400]);
  await expect(page.getByText("2 of 3", { exact: true })).toBeVisible();
  // The next asset carries no mark of the previous one, not even briefly.
  expect(await marks(page).count()).toBe(0);
  await expect(tally(page)).toHaveText("1 confirmed · 2 open");
  const second = (await heading(page).textContent()) ?? "";

  await pressVerdict(page, "x");
  await page.getByRole("dialog").getByRole("button", { name: "Reject" }).click();
  await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
  expect(await marks(page).count()).toBe(0);
  await expect(tally(page)).toHaveText("1 confirmed · 1 none fits · 1 open");

  // Going back: the asset's mark, complete, without drawing.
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

  // Undo removes the verdict and its mark.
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
  await project(page, baseURL, ["Boom", "Click"]);
  await page.goto("/p/kestrel/durchgang");
  await expect(page.getByText("1 of 2", { exact: true })).toBeVisible();
  await pressVerdict(page, "Enter");
  const ring = marks(page);
  await expect(ring).toHaveAttribute("data-kind", "ring");
  // No drawing motion: every animation takes practically no time, the mark stands fully.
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
  await project(page, baseURL, ["Boom", "Click", "Zap"]);
  await page.goto("/p/kestrel/durchgang");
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
  // A click jumps (also back to a judged one).
  await strokes.nth(2).click();
  await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
  await strokes.nth(0).click();
  await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
  await expect(marks(page)).toHaveAttribute("data-kind", "ring");
  await expect(tally(page)).toHaveText("1 confirmed · 2 open");
});

// Image, 3D, video and text in the pass, and the notices when a verdict fails.

const stage = (page: Page) => page.locator("[data-slot=pass-stage]");
/** The paths of the images in the large view (preview and original). */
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
  await data.createProject("Kestrel");
  const image = await data.createImage("kestrel", "Hero");
  await data.createHull("kestrel", "Hull");
  const clip = await data.createFile("kestrel", "Clip", {
    path: "clip.webm",
    data: new Blob([CLIP_WEBM], { type: "video/webm" }),
  });
  await data.createNote("kestrel", "Note");
  await data.createAudio("kestrel", "Tone");
  // A run for the image: favorite #1 becomes v2, "Before" is v1.
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  const { set } = await agent.createCandidateSet("kestrel", "Hero, run 1", 2, {
    target: "kestrel/hero",
  });
  await agent.setFavorite(set.id, 1);
  const played = await recordPlayback(page);

  await page.goto("/p/kestrel/durchgang");
  await expect(page.getByText("1 of 5", { exact: true })).toBeVisible();
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) {
    await expect(page.getByText(`${i + 1} of 5`, { exact: true })).toBeVisible();
    const name = (await heading(page).textContent()) ?? "";
    seen.push(name);
    // Every type has the filmstrip below the stage or the reading area.
    await expect(variants(page).getByRole("button", { name: /^Before/ })).toBeVisible();
    if (name === "Hero") {
      await expect
        .poll(() => stageImages(page))
        .toContainEqual(expect.stringMatching(`/api/v1/assets/${image.id}/versions/2/files/`));
      // B: the slider with Before (v1) and the current version (v2); B again: the image again.
      await page.keyboard.press("b");
      await expect(
        stage(page).getByRole("slider", {
          name: "Comparison slider: version 1 on the left, version 2 on the right",
        }),
      ).toBeVisible();
      await page.keyboard.press("b");
      await expect(stage(page).getByRole("slider")).toHaveCount(0);
      // A candidate shows its image; Enter takes it.
      await page.keyboard.press("2");
      await expect
        .poll(() => stageImages(page))
        .toContainEqual(expect.stringMatching(`/api/v1/assets/${set.id}/versions/2/files/`));
      await expect(page.getByRole("button", { name: "Take #2" })).toBeVisible();
    } else if (name === "Hull") {
      await expect(stage(page).locator("canvas")).toBeVisible({ timeout: 15_000 });
    } else if (name === "Clip") {
      const video = stage(page).locator("video");
      await expect(video).toBeVisible();
      // After a verdict no video plays by itself.
      await page.waitForTimeout(500);
      expect(await played()).not.toContainEqual(expect.stringContaining(clip.id));
      await video.evaluate((element: HTMLVideoElement) => {
        element.loop = true;
      });
      await page.keyboard.press(" ");
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
      await page.keyboard.press(" ");
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    } else if (name === "Note") {
      await expect(stage(page).getByText("Note", { exact: true })).toBeVisible();
    } else {
      await expect(page.locator("audio[data-slot=pass-audio]")).toHaveCount(1);
    }
    await pressVerdict(page, "Enter");
  }
  expect([...seen].sort()).toEqual(["Clip", "Hero", "Hull", "Note", "Tone"]);
  await expect(page.getByRole("heading", { level: 1, name: "5 assets judged" })).toBeVisible();
  await expect(page.getByText("4 confirmed, 1 repicked, 0 none fits, 0 commented.")).toBeVisible();
  await expect(page.locator("[data-slot=pass-to-agent] li")).toHaveText([
    "Hero: Picked: #2 instead of #1",
  ]);
});

test("the filmstrip selects a variant by click and by digit without taking the arrows; ? and the help button list the keys of the pass", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await project(page, baseURL, ["Boom", "Click"]);
  const played = await recordPlayback(page);
  await page.goto("/p/kestrel/durchgang");
  await expect(heading(page)).toHaveText("Boom");
  const strip = variants(page);
  const first = strip.getByRole("button", { name: "Candidate 1, favorite of Claude" });
  const second = strip.getByRole("button", { name: "Candidate 2" });
  await expect(first.locator("[data-slot=filmstrip-favorite]")).toBeVisible();
  // At first the stage shows the current version, the favorite's copy: the favorite carries the white frame.
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(second).toHaveAttribute("aria-pressed", "false");

  // Click: selected and played; Enter stays the verdict afterwards ("Take #2").
  await second.click();
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await expect.poll(played).toContainEqual(expect.stringMatching(/\/versions\/2\/files\//));
  await expect(page.getByRole("button", { name: "Take #2" })).toBeVisible();
  // Digit: selects the favorite.
  await page.keyboard.press("1");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(second).toHaveAttribute("aria-pressed", "false");
  // Tab reaches every image; an arrow on an image moves to the next asset.
  await first.focus();
  await page.keyboard.press("Tab");
  await expect(second).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(heading(page)).toHaveText("Click");
  await page.keyboard.press("ArrowLeft");
  await expect(heading(page)).toHaveText("Boom");

  // The keyboard help: with "?" and with the button in the header.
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
 * No verdict notice reaches over the top edge of `target`. The start of the page is checked (the link to the project
 * page): if it is clear, the name and summary below it are clear all the more.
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
    await data.createProject("Kestrel");
    for (const name of ["Alarm", "Click", "Zap"]) await data.createAudio("kestrel", name);
    // The first verdict fails at the server.
    let fail = true;
    await page.route("**/api/v1/assets/*/versions/*/status", (route) => {
      if (fail && route.request().method() === "POST") {
        fail = false;
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "internal", message: "Broken" } }),
        });
      }
      return route.fallback();
    });
    await page.goto("/p/kestrel/durchgang");
    await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
    const back = page.getByRole("link", { name: "Kestrel", exact: true });
    const first = (await heading(page).textContent()) ?? "";
    await pressVerdict(page, "Enter");
    await expect(page.getByText("2 of 3", { exact: true })).toBeVisible();
    await expect(heldNotice(page).and(page.locator("[data-state=failed]"))).toBeVisible({
      timeout: 15_000,
    });
    // A second verdict: the failed notice with its error line and the newest one.
    await pressVerdict(page, "Enter");
    await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
    await expect(heldNotice(page)).toHaveCount(2);
    await expectClearOfNotices(page, back);
    await expectClearOfNotices(page, heading(page));
    // After the third it goes back to the failed one.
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

// On the desktop the stage gets its height from the layout; keys, filmstrip and progress lie inside the window.
const LONG_NAME =
  "Hero with the very long name that wraps past the width of the page into a second line";

test("one asset is one screen at 1440 × 900 and 1280 × 720: heading, stage, variants, Looks good and the progress fit without scrolling, for images (with candidates, a long note, a two-line title), a 3D model, a video and a text; the stage takes the rest", async ({
  page,
  baseURL,
}) => {
  test.slow();
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kestrel");
  const hero = await data.createImage("kestrel", "Hero");
  // A long note (two lines and "More") fits on the screen too.
  await data.addImageVersion(
    hero.id,
    "hero2.png",
    "The hero swings the axe: three more frames for the backswing, the blade brighter, the shadow softer. ".repeat(
      4,
    ),
  );
  // A run with candidates in the filmstrip.
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  const { set } = await agent.createCandidateSet("kestrel", "Hero, run 1", 3, {
    target: "kestrel/hero",
  });
  await agent.setFavorite(set.id, 1);
  await data.createImage("kestrel", "Picture");
  await data.createImage("kestrel", LONG_NAME);
  await data.createHull("kestrel", "Hull");
  await data.createFile("kestrel", "Clip", {
    path: "clip.webm",
    data: new Blob([CLIP_WEBM], { type: "video/webm" }),
  });
  await data.createFile("kestrel", "Note", {
    path: "note.txt",
    data: new Blob([Array.from({ length: 300 }, (_, i) => `Line ${i + 1}`).join("\n")], {
      type: "text/plain",
    }),
  });
  const total = 6;
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize(size);
    await page.goto("/p/kestrel/durchgang");
    for (let i = 0; i < total; i++) {
      await expect(page.getByText(`${i + 1} of ${total}`, { exact: true })).toBeVisible();
      const name = (await heading(page).textContent()) ?? "";
      const where = `${name.slice(0, 12)} at ${size.width} × ${size.height}`;
      // Only once the viewer is there does the stage have its height.
      if (name === "Hull")
        await expect(stage(page).locator("canvas")).toBeVisible({ timeout: 15_000 });
      else if (name === "Clip") await expect(stage(page).locator("video")).toBeVisible();
      else if (name === "Note")
        await expect(stage(page).getByText("Line 1", { exact: true })).toBeVisible();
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
      // The stage takes the rest: at least its minimum height (10 rem), and between the viewer (toolbar, stage, video
      // buttons) and the filmstrip there is no empty space (at most the column gap).
      if (name !== "Note") {
        const area = await box(stage(page).locator("[data-slot=stage]").first());
        expect(area.height, `${where}: stage height`).toBeGreaterThanOrEqual(160);
        const [viewer, film] = [await box(stage(page)), await box(variants(page))];
        const gap = film.y - (viewer.y + viewer.height);
        expect(gap, `${where}: the viewer ends above the variants`).toBeGreaterThanOrEqual(0);
        expect(gap, `${where}: the viewer reaches the variants`).toBeLessThanOrEqual(16);
      }
      // The stage area (`useStageFit`) does not overflow: everything in the viewer fits without it scrolling.
      expect(
        await stage(page).evaluate((element) => {
          const slot = element.parentElement?.parentElement;
          return slot ? slot.scrollHeight - slot.clientHeight : Number.NaN;
        }),
        `${where}: the stage area does not scroll`,
      ).toBeLessThanOrEqual(0);
      // Without a note and with a short name, an image's stage at 1440 × 900 is at least as tall as before ADR 0029.
      if (name === "Picture" && size.height === 900) {
        expect(Math.round((await box(stage(page))).height), where).toBeGreaterThanOrEqual(508);
      }
      await page.keyboard.press("ArrowRight");
    }
  }
});

// Addendum to ADR 0025: the pass has an end even when not every asset has a verdict.

test("a pass with skipped assets reaches the end with → and with End pass; the button names the unjudged assets of the snapshot, and afterwards New is empty", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL, ["Boom", "Click", "Zap"]);
  await page.goto("/p/kestrel/durchgang");
  await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
  const first = (await heading(page).textContent()) ?? "";
  await pressVerdict(page, "Enter");
  await expect(page.getByText("2 of 3", { exact: true })).toBeVisible();
  // Skip two: → after the last asset leads to the end.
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

  // ← leads back to the last asset, "End pass" to the end again; none of it sends anything.
  await page.keyboard.press("ArrowLeft");
  await expect(heading(page)).toHaveText(last);
  await expect(page.getByText("3 of 3", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "End pass" }).click();
  await expect(end).toBeVisible();

  const seen = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" && response.url().endsWith("/projects/kestrel/seen"),
    { timeout: 15_000 },
  );
  await markRest.click();
  expect((await seen).status()).toBe(200);

  await page.goto("/p/kestrel?state=new");
  await expect(
    page.getByRole("navigation", { name: "States" }).getByRole("link", { name: /^New/ }),
  ).toHaveText(/New\s*0/);
  await expect(page.getByRole("link", { name: /^Start pass/ })).toHaveCount(0);
});

test("a long name without spaces wraps on the desktop: main does not scroll sideways and the heading stays inside", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kestrel");
  const name = `tavern_ambience_loop_variant_${"0123456789".repeat(6)}`;
  await data.createImage("kestrel", name);
  await page.goto("/p/kestrel/durchgang");
  await expect(heading(page)).toHaveText(name);
  const main = page.locator("main");
  const overflow = await main.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const title = await box(heading(page));
  const area = await box(main);
  expect(title.x + title.width).toBeLessThanOrEqual(area.x + area.width);
});
