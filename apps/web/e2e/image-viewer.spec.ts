import type { Locator, Page } from "@playwright/test";
import { unwrap } from "@quirkfish/kiste-api";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, colorsIn, type Finger, touch } from "./helpers.ts";
import { png, type Rgba } from "./png.ts";

const BLACK: Rgba = [0, 0, 0, 255];
const WHITE: Rgba = [255, 255, 255, 255];

/** 32 × 32 pixels: vertical stripes, 4 pixels wide, black and white (hard edges, nothing in between). */
const STRIPES = png(32, 32, (x) => (Math.floor(x / 4) % 2 === 0 ? BLACK : WHITE));
/** 2048 × 1536: large enough to be scaled down when fitted in the viewer; one color so the file stays small. */
const LARGE = png(2048, 1536, () => [40, 120, 200, 255]);
/** 64 × 64, transparent except for a red square in the middle. */
const HOLEY = png(64, 64, (x, y) =>
  x >= 24 && x < 40 && y >= 24 && y < 40 ? [255, 0, 0, 255] : [0, 0, 0, 0],
);
const blob = (data: Uint8Array<ArrayBuffer>) => new Blob([data], { type: "image/png" });

const stageOf = (page: Page, name: string) =>
  page.getByRole("application", { name: `Image view: ${name}` });
const imageOf = (page: Page, name: string) => page.getByRole("img", { name, exact: true });
const viewerOf = (page: Page) => page.getByRole("region", { name: "Image viewer" });
const zoomOf = (page: Page) => page.getByText(/^[\d,]+%$/);
const zoomValue = async (page: Page) =>
  Number.parseInt((await zoomOf(page).textContent()) ?? "", 10);

test.describe("on a high-resolution screen", () => {
  test.use({ deviceScaleFactor: 2 });

  test("image viewer: pixel art stays sharp at 1:1 and when zoomed in", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Pixels");
    await data.createFile("pixels", "Sprite", { path: "sprite.png", data: blob(STRIPES) });

    await page.goto("/p/pixels/a/sprite");
    const sprite = imageOf(page, "Sprite");
    await expect(sprite).toHaveJSProperty("naturalWidth", 32);
    await expect(viewerOf(page).getByText("32 × 32 px")).toBeVisible();

    // A small image is already 1:1 when fitted. On the 2× screen that is 2 × 2 device pixels per image pixel:
    // without "pixelated" the browser would blur the edges.
    await expect(zoomOf(page)).toHaveText("100%");
    await expect(sprite).toHaveCSS("image-rendering", "pixelated");
    await expect(page.getByRole("button", { name: "Actual size (1:1)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect((await colorsIn(page, await box(sprite))).sort()).toEqual(["0,0,0", "255,255,255"]);

    // The edges stay hard at odd zoom levels too (here 195 %): only black and white.
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in" }).click();
    await expect(zoomOf(page)).toHaveText("195%");
    await expect(sprite).toHaveCSS("image-rendering", "pixelated");
    const zoomed = await box(sprite);
    expect(zoomed.width).toBeCloseTo(32 * 1.953125, 0);
    expect((await colorsIn(page, zoomed)).sort()).toEqual(["0,0,0", "255,255,255"]);
  });
});

// The server stores the content type with its parameters; it is still an SVG then.
for (const mime of ["image/svg+xml", "image/svg+xml;charset=utf-8"]) {
  test(`image viewer: an SVG (${mime}) with an embedded script is shown as an image and the script never runs`, async ({
    page,
    baseURL,
  }) => {
    const beacon = `${baseURL}/svg-script-ran`;
    // The script calls the server and changes its document's title, should it ever run as a document.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><script>new Image().src = ${JSON.stringify(beacon)}; document.title = "svg script ran";</script><rect width="64" height="64" fill="#e11"/></svg>`;
    const beacons: string[] = [];
    page.context().on("request", (request) => {
      if (request.url() === beacon) beacons.push(request.url());
    });
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Icons");
    await data.createFile("icons", "Logo", {
      path: "logo.svg",
      data: new Blob([svg], { type: mime }),
    });

    await page.goto("/p/icons/a/logo");
    const logo = imageOf(page, "Logo");
    await expect(logo).toHaveJSProperty("naturalWidth", 64);
    await expect(logo).toHaveAttribute(
      "src",
      /\/api\/v1\/assets\/[^/]+\/versions\/1\/files\/logo\.svg$/,
    );
    // Only an <img>: no object, frame or embedded markup, and it is really drawn visibly.
    await expect(page.locator("main object, main iframe, main embed")).toHaveCount(0);
    await expect(stageOf(page, "Logo").locator("script")).toHaveCount(0);
    // The colors come from a screenshot: the image must be fully visible, otherwise the page's frame and background
    // reach into the clip.
    await logo.scrollIntoViewIfNeeded();
    // Without the outer 8 px: if the image fills the stage's height, its corners lie in the stage's rounded corners.
    const logoBox = await box(logo);
    const inner = {
      x: logoBox.x + 8,
      y: logoBox.y + 8,
      width: logoBox.width - 16,
      height: logoBox.height - 16,
    };
    expect(await colorsIn(page, inner)).toEqual(["238,17,17"]); // the SVG's red rectangle
    // The vector image stays smoothed even when zoomed in far.
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect(logo).not.toHaveCSS("image-rendering", "pixelated");

    // Give the script a chance in case it runs, then check: neither a request nor a changed title.
    await page.waitForLoadState("networkidle");
    expect(beacons).toEqual([]);
    expect(await page.title()).not.toBe("svg script ran");

    // Control: opened as a document of its own, the same script runs, so the test does measure something.
    const control = await page.context().newPage();
    await control.goto(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
    await expect.poll(() => beacons.length).toBeGreaterThan(0);
    await expect(control).toHaveTitle("svg script ran");
  });
}

test("image viewer: a zoom button that reaches its limit keeps the focus and ignores Enter, Space and clicks", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Scans");
  await data.createFile("scans", "Large", { path: "large.png", data: blob(LARGE) });

  await page.goto("/p/scans/a/large");
  await expect(imageOf(page, "Large")).toHaveJSProperty("naturalWidth", 2048);
  const fitZoom = await zoomValue(page);
  const [zoomIn, zoomOut] = [
    page.getByRole("button", { name: "Zoom in" }),
    page.getByRole("button", { name: "Zoom out" }),
  ];
  // Fitted, there is nothing to zoom out. It looks disabled and reads as "unavailable" to screen readers, but is not `disabled`.
  await expect(zoomOut).toHaveAttribute("aria-disabled", "true");
  await expect(zoomOut).toHaveCSS("opacity", "0.5");
  expect(await zoomOut.evaluate((el) => (el as HTMLButtonElement).disabled)).toBe(false);

  // One step in and back out with the keyboard: on the way back "Zoom out" reaches its limit but keeps the focus
  // (a `disabled` button would lose it).
  await zoomIn.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => zoomValue(page)).toBeGreaterThan(fitZoom);
  await expect(zoomOut).not.toHaveAttribute("aria-disabled", "true");
  await zoomOut.focus();
  await page.keyboard.press("Space");
  await expect.poll(() => zoomValue(page)).toBe(fitZoom);
  await expect(zoomOut).toHaveAttribute("aria-disabled", "true");
  await expect(zoomOut).toBeFocused();

  // Enter, Space and click do nothing any more, the focus stays.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await zoomOut.click({ force: true });
  expect(await zoomValue(page)).toBe(fitZoom);
  await expect(zoomOut).toBeFocused();

  // The same at the other end: "Zoom in" up to the limit, the focus stays on the button.
  await zoomIn.focus();
  while ((await zoomIn.getAttribute("aria-disabled")) !== "true")
    await page.keyboard.press("Enter");
  const maxZoom = await zoomValue(page);
  await expect(zoomIn).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  expect(await zoomValue(page)).toBe(maxZoom);
  await expect(zoomIn).toBeFocused();
});

test("image viewer: a zoom button at its limit does not shift when pressed, one that works does", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Scans");
  await data.createFile("scans", "Large", { path: "large.png", data: blob(LARGE) });

  await page.goto("/p/scans/a/large");
  await expect(imageOf(page, "Large")).toHaveJSProperty("naturalWidth", 2048);
  const top = async (button: Locator) => (await box(button)).y;
  /** Presses the mouse on the button (without releasing) and measures where it moved; waits for the motion (80 ms). */
  async function pressedTop(button: Locator) {
    const { x, y, width, height } = await box(button);
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.waitForTimeout(400);
    return top(button);
  }

  // Fitted, "Zoom out" is at its limit: it stays where it is when pressed.
  const zoomOut = page.getByRole("button", { name: "Zoom out" });
  await expect(zoomOut).toHaveAttribute("aria-disabled", "true");
  const resting = await top(zoomOut);
  expect(await pressedTop(zoomOut)).toBe(resting);
  await page.mouse.up();

  // "Zoom in" works and gives 2 px when pressed (`press`, ADR 0029); otherwise the test measures nothing.
  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  const restingIn = await top(zoomIn);
  expect(await pressedTop(zoomIn)).toBeCloseTo(restingIn + 2, 1);
  await page.mouse.up();
});

test("image viewer: fitted, the wheel outwards and the arrow keys scroll the page instead of the viewer", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Scans");
  await data.createFile("scans", "Large", { path: "large.png", data: blob(LARGE) });

  // A low window: otherwise the asset page fills exactly the window (ADR 0029), here it is taller (the stage has its
  // minimum height).
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.goto("/p/scans/a/large");
  const stage = stageOf(page, "Large");
  await expect(imageOf(page, "Large")).toHaveJSProperty("naturalWidth", 2048);
  const fitZoom = await zoomValue(page);
  const main = page.getByRole("main");
  const scrolled = () => main.evaluate((el) => el.scrollTop);
  /** Back to the top once the keyboard scrolling (Chrome animates it) has come to rest. */
  async function backToTop() {
    let last = -1;
    await expect
      .poll(async () => {
        const now = await scrolled();
        const still = now === last;
        last = now;
        return still;
      })
      .toBe(true);
    await main.evaluate((el) => el.scrollTo(0, 0));
    await expect.poll(scrolled).toBe(0);
  }
  // The page is taller than the screen: the version bar follows below the viewer.
  expect(await main.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);

  // Wheel down means zoom out: nothing to do when fitted, so the page scrolls.
  const frame = await box(stage);
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(scrolled).toBeGreaterThan(0);
  expect(await zoomValue(page)).toBe(fitZoom);

  // The down arrow key too: the focus is in the frame, the image fits, the page scrolls.
  await backToTop();
  await stage.focus();
  await page.keyboard.press("ArrowDown");
  await expect.poll(scrolled).toBeGreaterThan(0);

  // Zooming in belongs to the viewer: the page stays where it is.
  await backToTop();
  await page.mouse.wheel(0, -300);
  await expect.poll(() => zoomValue(page)).toBeGreaterThan(fitZoom);
  expect(await scrolled()).toBe(0);
});

test("image viewer: mouse wheel and keys zoom, dragging pans, the checkerboard switches light/dark", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Scans");
  await data.createFile("scans", "Large", { path: "large.png", data: blob(LARGE) });
  await data.createFile("scans", "Holey", { path: "holey.png", data: blob(HOLEY) });

  await page.goto("/p/scans/a/large");
  const stage = stageOf(page, "Large");
  const large = imageOf(page, "Large");
  await expect(large).toHaveJSProperty("naturalWidth", 2048);
  await expect(viewerOf(page).getByText("2,048 × 1,536 px")).toBeVisible();

  // Fitted: the whole image is inside the frame.
  const fitZoom = await zoomValue(page);
  expect(fitZoom).toBeLessThan(100);
  const frame = await box(stage);
  const fitted = await box(large);
  expect(fitted.width).toBeLessThanOrEqual(frame.width);
  expect(fitted.height).toBeLessThanOrEqual(frame.height);

  // Mouse wheel: in; the page does not scroll.
  const center = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, -300);
  await expect.poll(() => zoomValue(page)).toBeGreaterThan(fitZoom);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // Key 1: 100 %. Dragging moves the image by the mouse's path.
  await stage.press("1");
  await expect(zoomOf(page)).toHaveText("100%");
  await expect(large).toHaveCSS("image-rendering", "pixelated");
  const before = await box(large);
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x - 100, center.y - 50, { steps: 5 });
  await page.mouse.up();
  const dragged = await box(large);
  expect(dragged.x - before.x).toBeCloseTo(-100, 0);
  expect(dragged.y - before.y).toBeCloseTo(-50, 0);

  // Arrow keys move it too, 0 fits it again.
  await stage.press("ArrowRight");
  expect((await box(large)).x - dragged.x).toBeCloseTo(-64, 0);
  await stage.press("0");
  await expect(zoomOf(page)).toHaveText(`${fitZoom}%`);
  // Exactly as at the start again, measured within the frame (the focus may have scrolled the page).
  const refitted = await box(large);
  const framed = await box(stage);
  expect(refitted).toMatchObject({ width: fitted.width, height: fitted.height });
  expect(refitted.x - framed.x).toBeCloseTo(fitted.x - frame.x, 0);
  expect(refitted.y - framed.y).toBeCloseTo(fitted.y - frame.y, 0);

  // Checkerboard: the gaps of a transparent image show light or dark.
  await page.goto("/p/scans/a/holey");
  const holey = imageOf(page, "Holey");
  await expect(holey).toHaveJSProperty("naturalWidth", 64);
  const lightest = async () =>
    Math.max(
      ...(await colorsIn(page, await box(holey)))
        .filter((color) => color !== "255,0,0")
        .flatMap((color) => color.split(",").map(Number)),
    );
  // On the stage (ADR 0029) the checkerboard is dark at first; the toggle makes it light and dark again.
  await expect(stageOf(page, "Holey")).toHaveAttribute("data-checker", "dark");
  expect(await lightest()).toBeLessThan(100);
  await page.getByRole("button", { name: "Dark checkerboard" }).click();
  await expect(stageOf(page, "Holey")).toHaveAttribute("data-checker", "light");
  expect(await lightest()).toBeGreaterThan(200);
  await page.getByRole("button", { name: "Dark checkerboard" }).click();
  expect(await lightest()).toBeLessThan(100);
});

type PointerLog = { __pointerLog: string[] };

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  async function openLarge(page: Page, baseURL: string) {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Scans");
    await data.createFile("scans", "Large", { path: "large.png", data: blob(LARGE) });
    await page.goto("/p/scans/a/large");
    const stage = stageOf(page, "Large");
    await expect(imageOf(page, "Large")).toHaveJSProperty("naturalWidth", 2048);
    await stage.scrollIntoViewIfNeeded();
    return stage;
  }

  test("image viewer: pinch zooms the image, not the page", async ({ page, baseURL }) => {
    const stage = await openLarge(page, baseURL);
    const fitZoom = await zoomValue(page);
    expect(fitZoom).toBeLessThan(25);

    // Spread two fingers around the middle of the frame (80 → 240 px).
    const frame = await box(stage);
    const center = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
    const spread = (from: number, to: number) =>
      [-1, 1].map((side) => ({
        from: { x: center.x + (side * from) / 2, y: center.y },
        to: { x: center.x + (side * to) / 2, y: center.y },
      }));
    await touch(page, spread(80, 240));

    // The distance tripled: the image is about three times as large; the browser itself did not zoom.
    await expect.poll(() => zoomValue(page)).toBeGreaterThan(fitZoom * 2.5);
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);

    // And back: pinching to the starting distance fits it again.
    await touch(page, spread(240, 60));
    await expect(zoomOf(page)).toHaveText(`${fitZoom}%`);

    // The phone layout does not overflow: toolbar and frame fit the width.
    const overflows = await page.evaluate(() => {
      const main = document.querySelector("main");
      return !main || main.scrollWidth > main.clientWidth;
    });
    expect(overflows).toBe(false);
    await expect(page.getByRole("button", { name: "Dark checkerboard" })).toBeInViewport();
  });

  test("image viewer: a lopsided or drifting pinch at fit is not taken over by page scrolling", async ({
    page,
    baseURL,
  }) => {
    const stage = await openLarge(page, baseURL);
    const fitZoom = await zoomValue(page);
    // The page scrolls in <main>; the frame's pointer events are logged.
    const scrolled = () => page.evaluate(() => document.querySelector("main")?.scrollTop ?? 0);
    const pointerEvents = () =>
      page.evaluate(() => (window as unknown as PointerLog).__pointerLog.splice(0));
    await stage.evaluate((element) => {
      const log: string[] = [];
      for (const type of ["pointerdown", "pointerup", "pointercancel"]) {
        element.addEventListener(type, () => log.push(type));
      }
      Object.assign(window, { __pointerLog: log });
    });
    const scrollable = await page.evaluate(() => {
      const main = document.querySelector("main");
      return !!main && main.scrollHeight > main.clientHeight;
    });
    expect(scrollable).toBe(true);

    const resting = await scrolled();

    // Pinch movements as real fingers make them: no even spreading around a fixed middle.
    const frame = await box(stage);
    const m = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
    const at = (dx: number, dy: number) => ({ x: m.x + dx, y: m.y + dy });
    const pinches: Record<string, Finger[]> = {
      // The thumb almost stays put, the index finger travels far diagonally up and to the right.
      "lopsided diagonal": [
        { from: at(-30, 40), to: at(-40, 60) },
        { from: at(20, -20), to: at(120, -140) },
      ],
      // Both fingers drift up while spreading (the middle rises by 70 px).
      "both fingers drift up": [
        { from: at(-30, 40), to: at(-110, -30) },
        { from: at(30, 60), to: at(110, -10) },
      ],
      // Mostly vertical movement, little spreading.
      "mostly vertical": [
        { from: at(-20, 40), to: at(-40, -100) },
        { from: at(20, 60), to: at(40, -20) },
      ],
    };
    for (const [name, fingers] of Object.entries(pinches)) {
      await touch(page, fingers);
      await expect.poll(() => zoomValue(page), { message: name }).toBeGreaterThan(fitZoom * 2);
      // The browser did not cancel the touches, did not scroll the page and did not zoom itself.
      expect(await pointerEvents(), name).toEqual([
        "pointerdown",
        "pointerdown",
        "pointerup",
        "pointerup",
      ]);
      expect(await scrolled(), name).toBe(resting);
      expect(await page.evaluate(() => window.visualViewport?.scale), name).toBe(1);
      // Fitted again for the next case.
      await page.getByRole("button", { name: "Fit to window" }).click();
      await expect(zoomOf(page)).toHaveText(`${fitZoom}%`);
    }

    // Control (last, because the swipe keeps scrolling with momentum): one finger swiping vertically on the fitted image
    // scrolls the page; the browser then takes over the touch (pointercancel). So the test measures something,
    // and swiping to scroll the page keeps working as long as the image fits the frame.
    const swipe = await box(stage);
    const c = { x: swipe.x + swipe.width / 2, y: swipe.y + swipe.height / 2 };
    await touch(page, [{ from: { x: c.x, y: c.y + 80 }, to: { x: c.x, y: c.y - 80 } }]);
    await expect.poll(scrolled).toBeGreaterThan(resting);
    expect(await pointerEvents()).toContain("pointercancel");
  });
});

test("image viewer: a large PNG shows thumb-1024 first, then loads the original", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Scans");
  const asset = await data.createFile("scans", "Large", { path: "large.png", data: blob(LARGE) });
  // A job makes the thumbnails; only once thumb-1024 exists is there a preview.
  const thumbnail = async () =>
    unwrap(
      await data.client.api.GET("/assets/{id}/versions/{n}/renditions", {
        params: { path: { id: asset.id, n: 1 } },
      }),
    ).items.find((rendition) => rendition.kind === "thumb-1024");
  await expect.poll(thumbnail).toBeTruthy();
  const preview = `/api/v1/blobs/${(await thumbnail())?.sha256}`;
  const original = `/api/v1/assets/${asset.id}/versions/1/files/large.png`;

  const requested: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === preview || pathname === original) requested.push(pathname);
  });
  await page.goto("/p/scans/a/large");

  // In the end the original is shown (2048 pixels wide), the preview (1024) is gone.
  await expect(imageOf(page, "Large")).toHaveJSProperty("naturalWidth", 2048);
  await expect(page.locator("main img[src^='/api/v1/blobs/']")).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveCount(0);
  // The preview was requested first, the original only afterwards.
  expect(requested).toEqual([preview, original]);
  await expect(viewerOf(page).getByText("2,048 × 1,536 px")).toBeVisible();
});

// ADR 0029, section 5: the image stands on the stage, dark and neutral in both themes; its focus ring is `stage-ring`
// inside the edge (8.8:1 on the stage), also in the light theme, where the shell's ring would be too weak.
for (const colorScheme of ["light", "dark"] as const) {
  test(`image viewer (${colorScheme}): the image stands on the dark stage, its focus ring is the stage ring`, async ({
    page,
    baseURL,
  }) => {
    await page.emulateMedia({ colorScheme });
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Space");
    const asset = await data.createFile("space", "Holey", { path: "holey.png", data: blob(HOLEY) });
    await page.goto(`/p/space/a/${asset.slug}`);
    const stage = stageOf(page, "Holey");
    await expect(imageOf(page, "Holey")).toHaveJSProperty("naturalWidth", 64);
    await expect(stage).toHaveAttribute("data-slot", "stage");
    await expect(stage).toHaveCSS("background-color", "rgb(13, 13, 15)");
    // A key press first: the browser then shows the focus as `:focus-visible`.
    await page.keyboard.press("Shift");
    await stage.focus();
    await expect(stage).toHaveCSS("outline-style", "solid");
    await expect(stage).toHaveCSS("outline-color", "rgb(147, 171, 255)");
    await expect(stage).toHaveCSS("outline-width", "3px");
    await expect(stage).toHaveCSS("outline-offset", "-3px");
    // The ring is really drawn, also where the image reaches the edge: zoomed in, it fills the stage.
    for (let i = 0; i < 6; i++) await page.keyboard.press("+");
    const frame = await box(stage);
    const edge = { x: frame.x + 1, y: frame.y + frame.height / 2 - 20, width: 3, height: 40 };
    expect(await colorsIn(page, edge)).toContain("147,171,255");
    const inner = { x: frame.x + 12, y: frame.y + frame.height / 2 - 20, width: 3, height: 40 };
    expect(await colorsIn(page, inner)).not.toContain("147,171,255");
    // No focus, no ring.
    await page.getByRole("button", { name: "Zoom in" }).focus();
    expect(await colorsIn(page, edge)).not.toContain("147,171,255");
  });
}

// While the viewer or renditions load, the dark stage already stands in its later place (`StageSkeleton`): in the light
// theme no light area flashes up, and the page does not jump.
test("image viewer: while loading, a dark stage placeholder stands in the place of the stage", async ({
  page,
  baseURL,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space");
  const asset = await data.createFile("space", "Holey", { path: "holey.png", data: blob(HOLEY) });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/assets/*/versions/*/renditions", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/p/space/a/${asset.slug}`);
  const placeholder = page.locator("[data-slot=stage-skeleton]");
  await expect(placeholder).toBeVisible();
  await expect(placeholder).toHaveAttribute("aria-busy", "true");
  await expect(placeholder).toHaveCSS("background-color", "rgb(13, 13, 15)");
  const main = page.getByRole("main");
  const overflow = () => main.evaluate((element) => element.scrollHeight - element.clientHeight);
  const before = await box(placeholder);
  expect(await overflow()).toBeLessThanOrEqual(0);
  release();
  const stage = stageOf(page, "Holey");
  await expect(imageOf(page, "Holey")).toHaveJSProperty("naturalWidth", 64);
  await expect(placeholder).toHaveCount(0);
  const after = await box(stage);
  // The page does not jump: placeholder and stage are equally wide and both fit in the window without the page getting
  // longer. The height comes from the layout: afterwards the stage shares it with the toolbar above.
  expect(Math.round(after.width)).toBe(Math.round(before.width));
  expect(after.height).toBeLessThanOrEqual(before.height);
  expect(await overflow()).toBeLessThanOrEqual(0);
});
