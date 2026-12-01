import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, colorsIn, expectPhoneFit, touch } from "./helpers.ts";

/** The toggle for collision and helper shapes; it only exists when the model has such nodes. */
const SHOW_HIDDEN = "Show collision and helper shapes";
const viewerOf = (page: Page) => page.getByRole("region", { name: "3D viewer" });
const stageOf = (page: Page, name: string) =>
  page.getByRole("application", { name: `3D view: ${name}` });

/** All requests of the page (also from workers), to check at the end that none leaves the own server (N-5). */
function recordRequests(page: Page) {
  const urls: string[] = [];
  page.context().on("request", (request) => urls.push(request.url()));
  return {
    urls,
    foreign: (baseURL: string) =>
      urls.filter(
        (url) => !/^(data|blob):/.test(url) && new URL(url).origin !== new URL(baseURL).origin,
      ),
  };
}

/** Errors and three.js warnings on the console; the viewer should do without them. */
function recordConsoleProblems(page: Page) {
  const problems: string[] = [];
  page.on("console", (message) => {
    const three = message.type() === "warning" && message.text().includes("THREE");
    if (message.type() === "error" || three) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  return problems;
}

/** A screenshot of a clip. */
type Shot = () => Promise<Buffer>;

/** The screenshot, once it stops changing. */
async function stableShot(shot: Shot) {
  let last = await shot();
  await expect
    .poll(async () => {
      const next = await shot();
      const same = next.equals(last);
      last = next;
      return same;
    })
    .toBe(true);
  return last;
}

/**
 * The middle of the view (40 × 40 px). Its position is measured again before every screenshot: Playwright scrolls its
 * target into view before a click ("Rebuild view" below the view, "Wireframe" above it). A clip measured once would
 * afterwards show something other than the view depending on the page's height, e.g. the tag row above it.
 */
const centerOf =
  (page: Page, stage: Locator): Shot =>
  async () => {
    const box = await stage.boundingBox();
    if (!box) throw new Error("View not visible");
    const clip = { x: box.x + box.width / 2 - 20, y: box.y + box.height / 2 - 20 };
    return page.screenshot({ clip: { ...clip, width: 40, height: 40 } });
  };

/**
 * Does the scene draw the model? The middle of the view shows the model (the camera aims at its middle); in wireframe
 * it looks different and afterwards as before again. Without a model, toggling would change nothing.
 */
async function expectModelDrawn(page: Page, stage: Locator) {
  await expect(stage).toHaveAttribute("aria-busy", "false"); // the first frame is drawn
  const center = centerOf(page, stage);
  const solid = await stableShot(center);
  const wireframe = page.getByRole("button", { name: "Wireframe" });
  await wireframe.click();
  await expect(wireframe).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await center()).equals(solid)).toBe(false);
  await wireframe.click();
  await expect(wireframe).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await center()).equals(solid)).toBe(true);
}

test("3D viewer: box.glb shows with its triangles and size in meters, without foreign requests", async ({
  page,
  baseURL,
}) => {
  const requests = recordRequests(page);
  const problems = recordConsoleProblems(page);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const box = await data.createBox("models", "Box");
  // A background job reads polycount and bounding box from the file.
  await expect
    .poll(async () => (await data.versions(box.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12 } });

  await page.goto("/p/models/a/box");
  const viewer = viewerOf(page);
  const stage = stageOf(page, "Box");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(stage.locator("canvas")).toBeVisible();
  await expect(viewer.getByText("12 triangles")).toBeVisible();
  await expect(viewer.getByText("2 × 1 × 0.5 m")).toBeVisible();
  await expect(viewer.getByText(/uploaded .glb preview/)).toHaveCount(0);
  // Without collision or helper shapes there is nothing to show.
  await expect(page.getByRole("button", { name: SHOW_HIDDEN })).toHaveCount(0);
  await expectModelDrawn(page, stage);

  // Toolbar: toggles show their state, the lighting presets switch.
  const turntable = page.getByRole("button", { name: "Turntable (rotate automatically)" });
  await turntable.click();
  await expect(turntable).toHaveAttribute("aria-pressed", "true");
  await turntable.click();
  await page.getByRole("button", { name: "Outdoor" }).click();
  await expect(page.getByRole("button", { name: "Outdoor" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Neutral" }).click();
  await page.getByRole("button", { name: "Reset camera" }).click();
  // Keys work as soon as the view has the focus.
  await stage.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("0");

  expect(requests.urls).toContain(`${baseURL}/api/v1/assets/${box.id}/versions/1/files/box.glb`);
  expect(requests.foreign(baseURL)).toEqual([]);
  expect(problems).toEqual([]);
});

test("3D viewer: a collision-only node is hidden and left out of the numbers; the toggle shows it and hides it again", async ({
  page,
  baseURL,
}) => {
  const problems = recordConsoleProblems(page);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const drone = await data.createCollisionBox("models", "Drone");
  // Stats of the box only, the collision shape counts as hidden. Wait first: then the page always has the same height
  // (`centerOf`).
  await expect
    .poll(async () => (await data.versions(drone.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12, meshes: 1, hiddenNodes: 1 } });

  await page.goto("/p/models/a/drone");
  const viewer = viewerOf(page);
  const stage = stageOf(page, "Drone");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(viewer.getByText("12 triangles")).toBeVisible();
  await expect(viewer.getByText("2 × 1 × 0.5 m")).toBeVisible();
  const facts = page.getByRole("region", { name: "Metadata" });
  await expect(facts.getByText("Hidden (collision etc.)")).toBeVisible();
  await expectModelDrawn(page, stage);

  // Shown, the collision shape lies semi-transparent over the box: the middle looks different, afterwards as before.
  const center = centerOf(page, stage);
  const solid = await stableShot(center);
  const toggle = page.getByRole("button", { name: SHOW_HIDDEN });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await center()).equals(solid)).toBe(false);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await center()).equals(solid)).toBe(true);
  expect(problems).toEqual([]);
});

test("3D viewer: a lost WebGL context shows a notice, the model is drawn again after the restore or a rebuild", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const box = await data.createBox("models", "Box");
  // Wait for the metadata first: with it the page always has the same height instead of depending on the job's speed.
  // Then the click on "Rebuild view" scrolls the toolbar out of view and the one on "Wireframe" back in (`centerOf`).
  await expect
    .poll(async () => (await data.versions(box.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12 } });

  await page.goto("/p/models/a/box");
  const stage = stageOf(page, "Box");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expectModelDrawn(page, stage);

  /** The browser takes the WebGL context away from the canvas; `restoreContext` gives it back. */
  const loseContext = () =>
    page.locator("canvas").evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      const extension = gl?.getExtension("WEBGL_lose_context");
      if (!extension) throw new Error("WEBGL_lose_context is missing");
      Object.assign(window, { restoreContext: () => extension.restoreContext() });
      extension.loseContext();
    });
  const restoreContext = () =>
    page.evaluate(() => (window as unknown as { restoreContext: () => void }).restoreContext());
  const notice = page.getByRole("alert").filter({ hasText: "The graphics driver interrupted" });

  // When the browser gives the context back, the notice disappears and the model is visible again.
  await loseContext();
  await expect(notice).toBeVisible();
  await restoreContext();
  await expect(notice).toBeHidden();
  await expectModelDrawn(page, stage);

  // If it does not come back, "Rebuild view" builds the scene with a new context.
  await loseContext();
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Rebuild view" }).click();
  await expect(notice).toBeHidden();
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expectModelDrawn(page, stage);
});

test("3D viewer: a .gltf with an embedded buffer and texture loads from data: and blob: addresses", async ({
  page,
  baseURL,
}) => {
  const requests = recordRequests(page);
  const problems = recordConsoleProblems(page);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  await data.createEmbeddedBox("models", "Embedded");

  await page.goto("/p/models/a/embedded");
  const stage = stageOf(page, "Embedded");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  // Had the loader failed to read buffer or texture, the viewer would fall back to the file info, without a canvas.
  await expect(stage.locator("canvas")).toBeVisible();
  await expectModelDrawn(page, stage);
  expect(requests.foreign(baseURL)).toEqual([]);
  expect(problems).toEqual([]);
});

test("3D viewer: three.js loads only once a model is shown, not with the rest of the app", async ({
  page,
  baseURL,
}) => {
  const scripts: Promise<string>[] = [];
  page.on("response", (response) => {
    if (response.request().resourceType() === "script") scripts.push(response.text());
  });
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  await data.createImage("models", "Hull");
  await data.createBox("models", "Box");

  // An image: app, detail page and image viewer are loaded, three.js is not (it sets `window.__THREE__` when loading).
  await page.goto("/p/models/a/hull");
  await expect(page.getByRole("region", { name: "Image viewer" })).toBeVisible();
  const before = await Promise.all(scripts);
  expect(before.length).toBeGreaterThan(0);
  expect(before.filter((script) => script.includes("__THREE__"))).toEqual([]);
  expect(await page.evaluate(() => "__THREE__" in window)).toBe(false);

  // Navigate to the model within the app (without reloading): now the chunk with three.js is added.
  await page.getByRole("link", { name: "Models", exact: true }).first().click();
  await page.getByRole("link", { name: "Box", exact: true }).click();
  await expect(stageOf(page, "Box")).toHaveAttribute("aria-busy", "false");
  expect(await page.evaluate(() => (window as { __THREE__?: string }).__THREE__)).toMatch(/^\d+$/);
  const after = await Promise.all(scripts);
  expect(after.filter((script) => script.includes("__THREE__"))).toHaveLength(1);
});

test.describe("on a phone with touch", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("3D viewer: the toolbar with the toggle for collision shapes fits the screen, every target is 44 px", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Models");
    const drone = await data.createCollisionBox("models", "Drone");
    await expect
      .poll(async () => (await data.versions(drone.id))[0]?.metadata.auto)
      .toMatchObject({ model: { hiddenNodes: 1 } });
    await page.goto("/p/models/a/drone");
    await expect(stageOf(page, "Drone")).toHaveAttribute("aria-busy", "false");
    const toggle = page.getByRole("button", { name: SHOW_HIDDEN });
    await expect(toggle).toBeVisible();
    await expectPhoneFit(page, "3D viewer with collision shapes");
    await toggle.tap();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expectPhoneFit(page, "3D viewer with collision shapes shown");
  });

  test("3D viewer: the stage is low enough to scroll beside it; one finger on it orbits in every direction and does not scroll", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Models");
    await data.createBox("models", "Box");

    await page.goto("/p/models/a/box");
    const stage = stageOf(page, "Box");
    await expect(stage).toHaveAttribute("aria-busy", "false");
    const main = page.getByRole("main");
    const scrolled = () => main.evaluate((el) => el.scrollTop);
    expect(await main.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);

    // The stage leaves room to scroll: at most 45 % of the screen (325 px of 812), so more than half of the page stays
    // free beside it, and it is tall enough to judge the model.
    const frame = await box(stage);
    expect(frame.height).toBeLessThanOrEqual(0.45 * 812);
    expect(frame.height).toBeGreaterThanOrEqual(256);
    expect(frame.width).toBeGreaterThan(340); // it fills the width: no room at the sides, hence above and below
    await expectModelDrawn(page, stage);
    expect(await scrolled()).toBe(0);

    // Above the stage are rows of 44 px buttons: it starts low in the window, even lower on a page with the model's
    // dimensions (which the job only delivers after loading). A touch outside the window does not arrive: it hits the
    // page, not the stage, and the finger would rotate nothing. So first bring it fully into view and measure there;
    // from here on the page's position (`resting`) counts, no longer 0.
    await stage.scrollIntoViewIfNeeded();
    const resting = await scrolled();
    const shown = await box(stage);

    // A finger dragging straight up on the stage (that would scroll the page down if the stage allowed it) rotates the
    // model and does not scroll the page. Wait for a swipe's momentum to end before measuring.
    const before = await stableShot(() => page.screenshot({ clip: shown }));
    const c = { x: shown.x + shown.width / 2, y: shown.y + shown.height / 2 };
    await touch(page, [{ from: { x: c.x, y: c.y + 80 }, to: { x: c.x, y: c.y - 80 } }]);
    await expect
      .poll(async () => (await page.screenshot({ clip: shown })).equals(before))
      .toBe(false);
    await page.waitForTimeout(500);
    expect(await scrolled()).toBe(resting);
    // Horizontally too, as before.
    const tilted = await stableShot(() => page.screenshot({ clip: shown }));
    await touch(page, [{ from: { x: c.x - 80, y: c.y }, to: { x: c.x + 80, y: c.y } }]);
    await expect
      .poll(async () => (await page.screenshot({ clip: shown })).equals(tilted))
      .toBe(false);
    await page.waitForTimeout(500);
    expect(await scrolled()).toBe(resting);

    // Control: a finger beside the stage (above it, on the toolbar) scrolls the page.
    const above = { x: shown.x + 8, y: shown.y - 10 };
    await touch(page, [{ from: above, to: { x: above.x, y: above.y - 120 } }]);
    await expect.poll(scrolled).toBeGreaterThan(resting);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("3D viewer: a .blend main file shows its uploaded preview-glb; the toolbar fits the screen", async ({
    page,
    baseURL,
  }) => {
    const requests = recordRequests(page);
    const problems = recordConsoleProblems(page);
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Models");
    const { asset, previewSha256 } = await data.createBlendWithPreview("models", "Ship");
    // The .blend is only a placeholder: the background job reads polycount and dimensions from the preview. Wait first,
    // then the page always has the same height (`centerOf`) instead of depending on the job's speed.
    await expect
      .poll(async () => (await data.versions(asset.id))[0]?.metadata.auto)
      .toMatchObject({ model: { triangles: 12, source: "preview-glb" } });

    await page.goto("/p/models/a/ship");
    const viewer = viewerOf(page);
    const stage = stageOf(page, "Ship");
    await expect(stage).toHaveAttribute("aria-busy", "false");
    await expect(
      viewer.getByText("Showing the uploaded .glb preview; the main file is ship.blend."),
    ).toBeVisible();
    // Stats from the preview, with a note on the source: they describe the preview, not the .blend.
    await expect(viewer.getByText("12 triangles")).toBeVisible();
    await expect(viewer.getByText("2 × 1 × 0.5 m")).toBeVisible();
    await expect(viewer.getByText("from the preview")).toBeVisible();
    // The facts in the metadata panel also name the preview as the source instead of the .blend.
    const facts = page.getByRole("region", { name: "Metadata" });
    await expect(facts.getByText("Measured on")).toBeVisible();
    await expect(facts.getByText("preview-glb")).toBeVisible();
    expect(requests.urls).toContain(`${baseURL}/api/v1/blobs/${previewSha256}`);
    await expectModelDrawn(page, stage);

    // The toolbar wraps instead of making the page scroll sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375,
    );
    for (const name of ["Reset camera", "Wireframe", "Studio", "Outdoor", "Neutral"]) {
      const button = await page.getByRole("button", { name }).boundingBox();
      expect(button && button.x + button.width).toBeLessThanOrEqual(375);
    }

    expect(requests.foreign(baseURL)).toEqual([]);
    expect(problems).toEqual([]);
  });
});

// ADR 0029: the 3D scene stands on the stage; its focus ring (`stage-ring`, inside the edge) lies over the canvas.
test("3D viewer: on the stage, the focus ring is drawn over the canvas", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space");
  const asset = await data.createHull("space", "Hull");
  await page.goto(`/p/space/a/${asset.slug}`);
  const stage = stageOf(page, "Hull");
  await expect(stage).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
  await expect(stage).toHaveAttribute("data-slot", "stage");
  await page.keyboard.press("Shift");
  await stage.focus();
  await expect(stage).toHaveCSS("outline-style", "solid");
  const frame = await box(stage);
  const edge = { x: frame.x + 1, y: frame.y + frame.height / 2 - 20, width: 3, height: 40 };
  expect(await colorsIn(page, edge)).toContain("147,171,255");
});
