import { unwrap } from "@kiste/api";
import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, colorsIn, type Finger, touch } from "./helpers.ts";
import { png, type Rgba } from "./png.ts";

const BLACK: Rgba = [0, 0, 0, 255];
const WHITE: Rgba = [255, 255, 255, 255];

/** 32 × 32 Pixel: senkrechte Streifen, 4 Pixel breit, schwarz und weiß (harte Kanten, nichts dazwischen). */
const STRIPES = png(32, 32, (x) => (Math.floor(x / 4) % 2 === 0 ? BLACK : WHITE));
/** 2048 × 1536: so groß, dass es im Viewer eingepasst verkleinert wird; einfarbig, damit die Datei klein bleibt. */
const LARGE = png(2048, 1536, () => [40, 120, 200, 255]);
/** 64 × 64, durchsichtig bis auf ein rotes Quadrat in der Mitte. */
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

    // Ein kleines Bild ist eingepasst schon 1:1. Auf dem 2×-Bildschirm sind das 2 × 2 Geräte-Pixel je Bildpixel:
    // Ohne „pixelated“ würde der Browser die Kanten weichzeichnen.
    await expect(zoomOf(page)).toHaveText("100%");
    await expect(sprite).toHaveCSS("image-rendering", "pixelated");
    await expect(page.getByRole("button", { name: "Actual size (1:1)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect((await colorsIn(page, await box(sprite))).sort()).toEqual(["0,0,0", "255,255,255"]);

    // Auch bei krummen Zoomstufen (hier 195 %) bleiben die Kanten hart: nur Schwarz und Weiß.
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in" }).click();
    await expect(zoomOf(page)).toHaveText("195%");
    await expect(sprite).toHaveCSS("image-rendering", "pixelated");
    const zoomed = await box(sprite);
    expect(zoomed.width).toBeCloseTo(32 * 1.953125, 0);
    expect((await colorsIn(page, zoomed)).sort()).toEqual(["0,0,0", "255,255,255"]);
  });
});

// Der Server speichert den Content-Type samt Parametern; auch dann ist es ein SVG.
for (const mime of ["image/svg+xml", "image/svg+xml;charset=utf-8"]) {
  test(`image viewer: an SVG (${mime}) with an embedded script is shown as an image and the script never runs`, async ({
    page,
    baseURL,
  }) => {
    const beacon = `${baseURL}/svg-script-ran`;
    // Das Skript meldet sich beim Server und ändert den Titel seines Dokuments, falls es je als Dokument liefe.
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
    // Nur ein <img>: kein Objekt, Rahmen oder eingebettetes Markup, und es ist wirklich sichtbar gezeichnet.
    await expect(page.locator("main object, main iframe, main embed")).toHaveCount(0);
    await expect(stageOf(page, "Logo").locator("script")).toHaveCount(0);
    // Die Farben stammen aus einem Screenshot: Das Bild muss ganz zu sehen sein, sonst reichen Rahmen und Grund der Seite
    // in den Ausschnitt.
    await logo.scrollIntoViewIfNeeded();
    // Ohne die äußeren 8 px: Füllt das Bild die Höhe der Bühne, liegen seine Ecken in deren runden Ecken (#419).
    const logoBox = await box(logo);
    const inner = {
      x: logoBox.x + 8,
      y: logoBox.y + 8,
      width: logoBox.width - 16,
      height: logoBox.height - 16,
    };
    expect(await colorsIn(page, inner)).toEqual(["238,17,17"]); // das rote Rechteck des SVG
    // Das Vektorbild bleibt auch bei starkem Zoom geglättet.
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect(logo).not.toHaveCSS("image-rendering", "pixelated");

    // Dem Skript Gelegenheit geben, falls es liefe, dann prüfen: weder Anfrage noch geänderter Titel.
    await page.waitForLoadState("networkidle");
    expect(beacons).toEqual([]);
    expect(await page.title()).not.toBe("svg script ran");

    // Gegenprobe: Als eigenes Dokument geöffnet läuft dasselbe Skript, der Test misst also etwas.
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
  // Eingepasst gibt es nichts zu verkleinern. Das sieht gesperrt aus und heißt für Screenreader „nicht verfügbar“, ist aber kein `disabled`.
  await expect(zoomOut).toHaveAttribute("aria-disabled", "true");
  await expect(zoomOut).toHaveCSS("opacity", "0.5");
  expect(await zoomOut.evaluate((el) => (el as HTMLButtonElement).disabled)).toBe(false);

  // Per Tastatur einen Schritt hinein und wieder heraus: Auf dem Weg zurück erreicht „Verkleinern“ seine Grenze,
  // behält aber den Fokus (ein `disabled`-Knopf verlöre ihn).
  await zoomIn.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => zoomValue(page)).toBeGreaterThan(fitZoom);
  await expect(zoomOut).not.toHaveAttribute("aria-disabled", "true");
  await zoomOut.focus();
  await page.keyboard.press("Space");
  await expect.poll(() => zoomValue(page)).toBe(fitZoom);
  await expect(zoomOut).toHaveAttribute("aria-disabled", "true");
  await expect(zoomOut).toBeFocused();

  // Enter, Leertaste und Klick tun nichts mehr, der Fokus bleibt.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await zoomOut.click({ force: true });
  expect(await zoomValue(page)).toBe(fitZoom);
  await expect(zoomOut).toBeFocused();

  // Am anderen Ende ebenso: Mit „Vergrößern“ bis zum Anschlag, der Fokus bleibt auf dem Knopf.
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
  /** Drückt die Maus auf den Knopf (ohne loszulassen) und misst, wohin er gerückt ist; die Bewegung (80 ms) abwarten. */
  async function pressedTop(button: Locator) {
    const { x, y, width, height } = await box(button);
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.waitForTimeout(400);
    return top(button);
  }

  // Eingepasst ist „Verkleinern“ am Anschlag: Es bleibt beim Drücken, wo es ist.
  const zoomOut = page.getByRole("button", { name: "Zoom out" });
  await expect(zoomOut).toHaveAttribute("aria-disabled", "true");
  const resting = await top(zoomOut);
  expect(await pressedTop(zoomOut)).toBe(resting);
  await page.mouse.up();

  // „Vergrößern“ wirkt und gibt beim Drücken 2 px nach (`press`, ADR 0029); sonst misst der Test nichts.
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

  // Ein niedriges Fenster: Die Asset-Seite füllt sonst genau das Fenster (ADR 0029), hier ist sie höher (die Bühne hat
  // ihre Mindesthöhe).
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.goto("/p/scans/a/large");
  const stage = stageOf(page, "Large");
  await expect(imageOf(page, "Large")).toHaveJSProperty("naturalWidth", 2048);
  const fitZoom = await zoomValue(page);
  const main = page.getByRole("main");
  const scrolled = () => main.evaluate((el) => el.scrollTop);
  /** Zurück nach oben, sobald das Scrollen der Tastatur (Chrome animiert es) zur Ruhe gekommen ist. */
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
  // Die Seite ist höher als der Bildschirm: Unter dem Viewer folgt die Versionsleiste.
  expect(await main.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);

  // Rad nach unten heißt verkleinern: eingepasst nichts zu tun, also scrollt die Seite.
  const frame = await box(stage);
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(scrolled).toBeGreaterThan(0);
  expect(await zoomValue(page)).toBe(fitZoom);

  // Auch die Pfeiltaste nach unten: Der Fokus liegt im Rahmen, das Bild passt hinein, die Seite scrollt.
  await backToTop();
  await stage.focus();
  await page.keyboard.press("ArrowDown");
  await expect.poll(scrolled).toBeGreaterThan(0);

  // Hinein zoomen gehört dem Viewer: Die Seite bleibt, wo sie ist.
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

  // Eingepasst: das ganze Bild liegt im Rahmen.
  const fitZoom = await zoomValue(page);
  expect(fitZoom).toBeLessThan(100);
  const frame = await box(stage);
  const fitted = await box(large);
  expect(fitted.width).toBeLessThanOrEqual(frame.width);
  expect(fitted.height).toBeLessThanOrEqual(frame.height);

  // Mausrad: hinein; die Seite scrollt dabei nicht.
  const center = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, -300);
  await expect.poll(() => zoomValue(page)).toBeGreaterThan(fitZoom);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // Taste 1: 100 %. Ziehen verschiebt das Bild um den Weg der Maus.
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

  // Pfeiltasten verschieben ebenfalls, 0 passt wieder ein.
  await stage.press("ArrowRight");
  expect((await box(large)).x - dragged.x).toBeCloseTo(-64, 0);
  await stage.press("0");
  await expect(zoomOf(page)).toHaveText(`${fitZoom}%`);
  // Wieder genau wie zu Beginn, gemessen im Rahmen (der Fokus kann die Seite verschoben haben).
  const refitted = await box(large);
  const framed = await box(stage);
  expect(refitted).toMatchObject({ width: fitted.width, height: fitted.height });
  expect(refitted.x - framed.x).toBeCloseTo(fitted.x - frame.x, 0);
  expect(refitted.y - framed.y).toBeCloseTo(fitted.y - frame.y, 0);

  // Schachbrett: Die Lücken eines durchsichtigen Bildes zeigen hell oder dunkel.
  await page.goto("/p/scans/a/holey");
  const holey = imageOf(page, "Holey");
  await expect(holey).toHaveJSProperty("naturalWidth", 64);
  const lightest = async () =>
    Math.max(
      ...(await colorsIn(page, await box(holey)))
        .filter((color) => color !== "255,0,0")
        .flatMap((color) => color.split(",").map(Number)),
    );
  // Auf der Bühne (ADR 0029) ist das Schachbrett zuerst dunkel; der Schalter macht es hell und wieder dunkel.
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

    // Zwei Finger um die Mitte des Rahmens auseinander ziehen (80 → 240 px).
    const frame = await box(stage);
    const center = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
    const spread = (from: number, to: number) =>
      [-1, 1].map((side) => ({
        from: { x: center.x + (side * from) / 2, y: center.y },
        to: { x: center.x + (side * to) / 2, y: center.y },
      }));
    await touch(page, spread(80, 240));

    // Der Abstand verdreifachte sich: Das Bild ist etwa dreimal so groß; der Browser selbst hat nicht gezoomt.
    await expect.poll(() => zoomValue(page)).toBeGreaterThan(fitZoom * 2.5);
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);

    // Und zurück: Zusammenziehen auf den Ausgangsabstand passt wieder ein.
    await touch(page, spread(240, 60));
    await expect(zoomOf(page)).toHaveText(`${fitZoom}%`);

    // Das Handy-Layout läuft nicht über: Werkzeugleiste und Rahmen passen in die Breite.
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
    // Die Seite scrollt in <main>; die Pointer-Ereignisse des Rahmens werden mitgeschrieben.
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

    // Pinch-Bewegungen, wie echte Finger sie machen: kein gleichmäßiges Auseinander um eine feste Mitte.
    const frame = await box(stage);
    const m = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
    const at = (dx: number, dy: number) => ({ x: m.x + dx, y: m.y + dy });
    const pinches: Record<string, Finger[]> = {
      // Der Daumen bleibt fast stehen, der Zeigefinger wandert weit schräg nach oben rechts.
      "lopsided diagonal": [
        { from: at(-30, 40), to: at(-40, 60) },
        { from: at(20, -20), to: at(120, -140) },
      ],
      // Beide Finger wandern beim Spreizen nach oben (Mitte steigt um 70 px).
      "both fingers drift up": [
        { from: at(-30, 40), to: at(-110, -30) },
        { from: at(30, 60), to: at(110, -10) },
      ],
      // Vor allem senkrechte Bewegung, wenig Spreizen.
      "mostly vertical": [
        { from: at(-20, 40), to: at(-40, -100) },
        { from: at(20, 60), to: at(40, -20) },
      ],
    };
    for (const [name, fingers] of Object.entries(pinches)) {
      await touch(page, fingers);
      await expect.poll(() => zoomValue(page), { message: name }).toBeGreaterThan(fitZoom * 2);
      // Der Browser hat die Berührungen nicht abgebrochen, die Seite nicht gescrollt und nicht selbst gezoomt.
      expect(await pointerEvents(), name).toEqual([
        "pointerdown",
        "pointerdown",
        "pointerup",
        "pointerup",
      ]);
      expect(await scrolled(), name).toBe(resting);
      expect(await page.evaluate(() => window.visualViewport?.scale), name).toBe(1);
      // Wieder eingepasst für den nächsten Fall.
      await page.getByRole("button", { name: "Fit to window" }).click();
      await expect(zoomOf(page)).toHaveText(`${fitZoom}%`);
    }

    // Gegenprobe (zuletzt, weil das Wischen nachrollt): Ein Finger, der auf dem eingepassten Bild senkrecht wischt,
    // scrollt die Seite; der Browser übernimmt dann die Berührung (pointercancel). Damit misst der Test etwas,
    // und das Wischen zum Scrollen der Seite bleibt erhalten, solange das Bild in den Rahmen passt.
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
  // Die Thumbnails entstehen per Job; erst wenn thumb-1024 da ist, gibt es eine Vorschau.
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

  // Am Ende steht das Original da (2048 Pixel breit), die Vorschau (1024) ist weg.
  await expect(imageOf(page, "Large")).toHaveJSProperty("naturalWidth", 2048);
  await expect(page.locator("main img[src^='/api/v1/blobs/']")).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveCount(0);
  // Die Vorschau wurde zuerst angefordert, das Original erst danach.
  expect(requested).toEqual([preview, original]);
  await expect(viewerOf(page).getByText("2,048 × 1,536 px")).toBeVisible();
});

// ADR 0029, Abschnitt 5: Das Bild steht auf der Bühne, dunkel und neutral in beiden Themes; ihr Fokusring ist `stage-ring`
// innen am Rand (8,8:1 auf der Bühne), auch im hellen Theme, wo der Ring der Hülle zu schwach wäre.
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
    // Ein Tastendruck vorher: Der Browser zeigt den Fokus dann als `:focus-visible`.
    await page.keyboard.press("Shift");
    await stage.focus();
    await expect(stage).toHaveCSS("outline-style", "solid");
    await expect(stage).toHaveCSS("outline-color", "rgb(147, 171, 255)");
    await expect(stage).toHaveCSS("outline-width", "3px");
    await expect(stage).toHaveCSS("outline-offset", "-3px");
    // Der Ring ist wirklich gezeichnet, auch dort, wo das Bild bis an den Rand reicht: hineingezoomt füllt es die Bühne.
    for (let i = 0; i < 6; i++) await page.keyboard.press("+");
    const frame = await box(stage);
    const edge = { x: frame.x + 1, y: frame.y + frame.height / 2 - 20, width: 3, height: 40 };
    expect(await colorsIn(page, edge)).toContain("147,171,255");
    const inner = { x: frame.x + 12, y: frame.y + frame.height / 2 - 20, width: 3, height: 40 };
    expect(await colorsIn(page, inner)).not.toContain("147,171,255");
    // Ohne Fokus kein Ring.
    await page.getByRole("button", { name: "Zoom in" }).focus();
    expect(await colorsIn(page, edge)).not.toContain("147,171,255");
  });
}

// Solange Viewer oder Renditions laden, steht schon die dunkle Bühne an ihrem späteren Platz (`StageSkeleton`): Im hellen
// Theme blitzt keine helle Fläche auf, und die Seite springt nicht.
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
  // Die Seite springt nicht: Platzhalter und Bühne sind gleich breit und stehen beide im Fenster, ohne dass die Seite
  // länger wird. Die Höhe kommt aus dem Layout (#419): Die Bühne teilt sie danach mit der Werkzeugleiste darüber.
  expect(Math.round(after.width)).toBe(Math.round(before.width));
  expect(after.height).toBeLessThanOrEqual(before.height);
  expect(await overflow()).toBeLessThanOrEqual(0);
});
