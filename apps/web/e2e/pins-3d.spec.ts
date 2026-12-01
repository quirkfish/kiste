import { AnchorSchema } from "@kiste/core/anchors";
import type { Locator, Page } from "@playwright/test";
import { BOX_GLB, seed, setupAdmin } from "./data.ts";
import { expect as baseExpect, test } from "./fixtures.ts";
import { box } from "./helpers.ts";

// Anchored comments on the 3D model (F-53, ADR 0013): placing a point with mouse, keyboard and finger, markers on the
// surface, dimmed when hidden, bringing back the saved camera. Rendering is real (WebGL); the box is `outwardBoxGlb`
// (2 m × 1 m × 0.5 m, faces outwards, one node named "Hull_Aft").

const stageOf = (page: Page, name: string) =>
  page.getByRole("application", { name: `3D view: ${name}` });
const commentsOf = (page: Page) => page.getByRole("region", { name: "Comments", exact: true });
const tool = (page: Page) => page.getByRole("button", { name: "Place a point" });

/**
 * The middle of a marker in stage pixels (from the top left). Not page pixels: the page scrolls when the editor opens,
 * and the tool hint pushes the stage down. Both rectangles are measured in one go.
 */
const onStage = (marker: Locator) =>
  marker.evaluate((element) => {
    const stage = element.closest("[role=application]")?.getBoundingClientRect();
    const at = element.getBoundingClientRect();
    if (!stage) throw new Error("Marker without a stage");
    return { x: at.x + at.width / 2 - stage.x, y: at.y + at.height / 2 - stage.y };
  });
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

/**
 * On a CI runner without a GPU, WebGL renders in software: frames, camera moves and the controls' damping (computed per
 * frame) take many times as long there. All expectations in this file therefore wait longer than the default 5 s (the
 * config stays as it is); checks that something stays still wait for frames instead of for a time (`frames`).
 */
const expect = baseExpect.configure({ timeout: 30_000 });
/** Waits for `count` more frames of the page; on a slow machine that takes longer but checks just as much. */
const frames = (page: Page, count: number) =>
  page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        let left = n;
        const tick = () => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    count,
  );

/**
 * Drags the mouse across the stage the way a human rotates the model: from the bottom left corner (neither model nor
 * marker is there) `dx` pixels to the right. The controls rotate one full turn per stage height and coast after
 * release; the arrow keys are no good for this, because every press overrides the previous one still coasting.
 */
async function drag(page: Page, stage: Locator, dx: number) {
  await stage.scrollIntoViewIfNeeded(); // a mouse outside the window drags nothing
  const frame = await box(stage);
  const start = { x: frame.x + 40, y: frame.y + frame.height - 40 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + dx, start.y, { steps: 4 });
  await page.mouse.up();
}

/** Writes the comment in the open editor and submits it. */
async function submit(page: Page, text: string) {
  const editor = commentsOf(page).getByRole("combobox", { name: "New comment" });
  await expect(editor).toBeFocused();
  await editor.fill(text);
  await commentsOf(page).getByRole("button", { name: "Comment", exact: true }).click();
  await expect(editor).toBeHidden();
}

/**
 * Opens the asset "Hull" and waits until the scene is drawn. It waits for the metadata first: with it the page always
 * has the same height instead of depending on the job's speed, and the stage stays still while clicking.
 */
async function openHull(page: Page, baseURL: string) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const asset = await data.createHull("models", "Hull");
  await expect
    .poll(async () => (await data.versions(asset.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12 } });
  await page.goto("/p/models/a/hull");
  const stage = stageOf(page, "Hull");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  return { data, asset, stage };
}

test("pins 3D: a point set with the tool keeps node, position and camera; the marker follows the camera, is dimmed behind the model, and a click brings the camera back", async ({
  page,
  baseURL,
}) => {
  // Several rotations with damping, camera moves, a reload and the turntable in one test: on a CI runner with software
  // WebGL it takes three times as long or more; the config's time limit stays as it is.
  test.setTimeout(120_000);
  const { data, asset, stage } = await openHull(page, baseURL);
  await expect(stage).toHaveAttribute("aria-keyshortcuts", /\bP\b/);

  // A click on the model places the point: the tool rests afterwards, the editor is open and names the location.
  // Measure once the tool hint is there (it pushes the stage down).
  await tool(page).click();
  await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByText("Click or tap the model to place a point", { exact: false }),
  ).toBeVisible();
  const frame = await box(stage);
  const wanted = { x: frame.width / 2 + 120, y: frame.height / 2 - 10 };
  await page.mouse.click(frame.x + wanted.x, frame.y + wanted.y);
  await expect(tool(page)).toHaveAttribute("aria-pressed", "false");
  await expect(stage.getByRole("img", { name: "New Point 1" })).toBeVisible();
  await expect(
    commentsOf(page).getByText(/\(Hull_Aft · x [−\d.]+ y [−\d.]+ z [−\d.]+ m\)\./),
  ).toBeVisible();
  await submit(page, "Hull too wide");

  // The anchor: on the box's surface, at the node Hull_Aft, with the camera of the start view (it looks at the middle).
  const anchor = (await data.comments(asset.id))[0]?.anchor;
  expect(AnchorSchema.safeParse(anchor).success).toBe(true);
  expect(anchor?.kind).toBe("surface");
  if (anchor?.kind !== "surface") return;
  expect(anchor.node).toBe("Hull_Aft");
  expect(anchor.on).toBeUndefined();
  const [x = 0, y = 0, z = 0] = anchor.position;
  expect(Math.max(Math.abs(x) / 1, Math.abs(y) / 0.5, Math.abs(z) / 0.25)).toBeCloseTo(1, 3);
  expect(anchor.normal?.map(Math.abs).sort().reverse()[0]).toBeCloseTo(1, 3);
  expect(anchor.camera.fov).toBe(45);
  for (const v of anchor.camera.target) expect(Math.abs(v)).toBeLessThan(1e-3);

  // The marker stands where the click was, and the panel names node and meters in mono and "Camera saved".
  const marker = stage.getByRole("button", { name: "Point 1: Hull too wide" });
  const spot = marker.locator("xpath=..");
  await expect(spot).toHaveAttribute("data-view", "front");
  const placed = await onStage(marker);
  expect(distance(placed, wanted)).toBeLessThan(3);
  const thread = commentsOf(page).getByRole("listitem").filter({ hasText: "Hull too wide" });
  const where = thread.getByText(/^Hull_Aft · x [−\d.]+ y [−\d.]+ z [−\d.]+ m$/);
  await expect(where).toBeVisible();
  await expect(where).toHaveCSS("font-family", /JetBrains Mono/);
  await expect(thread.getByText("Camera saved")).toBeVisible();
  await expect(thread.locator("[data-slot=pin-snippet]")).toHaveCount(0);

  // When the human rotates the model, the marker moves along.
  await drag(page, stage, 80);
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeGreaterThan(20);
  // A click on the marker moves the camera to the saved view: the marker is back where it was placed.
  await marker.click();
  await expect(thread).toBeFocused();
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeLessThan(2);

  // On the back (half a turn: half the stage height) the model hides the point: dimmed but usable; a click on it brings
  // the camera back, and it is visible again.
  await drag(page, stage, Math.round(frame.height / 2));
  await expect(spot).toHaveAttribute("data-view", "behind");
  await expect(spot).toHaveCSS("opacity", "0.4");
  await marker.click();
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeLessThan(2);
  await expect(spot).toHaveAttribute("data-view", "front");

  // After reloading, the marker is in its place in the start view again; the thread brings back the anchor's camera.
  await page.reload();
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(marker).toBeVisible();
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeLessThan(3);
  await drag(page, stage, 80);
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeGreaterThan(20);
  await commentsOf(page)
    .getByRole("listitem")
    .filter({ hasText: "Hull too wide" })
    .getByRole("button", { name: "Show Point 1 on the model" })
    .click();
  await expect(marker).toBeFocused();
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeLessThan(2);

  // With the turntable running, the camera still moves to the saved view and stays there: it rests while the point is selected.
  await stage.focus();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Turntable (rotate automatically)" }).click();
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeGreaterThan(10);
  await marker.click({ force: true }); // it is still moving: do not wait for it to rest
  await expect.poll(async () => distance(await onStage(marker), placed)).toBeLessThan(2);
  await frames(page, 30); // it rests now: the camera does not keep turning
  expect(distance(await onStage(marker), placed)).toBeLessThan(2);
});

test("pins 3D: setting a point works with the keyboard alone; Esc cancels, a miss keeps the tool, markers are reachable with Tab", async ({
  page,
  baseURL,
}) => {
  const { data, asset, stage } = await openHull(page, baseURL);

  // Esc cancels; without the tool the arrows rotate the model again.
  await stage.focus();
  await page.keyboard.press("p");
  await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByText("Click or tap the model to place a point", { exact: false }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tool(page)).toHaveAttribute("aria-pressed", "false");

  // The crosshair starts in the middle (where the model is) and announces what it aims at.
  await page.keyboard.press("p");
  await expect(page.getByText(/^Crosshair at Hull_Aft · x /)).toBeAttached();
  // Far to the right, beside the model: Enter places nothing, the tool stays.
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect(page.getByText("Crosshair beside the model")).toBeAttached();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Nothing hit: aim at the model.")).toBeVisible();
  await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
  // Back onto the model and place.
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowLeft");
  await expect(page.getByText(/^Crosshair at Hull_Aft · x /)).toBeAttached();
  await page.keyboard.press("Enter");
  await expect(stage.getByRole("img", { name: "New Point 1" })).toBeVisible();
  await submit(page, "Placed with the keyboard");

  const anchor = (await data.comments(asset.id))[0]?.anchor;
  expect(AnchorSchema.safeParse(anchor).success).toBe(true);
  expect(anchor?.kind === "surface" && anchor.node).toBe("Hull_Aft");

  // The marker is reachable with Tab and selectable with the keyboard; the thread gets the focus.
  const marker = stage.getByRole("button", { name: "Point 1: Placed with the keyboard" });
  await stage.focus();
  await page.keyboard.press("Tab");
  await expect(marker).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    commentsOf(page).getByRole("listitem").filter({ hasText: "Placed with the keyboard" }),
  ).toBeFocused();
});

test("pins 3D: a .blend shows its preview and its anchor names it (on: preview-glb)", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Models");
  const { asset } = await data.createBlendWithPreview("models", "Ship");
  await expect
    .poll(async () => (await data.versions(asset.id))[0]?.metadata.auto)
    .toMatchObject({ model: { triangles: 12, source: "preview-glb" } });

  await page.goto("/p/models/a/ship");
  const stage = stageOf(page, "Ship");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await tool(page).click();
  // The middle of the stage can be below the window's edge; a mouse click there hits nothing.
  await stage.scrollIntoViewIfNeeded();
  const frame = await box(stage);
  await page.mouse.click(frame.x + frame.width / 2, frame.y + frame.height / 2);
  await submit(page, "On the preview");

  const anchor = (await data.comments(asset.id))[0]?.anchor;
  expect(AnchorSchema.safeParse(anchor).success).toBe(true);
  expect(anchor?.kind).toBe("surface");
  expect(anchor?.on).toBe("preview-glb");
  await expect(stage.getByRole("button", { name: "Point 1: On the preview" })).toBeVisible();
});

test("pins 3D: points of an earlier version do not show on the new one (no ghosts); on the version itself they do", async ({
  page,
  baseURL,
}) => {
  const { data, asset, stage } = await openHull(page, baseURL);
  await data.createComment(asset.id, "Old point", {
    anchor: {
      kind: "surface",
      position: [1, 0, 0],
      normal: [1, 0, 0],
      node: "Hull_Aft",
      camera: { position: [3, 2, 4], target: [0, 0, 0], fov: 45 },
    },
  });
  await data.client.uploadVersion(
    asset.id,
    [{ path: "hull.glb", data: new Blob([BOX_GLB], { type: "model/gltf-binary" }) }],
    { note: "second take" },
  );

  await page.goto("/p/models/a/hull?tab=comments");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(commentsOf(page).getByText(/open on other versions|other version/)).toBeVisible();
  await expect(stage.getByRole("button", { name: /^Point/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Points from earlier versions" })).toHaveCount(0);

  await page.goto("/p/models/a/hull?v=1");
  await expect(stage).toHaveAttribute("aria-busy", "false");
  await expect(stage.getByRole("button", { name: "Point 1: Old point" })).toBeVisible();
});

test.describe("on a phone with touch", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("pins 3D: a tap on the tool and a tap on the model set a point, a tap beside the model sets none", async ({
    page,
    baseURL,
  }) => {
    const { data, asset, stage } = await openHull(page, baseURL);
    await tool(page).tap();
    await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
    // Only measure now: the tool hint pushes the stage down.
    await expect(
      page.getByText("Click or tap the model to place a point", { exact: false }),
    ).toBeVisible();
    await stage.scrollIntoViewIfNeeded();
    const frame = await box(stage);
    // A tap beside the model (in the stage's corner) places nothing; the tool stays.
    await page.touchscreen.tap(frame.x + 16, frame.y + 16);
    await expect(page.getByText("Nothing hit: aim at the model.")).toBeVisible();
    await expect(tool(page)).toHaveAttribute("aria-pressed", "true");
    // A tap on the model places the point.
    const at = await box(stage);
    await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
    await expect(tool(page)).toHaveAttribute("aria-pressed", "false");

    // The editor is open, in the visible area and has the focus.
    const editor = commentsOf(page).getByRole("combobox", { name: "New comment" });
    await expect(editor).toBeFocused();
    await expect(editor).toBeInViewport();
    await editor.fill("Placed with a finger");
    await commentsOf(page).getByRole("button", { name: "Comment", exact: true }).tap();
    await expect(
      stage.getByRole("button", { name: "Point 1: Placed with a finger" }),
    ).toBeAttached();
    const anchor = (await data.comments(asset.id))[0]?.anchor;
    expect(anchor?.kind).toBe("surface");
    expect(
      await page.evaluate(() => {
        const main = document.querySelector("main");
        return !main || main.scrollWidth > main.clientWidth;
      }),
    ).toBe(false);
  });
});
