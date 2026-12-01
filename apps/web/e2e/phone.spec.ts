import type { Locator, Page } from "@playwright/test";
import { reportFix, seed, seedAsAgent, seedAsHuman, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import {
  box,
  emulateSafeArea,
  expectPhoneFit,
  heldNotice,
  sidewaysFindings,
  smallTargets,
} from "./helpers.ts";
import { png, type Rgba } from "./png.ts";

// The phone (F-110, ADR 0012, ADR 0015): reviewing, commenting and approving with a thumb, without zooming and without
// horizontal scrolling. Every page of the flows goes through `expectPhoneFit`: nothing sticks out over the edge, and
// every control is at least 44 px. The measurements come from the bounding boxes. The questions are on the start page
// (ADR 0029); decisions are made on the asset or set page.

/** 640 × 480 with a gradient: large enough for an image to fill the width of a phone. */
const picture = (from: Rgba, to: Rgba) =>
  new Blob(
    [
      png(640, 480, (x, y) => {
        const t = (x / 640 + y / 480) / 2;
        return from.map((value, i) => Math.round(value + ((to[i] ?? 0) - value) * t)) as Rgba;
      }),
    ],
    { type: "image/png" },
  );
const RUST: Rgba = [190, 90, 40, 255];
const TEAL: Rgba = [30, 140, 150, 255];
const NAVY: Rgba = [20, 40, 110, 255];
const SAND: Rgba = [220, 200, 150, 255];

/** A swipe, the row snapping into place and the page scrolling take seconds on the slow runner. */
const SCROLLED = { timeout: 20_000 };

/**
 * The questions of a morning: an agent reports two threads of the signed-in human (`human`) as resolved, for the gate in
 * its first version, for the anchor in a new one, and creates a candidate set without a favorite. That makes three
 * questions, most recent change first: the set, the anchor, the gate. A version that is only in review would not be a
 * question (ADR 0021). With `fixes: false` there are no threads, and the assets have no comments.
 */
async function seedMorning(page: Page, baseURL: string, { fixes = true } = {}) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  const human = await seedAsHuman(page, baseURL);
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const gate = await comfy.createFile("space-crew", "Hangar Gate", {
    path: "gate.png",
    data: picture(SAND, NAVY),
  });
  if (fixes) await reportFix(human, comfy, gate.id, 1);
  const anchor = await comfy.createFile("space-crew", "Anchor", {
    path: "anchor.png",
    data: picture(RUST, SAND),
  });
  await comfy.client.uploadVersion(
    anchor.id,
    [{ path: "anchor-v2.png", data: picture(TEAL, NAVY) }],
    { note: "more blue", provenance: { prompt: "a rusty anchor, teal patina" } },
  );
  if (fixes) await reportFix(human, comfy, anchor.id, 2, { on: 1 });
  const { set } = await comfy.createCandidateSet("space-crew", "Wing, run 1", 5);
  return { data, human, comfy, gate, anchor, set };
}

/** “Questions for you” on the start page, and a link in it by the beginning of its name. */
const questions = (page: Page) => page.getByRole("region", { name: /^Questions for you/ });
const question = (page: Page, name: string) =>
  questions(page).getByRole("link", { name: new RegExp(`^${name}`) });

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the viewport meta lets the page reach under the notch and the keyboard resize it; a double tap does not zoom", async ({
    page,
  }) => {
    await page.goto("/login");
    const meta = await page.locator('meta[name="viewport"]').getAttribute("content");
    expect(meta).toContain("width=device-width");
    // No zoom ban: whoever needs larger text may zoom.
    expect(meta).not.toMatch(/maximum-scale|user-scalable/);
    expect(meta).toContain("viewport-fit=cover");
    expect(meta).toContain("interactive-widget=resizes-content");
    // A double tap does not zoom (arrows and buttons get tapped in quick succession); pinch zoom stays allowed.
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).touchAction)).toBe(
      "manipulation",
    );
  });

  test("start: one column, the questions under the wall; a tap leads to the asset page, where Approve and a comment work with a thumb", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { data, gate } = await seedMorning(page, baseURL);

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
    await expect(questions(page).getByRole("link")).toHaveCount(3);
    await expectPhoneFit(page, "start");
    // One column: the wall, the side column below it.
    const wall = await box(page.getByRole("list", { name: "Projects" }));
    const side = await box(questions(page));
    expect(wall.y + wall.height).toBeLessThanOrEqual(side.y);
    expect(side.x + side.width).toBeLessThanOrEqual(390);

    // The question leads to the asset page; there commenting and approving are 44 px targets.
    await question(page, "Hangar Gate").tap();
    await expect(page).toHaveURL(/\/p\/space-crew\/a\/hangar-gate\?tab=comments$/);
    await expect(page.getByRole("heading", { name: "Hangar Gate", level: 1 })).toBeVisible();
    await expectPhoneFit(page, "asset page from the start");
    const approve = page
      .getByRole("group", { name: "Status of version 1" })
      .getByRole("button", { name: "Approve" });
    expect((await box(approve)).height).toBeGreaterThanOrEqual(44);
    await approve.tap();
    await expect(approve).toHaveCount(0);
    const hits = await data.search({ q: "Hangar" });
    expect(hits.map((hit) => [hit.id, hit.status])).toEqual([[gate.id, "approved"]]);

    // Back on the start page: the question is gone.
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
    await expect(questions(page).getByRole("link")).toHaveCount(2);
    await expect(question(page, "Hangar Gate")).toHaveCount(0);

    // The set: the question leads to its page.
    await question(page, "Wing, run 1").tap();
    await expect(page).toHaveURL(/\/p\/space-crew\/sets\/wing-run-1$/);
    await expect(page.getByRole("list", { name: "Candidates" }).getByRole("listitem")).toHaveCount(
      5,
    );
    await expectPhoneFit(page, "set page from the start");
  });

  test("start: text, JSON and files with very long lines fit the screen on their asset pages: they scroll inside their box, not the page", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await setupAdmin(page);
    await seed(baseURL).createProject("Ships");
    const human = await seedAsHuman(page, baseURL);
    const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
    const long = "a-very-long-unbreakable-token-that-has-no-spaces-and-keeps-going-".repeat(4);
    const files = [
      [
        "Notes",
        "notes.md",
        "text/markdown",
        `# Heading\n\n${long}\n\n\`\`\`\nconst line = "${long}";\n\`\`\`\n`,
      ],
      [
        "Config",
        "config.json",
        "application/json",
        JSON.stringify({ key: long, nested: { a: 1 } }),
      ],
      ["Engine", `${long}.wav`, "audio/wav", "RIFF x"],
    ] as const;
    for (const [name, path, type, content] of files) {
      const asset = await comfy.createFile("ships", name, {
        path,
        data: new Blob([content], { type }),
      });
      // Each file is a “Fixes your feedback” question.
      await reportFix(human, comfy, asset.id, 1);
    }

    await page.goto("/");
    await expect(questions(page).getByRole("link")).toHaveCount(3);
    await expectPhoneFit(page, "start with three questions");
    for (const [name] of files) {
      await question(page, name).tap();
      await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
      // The text loads later (file and rendering): measure once the long line is there.
      await expect(page.getByText("a-very-long-unbreakable").first()).toBeVisible();
      await expectPhoneFit(page, `asset page, ${name}`);
      await page.goBack();
      await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
    }
  });

  test("start: “With agents” lists your open thread; its asset page shows it, with a reply of 44 px", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { human, anchor } = await seedMorning(page, baseURL);
    // Your new comment on the current version puts the ball in the agent's court: the question is under “With agents”.
    await human.createComment(anchor.id, "Rust too orange, please more blue.", { version: 2 });

    await page.goto("/");
    const claude = page.getByRole("region", { name: /^With agents/ });
    const waiting = claude.getByRole("link", { name: /^Anchor/ });
    await expect(waiting).toContainText("Space Crew · Open thread");
    await expectPhoneFit(page, "start with “With agents”");
    await waiting.tap();
    await expect(page.getByRole("heading", { name: "Anchor", level: 1 })).toBeVisible();
    const thread = page
      .getByRole("region", { name: "Comments" })
      .getByRole("listitem")
      .filter({ hasText: "Rust too orange, please more blue." });
    await expect(thread).toBeVisible();
    const reply = thread.getByRole("button", { name: "Reply", exact: true });
    expect((await box(reply)).height).toBeGreaterThanOrEqual(44);
    await expectPhoneFit(page, "asset page from “With agents”");
  });

  test("points: switch the tool on, tap the image, a sheet from below takes the text, the marker has a 44 px tap area", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { data, anchor } = await seedMorning(page, baseURL, { fixes: false });
    await page.goto("/p/space-crew/a/anchor");
    const image = page.getByRole("img", { name: "Anchor", exact: true });
    await expect(image).toHaveJSProperty("naturalWidth", 640, { timeout: 15_000 });
    const stage = page.getByRole("application", { name: "Image view: Anchor" });
    await expectPhoneFit(page, "asset page");

    // The tool first: a tap without it places nothing. The hint says what to do.
    await stage.scrollIntoViewIfNeeded();
    const rect = await box(stage);
    await page.touchscreen.tap(rect.x + rect.width * 0.5, rect.y + rect.height * 0.5);
    const sheet = page.getByRole("group", { name: "New comment" });
    await expect(sheet).toBeHidden();
    const tool = page.getByRole("button", { name: "Place a point" });
    await tool.tap();
    await expect(tool).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(/Click or tap the image to place a point/)).toBeVisible();

    // A tap in the lower half of the stage: the sheet covers the bottom edge, the point stays visible above it.
    await stage.scrollIntoViewIfNeeded();
    const at = await box(stage);
    await page.touchscreen.tap(at.x + at.width * 0.4, at.y + at.height * 0.85);
    await expect(sheet).toBeVisible();
    const editor = sheet.getByRole("combobox", { name: "New comment" });
    await expect(editor).toBeFocused();
    const sheetBox = await box(sheet);
    expect(Math.round(sheetBox.y + sheetBox.height)).toBe(844);
    const draft = stage.getByRole("img", { name: /^New Point 1/ });
    await expect
      .poll(async () => {
        const dot = await draft.boundingBox();
        return dot ? sheetBox.y - (dot.y + dot.height) : -1;
      }, SCROLLED)
      .toBeGreaterThan(0);
    await expectPhoneFit(page, "pin editor sheet");

    await editor.fill("Rust too orange");
    await sheet.getByRole("button", { name: "Comment", exact: true }).tap();
    await expect(sheet).toBeHidden();
    const comments = await data.comments(anchor.id);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ body: "Rust too orange", anchor: { kind: "point" } });

    // The marker has a 44 px tap area even though the dot is smaller: all four corners of the square hit it.
    const marker = stage.getByRole("button", { name: /^Point 1: Rust too orange/ });
    await expect(marker).toBeVisible();
    // After sending, focus moves to “Write a comment” in the tab below the stage (ADR 0029) and the page scrolls there.
    // The marker in the image is what gets measured.
    await marker.scrollIntoViewIfNeeded();
    const dot = await box(marker);
    const centre = { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 };
    const hits = await page.evaluate(
      ({ x, y }) =>
        [-21, 21].flatMap((dx) =>
          [-21, 21].map(
            (dy) => !!document.elementFromPoint(x + dx, y + dy)?.closest("button[aria-pressed]"),
          ),
        ),
      centre,
    );
    expect(hits).toEqual([true, true, true, true]);
    await marker.tap();
    await expect(marker).toHaveAttribute("aria-pressed", "true");
    await expectPhoneFit(page, "asset page with a marker");
  });

  test("points: a point of an earlier version is a ghost; its card stays inside the image and its link has 44 px", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { data, anchor } = await seedMorning(page, baseURL, { fixes: false });
    // An open point on version 1, close to the right edge: on version 2 it is a ghost, and its card could stick out.
    await data.createComment(anchor.id, "Rust too orange", {
      version: 1,
      anchor: { kind: "point", x: 0.92, y: 0.4 },
    });
    await page.goto("/p/space-crew/a/anchor");
    const stage = page.getByRole("application", { name: "Image view: Anchor" });
    const ghost = stage.getByRole("button", { name: "Point 1 from v1: Rust too orange" });
    await expect(ghost).toBeVisible({ timeout: 15_000 });
    await ghost.tap();
    const card = stage.getByText("From version 1, read only.").locator("xpath=..");
    await expect(card).toBeVisible();
    const [frame, shown] = [await box(stage), await box(card)];
    expect(shown.x).toBeGreaterThanOrEqual(frame.x);
    expect(shown.x + shown.width).toBeLessThanOrEqual(frame.x + frame.width);
    await expectPhoneFit(page, "asset page with a ghost point");
  });

  test("set page: tiles with Take and Keep, Looks good and None fits at the bottom, the dialog, the single view and the notice fit", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    const { comfy, set } = await seedMorning(page, baseURL);
    await comfy.setFavorite(set.id, 2);
    await page.goto("/p/space-crew/sets/wing-run-1");
    const grid = page.getByRole("list", { name: "Candidates" });
    await expect(grid.getByRole("listitem")).toHaveCount(5);
    await expect(grid.getByText("Agent's favorite")).toBeVisible();
    await expectPhoneFit(page, "set page");

    // The bar at the bottom: Looks good and None fits are in view and large enough for a thumb.
    const bar = page.getByRole("region", { name: "Decision" });
    await expect(bar.getByText("Pick: #2")).toBeVisible();
    const pass = bar.getByRole("button", { name: /^Looks good/ });
    const none = bar.getByRole("button", { name: /^None fits/ });
    for (const button of [pass, none]) {
      const rect = await box(button);
      expect(rect.height).toBeGreaterThanOrEqual(44);
      expect(rect.y + rect.height).toBeLessThanOrEqual(844);
      expect(rect.x + rect.width).toBeLessThanOrEqual(390);
    }

    // None fits: a small dialog that fits the width.
    await none.tap();
    const dialog = page.getByRole("dialog", { name: "None fits" });
    await expect(dialog.getByRole("button", { name: "Style" })).toBeVisible();
    await expectPhoneFit(page, "none fits dialog");
    await dialog.getByRole("button", { name: "Cancel" }).tap();
    await expect(dialog).toBeHidden();

    // A tap on the tile opens the candidate; Take and Keep are 44 px buttons.
    await grid.getByRole("link", { name: /^Candidate 1/ }).tap();
    await expect(page.getByRole("heading", { name: "Candidate 1 of 5" })).toBeVisible();
    await expectPhoneFit(page, "candidate view");
    await page.getByRole("button", { name: "Keep candidate 1" }).tap();
    await expect(heldNotice(page)).toContainText("Kept: #1 · Wing, run 1");
    await expectPhoneFit(page, "candidate view with the held notice");
    await expect(heldNotice(page)).toHaveAttribute("data-state", "done", SCROLLED);
    await expectPhoneFit(page, "the notice after keeping");
    // At the bottom edge as in the pass: the filmstrip above the 56 px keys, everything in view (ADR 0029).
    const film = bar.getByRole("group", { name: "Filmstrip of the candidates" });
    for (const button of [
      bar.getByRole("button", { name: "Take candidate 1" }),
      pass,
      none,
      film.getByRole("button", { name: /^Candidate 2/ }),
    ]) {
      const rect = await box(button);
      expect(rect.height).toBeGreaterThanOrEqual(44);
      expect(rect.y + rect.height).toBeLessThanOrEqual(844);
      expect(rect.x + rect.width).toBeLessThanOrEqual(390);
    }
    await film.getByRole("button", { name: /^Candidate 2/ }).tap();
    await expect(page.getByRole("heading", { name: "Candidate 2 of 5" })).toBeVisible();
    await expectPhoneFit(page, "candidate view after the filmstrip");
    await page.getByRole("button", { name: "Back to overview" }).tap();
    await expect(grid).toBeVisible();
  });

  test("library: a list, the preview as a sheet from below, the selection as a bar at the bottom", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await seedMorning(page, baseURL);
    await page.goto("/library");
    await expect(page.locator("main [data-hit-name]")).toHaveCount(3);
    await expectPhoneFit(page, "library");
    // The filters sit in a sheet behind a button; there they are 44 px targets too, and the sheet scrolls when it is
    // taller than the screen. Esc closes it and focus returns to the button.
    await page.getByRole("button", { name: "Filters" }).tap();
    const filterSheet = page.getByRole("dialog", { name: "Filters" });
    await expect(filterSheet.getByRole("heading", { name: "Filters" })).toBeFocused();
    await expect(filterSheet.getByRole("checkbox", { name: "Trash" })).toBeAttached();
    await expectPhoneFit(page, "library filters");
    await filterSheet
      .getByRole("radiogroup", { name: "Type" })
      .getByRole("radio", { name: "Audio" })
      .tap();
    await expect(page).toHaveURL(/\/library\?type=audio$/);
    await filterSheet.getByRole("checkbox", { name: "Trash" }).scrollIntoViewIfNeeded();
    await expect(filterSheet.getByRole("checkbox", { name: "Trash" })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(filterSheet).toBeHidden();
    await expect(page.getByRole("button", { name: "Filters (1)" })).toBeFocused();
    // The chip removes the filter again; sort order and view sit next to the button.
    await page.getByRole("button", { name: "Remove filter Type: Audio" }).tap();
    await expect(page).toHaveURL(/\/library$/);
    await page.getByRole("button", { name: /^Sort by: / }).tap();
    await expect(page.getByRole("menuitemradio", { name: "Newest first" })).toBeVisible();
    await expectPhoneFit(page, "library sort menu");
    await page.keyboard.press("Escape");

    // Search by need: hits with matches, the “Nothing suitable?” brief and the grid instead of the list.
    await page.goto("/library?q=anchor+rusty");
    await expect(page.locator("main [data-hit-name]")).toHaveCount(1);
    await expect(page.getByText("Nothing suitable?")).toBeVisible();
    await expectPhoneFit(page, "library search");
    await page.goto("/library");
    await expect(page.locator("main [data-hit-name]")).toHaveCount(3);
    await expectPhoneFit(page, "library grid");
    await page.goto("/library?view=list");
    await expect(page.locator("main [data-hit-name]")).toHaveCount(3);

    // Selection: a tap on the checkbox (44 px) brings up the bottom bar, which spans the full width.
    await page.getByRole("checkbox", { name: "Select Anchor" }).check();
    const bar = page.getByRole("region", { name: "Selection" });
    await expect(bar.getByText("1 selected")).toBeVisible();
    const barBox = await box(bar);
    expect(barBox.x).toBeLessThan(1);
    expect(Math.round(barBox.width)).toBe(390);
    expect(Math.round(barBox.y + barBox.height)).toBe(844);
    await expectPhoneFit(page, "library selection");
    await bar.getByRole("button", { name: "Clear selection" }).tap();
    await expect(bar).toBeHidden();

    // Preview: a sheet from below, with 44 px buttons.
    await page.getByRole("button", { name: "Preview of Anchor" }).tap();
    const preview = page.getByRole("complementary", { name: "Preview" });
    await expect(preview.getByRole("heading", { name: "Anchor" })).toBeVisible();
    const sheet = await box(preview);
    expect(Math.round(sheet.y + sheet.height)).toBe(844);
    await expectPhoneFit(page, "library preview");
    await preview.getByRole("button", { name: "Close preview" }).tap();
    await expect(preview).toBeHidden();
  });

  test("safe areas: with a notch and a home bar the start keeps clear of them", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await seedMorning(page, baseURL);
    await emulateSafeArea(page, { top: 47, bottom: 34 });
    await page.goto("/");
    await expect(questions(page).getByRole("link")).toHaveCount(3);
    const menu = await box(page.getByRole("button", { name: "Menu", exact: true }));
    expect(menu.y).toBeGreaterThanOrEqual(47);
    expect(await sidewaysFindings(page)).toEqual([]);
  });

  test("the guard: a block wider than the screen and a button that is too small are found", async ({
    page,
    baseURL,
  }) => {
    await seedMorning(page, baseURL);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
    await expect(questions(page).getByRole("link")).toHaveCount(3);
    expect(await sidewaysFindings(page)).toEqual([]);
    expect(await smallTargets(page)).toEqual([]);

    // A 600 px wide block in the side column and a 30 px button: both must be caught.
    await page.evaluate(() => {
      const side = document.querySelector('[data-slot="start-me"]');
      const wide = document.createElement("div");
      wide.textContent = "too wide";
      wide.style.cssText = "width: 600px; height: 20px";
      const small = document.createElement("button");
      small.textContent = "tiny";
      small.style.cssText = "width: 30px; height: 30px";
      side?.append(wide, small);
    });
    expect((await sidewaysFindings(page)).join("\n")).toMatch(/too wide/);
    expect((await smallTargets(page)).join("\n")).toMatch(/tiny": 30 x 30/);
  });

  test("pass: three buttons of 56 px at the bottom edge, the variants as a strip above, “Others” opens the candidates in a sheet with Comment; first asset, sheet and end screen fit", async ({
    page,
    baseURL,
  }) => {
    test.slow();
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Kestrel");
    await data.createAudio("kestrel", "Boom");
    await data.createFile("kestrel", "Hero", { path: "hero.png", data: picture(RUST, TEAL) });
    const agent = await seedAsAgent(baseURL, "claude", "Claude");
    const { set } = await agent.createAudioCandidateSet("kestrel", "Boom, run 1", {
      target: "kestrel/boom",
    });
    await agent.setFavorite(set.id, 1);
    const inset = 34;
    await emulateSafeArea(page, { top: 47, bottom: inset });

    await page.goto("/p/kestrel/pass");
    await expect(page.getByRole("heading", { level: 1, name: "Boom" })).toBeVisible();
    const variants = page.getByRole("group", { name: "Variants" });
    await expect(variants.getByRole("button", { name: "Candidate 2" })).toBeVisible();
    await expectPhoneFit(page, "pass, first asset");
    // Without a notice there is no empty strip above the link to the project page (only the page margin).
    const header = await box(page.locator("header").first());
    const back = await box(page.getByRole("link", { name: "Kestrel", exact: true }));
    expect(back.y - (header.y + header.height)).toBeLessThanOrEqual(20);
    // No shortcuts on the phone: neither on the keys nor in a line below them (ADR 0015, ADR 0029); no shortcut help.
    await expect(page.locator("[data-slot=verdict-key] kbd").first()).toBeHidden();
    await expect(page.getByRole("button", { name: "Show keyboard shortcuts" })).toBeHidden();
    // The filmstrip is a bar of targets of at least 44 px.
    for (const cell of await variants.getByRole("button").all()) {
      expect(Math.round((await box(cell)).height)).toBeGreaterThanOrEqual(44);
    }

    // Three equally wide 56 px buttons at the bottom edge, above the home indicator; the variants above them.
    const verdict = page.getByRole("group", { name: "Verdict on Boom" });
    const buttons = await verdict.getByRole("button").all();
    expect(
      await Promise.all(buttons.map(async (button) => (await button.innerText()).trim())),
    ).toEqual(["Looks good", "Others", "None fits"]);
    const boxes = await Promise.all(buttons.map((button) => box(button)));
    for (const rect of boxes) expect(Math.round(rect.height)).toBe(56);
    expect(new Set(boxes.map((rect) => Math.round(rect.width))).size).toBe(1);
    const viewport = page.viewportSize()?.height ?? 0;
    const bottom = Math.max(...boxes.map((rect) => rect.y + rect.height));
    expect(viewport - bottom).toBeGreaterThanOrEqual(inset);
    expect(viewport - bottom).toBeLessThanOrEqual(inset + 24);
    const strip = await box(variants);
    expect(strip.y + strip.height).toBeLessThanOrEqual(Math.min(...boxes.map((rect) => rect.y)));

    // “Others”: the other candidates to take, in a sheet, with Comment below them.
    await verdict.getByRole("button", { name: "Others" }).tap();
    const sheet = page.getByRole("group", { name: "Other candidates" });
    await expect(sheet.getByRole("button", { name: "Take #2" })).toBeVisible();
    await expect(sheet.getByRole("button")).toHaveText(["Take #2", "Comment", "Cancel"]);
    await expectPhoneFit(page, "pass, Others sheet");
    await sheet.getByRole("button", { name: "Take #2" }).tap();
    await expect(heldNotice(page)).toContainText("Taken: #2");

    // The image in the large view, then Looks good: the summary.
    await expect(page.getByRole("heading", { level: 1, name: "Hero" })).toBeVisible();
    await expect(page.locator("[data-slot=pass-stage] img").first()).toBeVisible();
    // The previous asset's verdict mark left with the switch. The progress below the header is a smooth bar with the
    // tally below it.
    await expect(page.locator("[data-slot=verdict-mark]")).toHaveCount(0);
    await expectPhoneFit(page, "pass, after a verdict");
    await expect(page.locator("[data-slot=pass-progress-bar]")).toBeVisible();
    await expect(page.locator("[data-slot=pass-tally]")).toHaveText("1 repicked · 1 open");
    await page
      .getByRole("group", { name: "Verdict on Hero" })
      .getByRole("button", { name: "Looks good" })
      .tap();
    await expect(page.getByRole("heading", { level: 1, name: "2 assets judged" })).toBeVisible();
    await expectPhoneFit(page, "pass, end screen");
  });

  test("pass: a long name without spaces wraps instead of widening the page, held upright and sideways", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Kestrel");
    const name = `tavern_ambience_loop_variant_${"0123456789".repeat(6)}`;
    await data.createFile("kestrel", name, { path: "long.png", data: picture(RUST, TEAL) });

    await page.goto("/p/kestrel/pass");
    const title = page.getByRole("heading", { level: 1, name });
    await expect(title).toBeVisible();
    await expect(page.locator("[data-slot=pass-stage] img").first()).toBeVisible();
    await expectPhoneFit(page, "pass, long name");
    // Sideways the phone layout still applies (below `lg`).
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(title).toBeVisible();
    await expectPhoneFit(page, "pass, long name, sideways");
  });

  test("asset page with tags: “Remove tag” has a target of 44 px; tags and field fit", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Kestrel");
    const asset = await data.createImage("kestrel", "Hero", ["ui", "hero", "tavern-night"]);

    await page.goto(`/p/kestrel/a/${asset.slug}`);
    const tags = page.getByRole("list", { name: "Tags" });
    await expect(tags.getByRole("listitem")).toHaveCount(3);
    await expectPhoneFit(page, "asset page with tags");
    const remove = tags.getByRole("button", { name: "Remove tag hero" });
    const rect = await box(remove);
    expect(Math.round(rect.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(rect.height)).toBeGreaterThanOrEqual(44);
    await remove.tap();
    await expect(tags.getByRole("listitem")).toHaveCount(2);
  });

  test("cast: a long name without spaces wraps in the row and stays in the card, in the list and the grid, on the phone and the desktop", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Kestrel");
    // An ordinary file name as the name: 84 characters without spaces.
    const long =
      "tavern_ambience_loop_variant_02_final_mastered_for_release_candidate_with_reverb_tail";
    await data.createFile("kestrel", long, { path: "long.png", data: picture(SAND, NAVY) });
    await data.createFile("kestrel", "Short", { path: "short.png", data: picture(RUST, TEAL) });

    await page.goto("/p/kestrel?state=all");
    const row = page.locator(`main [data-cast-row="${long}"]`);
    await expect(row.getByRole("link", { name: long })).toBeVisible();
    await expectPhoneFit(page, "cast list with a long name");
    await page.goto("/p/kestrel?state=all&type=image");
    await expect(page.getByRole("radio", { name: "Grid" })).toBeChecked();
    await expect(row.getByRole("link", { name: long })).toBeAttached();
    await expectPhoneFit(page, "cast grid with a long name");

    // On the desktop: the name wraps in its column and does not overlap the hang tag next to it.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/p/kestrel?state=all");
    await expect(row.getByRole("link", { name: long })).toBeVisible();
    expect(await sidewaysFindings(page)).toEqual([]);
    const name = await box(row.getByRole("link", { name: long }));
    const tag = await box(row.locator("[data-slot=hang-tag]").first());
    expect(name.x + name.width).toBeLessThanOrEqual(tag.x);
  });

  test("library filters sheet: Tab runs around at both edges, the head with “Done” stays when the sheet scrolls", async ({
    page,
  }) => {
    await setupAdmin(page);
    await page.goto("/library");
    await page.getByRole("button", { name: "Filters" }).tap();
    const sheet = page.getByRole("dialog", { name: "Filters" });
    const heading = sheet.getByRole("heading", { name: "Filters" });
    const done = sheet.getByRole("button", { name: "Done" });
    const trash = sheet.getByRole("checkbox", { name: "Trash" });
    await expect(heading).toBeFocused();

    // Backwards from the heading to the last element, from there forwards to the first (“Done”), and back.
    await page.keyboard.press("Shift+Tab");
    await expect(trash).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(done).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(trash).toBeFocused();

    // At the bottom of the sheet (focus scrolled it there) the head is still in view at the top.
    await expect(trash).toBeInViewport();
    await expect(done).toBeInViewport();
    const head = await box(done);
    const panel = await box(page.getByRole("group", { name: "Filters", exact: true }));
    expect(head.y).toBeGreaterThanOrEqual(panel.y);
    expect(head.y).toBeLessThan(panel.y + 80);
  });
});

/**
 * The sizes phones come in: narrow (360), wide (430) and held sideways (844 × 390 and 740 × 360); 390 × 844 is the
 * middle and runs above. Sideways the phone layout still applies (below 1024 px): the drawer instead of the sidebar,
 * the bottom bar, with insets for the notches left and right.
 */
const SIZES = [
  { width: 360, height: 740 },
  { width: 430, height: 932 },
  { width: 844, height: 390 },
  { width: 740, height: 360 },
];

/**
 * Held sideways (low, up to 30rem), more than half of the screen above the sticky row of keys remains for title, tools
 * and stage (filmstrip and keys used to stick together at 166 px, leaving only 168 or 138 px).
 */
async function expectRoomAboveKeys(page: Page, key: Locator, height: number) {
  const header = await box(page.locator("header").first());
  const keyBox = await box(key);
  const room = keyBox.y - (header.y + header.height);
  expect(room).toBeGreaterThanOrEqual(height * 0.55);
}

for (const size of SIZES) {
  const where = `${size.width} × ${size.height}`;
  const low = size.height <= 480;
  test.describe(`phone, ${where}`, () => {
    test.use({ viewport: size, hasTouch: true, isMobile: true });

    test("start, asset page, library and set page: nothing sticks out, every target is 44 px, the actions are reachable", async ({
      page,
      baseURL,
    }) => {
      test.slow();
      await seedMorning(page, baseURL);
      const landscape = size.width > size.height;
      // In landscape a phone has notches at the sides and a narrow strip at the bottom.
      const side = landscape ? 47 : 0;
      if (landscape) await emulateSafeArea(page, { left: side, right: side, bottom: 21 });

      await page.goto("/");
      await expect(questions(page).getByRole("link")).toHaveCount(3);
      await expectPhoneFit(page, `start, ${where}`);
      await question(page, "Anchor").tap();
      await expect(page.getByRole("heading", { name: "Anchor", level: 1 })).toBeVisible();
      await expectPhoneFit(page, `asset page, ${where}`);
      // Approve is reachable: in view and clear of the notches.
      const approve = await box(
        page
          .getByRole("group", { name: "Status of version 2" })
          .getByRole("button", { name: "Approve" }),
      );
      expect(approve.height).toBeGreaterThanOrEqual(44);
      expect(approve.x).toBeGreaterThanOrEqual(side);
      expect(approve.x + approve.width).toBeLessThanOrEqual(size.width - side);

      await page.goto("/library");
      await expect(page.locator("main [data-hit-name]")).toHaveCount(3);
      await expectPhoneFit(page, `library, ${where}`);

      await page.goto("/p/space-crew/sets/wing-run-1");
      const grid = page.getByRole("list", { name: "Candidates" });
      await expect(grid.getByRole("listitem")).toHaveCount(5);
      await expectPhoneFit(page, `set page, ${where}`);
      // None fits is reachable: in view, even when the screen is low, and clear of the notches.
      const none = page.getByRole("region", { name: "Decision" }).getByRole("button", {
        name: /^None fits/,
      });
      const rect = await box(none);
      expect(rect.x).toBeGreaterThanOrEqual(side);
      expect(rect.x + rect.width).toBeLessThanOrEqual(size.width - side);
      expect(rect.y + rect.height).toBeLessThanOrEqual(size.height);
      await none.tap();
      const dialog = page.getByRole("dialog", { name: "None fits" });
      await expect(dialog).toBeVisible();
      await expectPhoneFit(page, `none fits dialog, ${where}`);
      // The dialog is never taller than the screen, also sideways: it scrolls inside.
      expect((await box(dialog)).y).toBeGreaterThanOrEqual(0);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();

      // The large view: filmstrip and keys stick to the bottom, in view and clear of the notches. Sideways (low) only
      // the 44 px row of keys sticks; the filmstrip follows the stage in the flow.
      await page.goto("/p/space-crew/sets/wing-run-1?c=1");
      await expect(page.getByRole("heading", { name: "Candidate 1 of 5" })).toBeVisible();
      const bar = page.getByRole("region", { name: "Decision" });
      const film = bar.getByRole("group", { name: "Filmstrip of the candidates" });
      await expect(film.getByRole("button", { name: /^Candidate 1/ })).toBeVisible();
      await expectPhoneFit(page, `candidate view, ${where}`);
      const noneFits = bar.getByRole("button", { name: /^None fits/ });
      const decisionKeys = [noneFits, bar.getByRole("button", { name: "Take candidate 1" })];
      if (low) await expectRoomAboveKeys(page, noneFits, size.height);
      // Scroll and measure again until the page has settled: on a slow runner the image and its metadata finish loading
      // after the first scroll and push the strip down.
      await expect(async () => {
        if (low) await film.evaluate((el) => el.scrollIntoView({ block: "center" }));
        for (const target of [
          film,
          film.getByRole("button", { name: /^Candidate 2/ }),
          ...decisionKeys,
        ]) {
          const rect = await box(target);
          expect(rect.x).toBeGreaterThanOrEqual(side);
          expect(rect.x + rect.width).toBeLessThanOrEqual(size.width - side);
          expect(rect.y + rect.height).toBeLessThanOrEqual(size.height);
        }
        // The keys do not cover the strip.
        const filmBox = await box(film);
        for (const key of decisionKeys) {
          const rect = await box(key);
          expect(rect.height).toBeGreaterThanOrEqual(44);
          if (low) expect(Math.round(rect.height)).toBe(44);
          expect(filmBox.y + filmBox.height).toBeLessThanOrEqual(rect.y);
        }
      }).toPass();
    });

    test("pass on the stage: nothing sticks out, the filmstrip and the three keys stay in the picture, also held sideways", async ({
      page,
      baseURL,
    }) => {
      test.slow();
      await setupAdmin(page);
      const data = seed(baseURL);
      await data.createProject("Kestrel");
      await data.createAudio("kestrel", "Boom");
      await data.createFile("kestrel", "Hero", { path: "hero.png", data: picture(RUST, TEAL) });
      const agent = await seedAsAgent(baseURL, "claude", "Claude");
      const { set } = await agent.createAudioCandidateSet("kestrel", "Boom, run 1", {
        target: "kestrel/boom",
      });
      await agent.setFavorite(set.id, 1);
      // Many candidates: the filmstrip scrolls inside instead of widening the page.
      const image = await agent.createCandidateSet("kestrel", "Hero, run 1", 6, {
        target: "kestrel/hero",
      });
      await agent.setFavorite(image.set.id, 3);
      const landscape = size.width > size.height;
      const side = landscape ? 47 : 0;
      if (landscape) await emulateSafeArea(page, { left: side, right: side, bottom: 21 });

      await page.goto("/p/kestrel/pass");
      for (const name of ["Boom", "Hero"]) {
        await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
        const strip = page.getByRole("group", { name: "Variants" });
        await expect(strip.getByRole("button").last()).toBeVisible();
        if (name === "Hero")
          await expect(page.locator("[data-slot=pass-stage] img").first()).toBeVisible();
        await expectPhoneFit(page, `pass, ${name}, ${where}`);
        const keys = await Promise.all(
          (
            await page
              .getByRole("group", { name: `Verdict on ${name}` })
              .getByRole("button")
              .all()
          ).map((button) => box(button)),
        );
        expect(keys).toHaveLength(3);
        // Sideways (low): the keys are a single row and only they stick; the strip scrolls along below the stage.
        if (low) {
          await expectRoomAboveKeys(
            page,
            page
              .getByRole("group", { name: `Verdict on ${name}` })
              .getByRole("button")
              .first(),
            size.height,
          );
          // Into the middle: at the bottom edge it would lie under the sticky row.
          await strip.evaluate((el) => el.scrollIntoView({ block: "center" }));
        }
        const stripBox = await box(strip);
        for (const rect of await Promise.all(
          (
            await page
              .getByRole("group", { name: `Verdict on ${name}` })
              .getByRole("button")
              .all()
          ).map((button) => box(button)),
        )) {
          expect(Math.round(rect.height)).toBe(low ? 44 : 56);
          expect(rect.x).toBeGreaterThanOrEqual(side);
          expect(rect.x + rect.width).toBeLessThanOrEqual(size.width - side);
          expect(rect.y + rect.height).toBeLessThanOrEqual(size.height);
          expect(stripBox.y + stripBox.height).toBeLessThanOrEqual(rect.y);
        }
        expect(stripBox.y).toBeGreaterThanOrEqual(0);
        await page
          .getByRole("group", { name: `Verdict on ${name}` })
          .getByRole("button", { name: "Looks good" })
          .tap();
      }
      await expect(page.getByRole("heading", { level: 1, name: "2 assets judged" })).toBeVisible();
    });
  });
}
