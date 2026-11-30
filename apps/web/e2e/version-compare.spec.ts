import { unwrap } from "@kiste/api";
import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { box, colorsIn, pixelRow, touch } from "./helpers.ts";
import { png, type Rgba } from "./png.ts";

const RED: Rgba = [200, 30, 30, 255];
const BLUE: Rgba = [30, 60, 200, 255];
/**
 * Zwei einfarbige Bilder in verschiedener Größe (gleiches Seitenverhältnis): Aus dem Pixel ist ablesbar, welche
 * Version man sieht. Groß genug, dass der Rahmen sie hoch genug zeigt, um unter dem Griff der Trennlinie zu messen.
 */
const RED_PNG = png(320, 240, () => RED);
const BLUE_PNG = png(640, 480, () => BLUE);
/** Dasselbe im Hochformat: Im breiten Rahmen bleibt neben dem Bild viel leerer Rand. */
const RED_TALL = png(240, 480, () => RED);
const BLUE_TALL = png(480, 960, () => BLUE);
const RED_SEEN = "200,30,30";
const BLUE_SEEN = "30,60,200";

type Metadata = { metadata: Record<string, unknown> };
const hasDimensions = ({ metadata }: Metadata) =>
  !!(metadata.auto as { image?: { width?: number } } | undefined)?.image?.width;

/**
 * Asset „Hull“ mit zwei Versionen: klein und rot, dann groß und blau (oder die Bilder `images`), je mit eigenem
 * Prompt und eigener Notiz.
 */
async function seedHull(
  baseURL: string,
  images: [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>] = [RED_PNG, BLUE_PNG],
) {
  const data = seed(baseURL);
  await data.createProject("Space");
  const red = await data.client.uploadBlob(new Blob([images[0]], { type: "image/png" }));
  const asset = unwrap(
    await data.client.api.POST("/assets", {
      body: {
        project: "space",
        name: "Hull",
        version: {
          files: [{ path: "hull.png", sha256: red.sha256, role: "main" }],
          note: "first, red",
          provenance: { prompt: "a red hull" },
        },
      },
    }),
  );
  await data.client.uploadVersion(
    asset.id,
    [{ path: "hull-v2.png", data: new Blob([images[1]], { type: "image/png" }) }],
    { note: "bigger and blue", provenance: { prompt: "a blue hull" } },
  );
  // Die Abmessungen lesen Hintergrund-Jobs aus, eine Version nach der anderen.
  await expect
    .poll(async () => (await data.versions(asset.id)).filter(hasDimensions).length)
    .toBe(2);
  return asset;
}

const COMPARE = "/p/space/a/hull/compare?a=1&b=2";
const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const imageOf = (scope: Page | Locator, version: number) =>
  scope.getByRole("img", { name: `Hull (version ${version})`, exact: true });
const stageOf = (page: Page) =>
  page.getByRole("application", {
    name: "Image comparison: Hull (version 1) and Hull (version 2)",
  });
const sliderOf = (page: Page) =>
  page.getByRole("slider", {
    name: "Comparison slider: version 1 on the left, version 2 on the right",
  });
const percentOf = async (slider: Locator) => Number(await slider.getAttribute("aria-valuenow"));
const overflows = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main");
    return !main || main.scrollWidth > main.clientWidth;
  });

/** Die Mitte der Trennlinie in Pixeln der Seite. */
async function center(slider: Locator) {
  const rect = await box(slider);
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/**
 * Was links und rechts der Trennlinie auf dem Bildschirm zu sehen ist (Farben aus einem echten Screenshot, auf
 * halber Höhe unterhalb des Griffs). Eine Seite ohne Platz im Bild ist leer.
 */
async function shownBesides(page: Page, slider: Locator, image: Locator) {
  const area = await box(image);
  const line = (await center(slider)).x;
  const [top, height] = [area.y + area.height * 0.6, area.height * 0.2];
  const [start, end] = [area.x + 4, area.x + area.width - 4]; // der Rand des Bildes bleibt außen vor
  const span = async (from: number, to: number) =>
    to - from > 4 ? colorsIn(page, { x: from, y: top, width: to - from, height }) : [];
  return {
    left: await span(start, Math.min(line - 12, end)),
    right: await span(Math.max(line + 12, start), end),
  };
}

/**
 * Was eine Pixelzeile im unteren Teil des Bildes (unterhalb des Griffs) zeigt: wie viele Pixel rot und wie viele
 * blau sind und wo (Pixel der Seite) das letzte rote und das erste blaue liegt. Die Linie selbst ist weder rot noch blau.
 */
async function shownAcross(page: Page, image: Locator) {
  const area = await box(image);
  const x = Math.floor(area.x);
  const row = await pixelRow(page, {
    x,
    y: Math.floor(area.y + area.height * 0.8),
    width: Math.floor(area.width),
  });
  const channels = row.map((color) => color.split(",").map(Number));
  const indexes = (match: (r: number, b: number) => boolean) =>
    channels.flatMap(([r = 0, , b = 0], i) => (match(r, b) ? [i] : []));
  const red = indexes((r, b) => r > 150 && b < 80);
  const blue = indexes((r, b) => b > 150 && r < 80);
  return {
    reds: red.length,
    redEnd: red.length > 0 ? x + (red.at(-1) ?? 0) : undefined,
    blueStart: blue.length > 0 ? x + (blue[0] ?? 0) : undefined,
  };
}

test("version compare: pick two versions, see them side by side, move the slider with the keyboard and the mouse", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedHull(baseURL);

  // Aus der Versionsliste (Reiter „Versionen“) zwei Versionen wählen, der Link führt zum Vergleich.
  await page.goto("/p/space/a/hull?tab=versions");
  const versions = region(page, "Versions");
  await versions.getByRole("checkbox", { name: "Select version 1 for comparison" }).check();
  await versions.getByRole("checkbox", { name: "Select version 2 for comparison" }).check();
  await versions.getByRole("link", { name: "Compare versions 1 and 2" }).click();
  await expect(page).toHaveURL(/\/p\/space\/a\/hull\/compare\?a=1&b=2$/);
  await expect(page.getByRole("heading", { name: "Compare versions of Hull" })).toBeVisible();

  // Nebeneinander, je mit Nummer, Notiz, Ersteller und Datum; jede Seite zeigt ihr Bild.
  const [one, two] = [region(page, "Version 1"), region(page, "Version 2")];
  await expect(one.getByText("first, red")).toBeVisible();
  await expect(two.getByText("bigger and blue")).toBeVisible();
  await expect(one.getByText("Unknown creator")).toBeVisible();
  await expect(one.locator("time")).toHaveAttribute("datetime", /^20\d\d-/);
  await expect(imageOf(one, 1)).toHaveJSProperty("naturalWidth", 320);
  await expect(imageOf(two, 2)).toHaveJSProperty("naturalWidth", 640);
  const [first, second] = [await box(one), await box(two)];
  expect(first.x).toBeLessThan(second.x);
  expect(first.y).toBeCloseTo(second.y, 0);

  // Die Tabelle nennt nur, was sich unterscheidet.
  const diff = region(page, "Differences in metadata");
  await expect(diff.getByRole("row", { name: /^Prompt/ })).toContainText("a red hull");
  await expect(diff.getByRole("row", { name: /^Prompt/ })).toContainText("a blue hull");
  await expect(diff.getByRole("row", { name: /^Dimensions/ })).toContainText("320 × 240 px");
  await expect(diff.getByRole("row", { name: /^Dimensions/ })).toContainText("640 × 480 px");
  await expect(diff.getByRole("row", { name: /^Format/ })).toHaveCount(0); // beide PNG

  // Schieberegler: beide Bilder übereinander, trotz verschiedener Größe auf derselben Anzeigegröße.
  await page.getByRole("button", { name: "Slider" }).click();
  const [red, blue] = [imageOf(stageOf(page), 1), imageOf(stageOf(page), 2)];
  await expect(red).toHaveJSProperty("naturalWidth", 320);
  await expect(blue).toHaveJSProperty("naturalWidth", 640);
  const [redBox, blueBox] = [await box(red), await box(blue)];
  expect(redBox.width).toBeCloseTo(blueBox.width, 0);
  expect(redBox.height).toBeCloseTo(blueBox.height, 0);

  const slider = sliderOf(page);
  await expect(slider).toHaveAttribute("aria-valuenow", "50");
  await expect(slider).toHaveAttribute("aria-valuemin", "0");
  await expect(slider).toHaveAttribute("aria-valuemax", "100");
  // In der Mitte: links die rote, rechts die blaue Version.
  expect(await shownBesides(page, slider, red)).toEqual({ left: [RED_SEEN], right: [BLUE_SEEN] });

  // Tastatur: Pfeile verschieben um 1 %, Pos1 und Ende an die Ränder.
  const before = (await center(slider)).x;
  await slider.focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuenow", "60");
  // Die Linie geht um ein Zehntel der Breite des Bildes weiter, nicht des Rahmens.
  expect((await center(slider)).x - before).toBeCloseTo(redBox.width * 0.1, 0);
  expect(await shownBesides(page, slider, red)).toEqual({ left: [RED_SEEN], right: [BLUE_SEEN] });
  await page.keyboard.press("End");
  await expect(slider).toHaveAttribute("aria-valuenow", "100");
  expect((await shownBesides(page, slider, red)).left).toEqual([RED_SEEN]);
  await page.keyboard.press("Home");
  await expect(slider).toHaveAttribute("aria-valuenow", "0");
  expect((await shownBesides(page, slider, red)).right).toEqual([BLUE_SEEN]);
  await page.keyboard.press("PageUp");
  await expect(slider).toHaveAttribute("aria-valuenow", "10");

  // Maus: Ziehen am Griff bis auf drei Viertel der Breite des Bildes.
  const grip = await center(slider);
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(redBox.x + redBox.width * 0.75, grip.y, { steps: 8 });
  await page.mouse.up();
  expect(await percentOf(slider)).toBeGreaterThanOrEqual(74);
  expect(await percentOf(slider)).toBeLessThanOrEqual(76);
  expect(await shownBesides(page, slider, red)).toEqual({ left: [RED_SEEN], right: [BLUE_SEEN] });
  // Zurück zur Ansicht nebeneinander.
  await page.getByRole("button", { name: "Side by side" }).click();
  await expect(sliderOf(page)).toHaveCount(0);
  await expect(imageOf(region(page, "Version 2"), 2)).toBeVisible();
});

test("version compare: on a narrow image the divider stays on the image and every step changes what is shown", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedHull(baseURL, [RED_TALL, BLUE_TALL]);

  await page.goto(COMPARE);
  await page.getByRole("button", { name: "Slider" }).click();
  const [red, blue] = [imageOf(stageOf(page), 1), imageOf(stageOf(page), 2)];
  await expect(red).toHaveJSProperty("naturalWidth", 240);
  await expect(blue).toHaveJSProperty("naturalWidth", 480);
  // Das Hochformat füllt nur einen Teil des breiten Rahmens; der Rest ist leerer Rand.
  const [image, stage] = [await box(red), await box(stageOf(page))];
  expect(image.width).toBeLessThan(stage.width / 2);
  const near = (a: number, b: number, by = 1) => expect(Math.abs(a - b)).toBeLessThanOrEqual(by);

  // Von Pos1 bis Ende in Schritten von 10 %: Die Linie liegt immer auf dem Bild, wandert mit jedem Schritt, und genau
  // an ihr wechselt das Bild von Rot (Version 1, links) zu Blau (Version 2, rechts). Es gibt keine tote Strecke.
  const slider = sliderOf(page);
  await slider.focus();
  await page.keyboard.press("Home");
  const lines: number[] = [];
  const reds: number[] = [];
  for (let step = 0; step <= 10; step++) {
    if (step > 0) await page.keyboard.press("PageUp");
    const line = (await center(slider)).x;
    const shown = await shownAcross(page, red);
    expect(line).toBeGreaterThanOrEqual(image.x - 1);
    expect(line).toBeLessThanOrEqual(image.x + image.width + 1);
    if (shown.redEnd !== undefined && shown.blueStart !== undefined) {
      expect(shown.redEnd).toBeLessThan(line);
      expect(shown.blueStart).toBeGreaterThan(line);
      expect(shown.blueStart - shown.redEnd).toBeLessThanOrEqual(8);
    }
    lines.push(line);
    reds.push(shown.reds);
  }
  near(lines[0] ?? 0, image.x);
  near(lines[10] ?? 0, image.x + image.width);
  for (let i = 1; i < lines.length; i++) {
    expect(lines[i], `step ${i}: line`).toBeGreaterThan(lines[i - 1] ?? 0);
    expect(reds[i], `step ${i}: red pixels`).toBeGreaterThan(reds[i - 1] ?? 0);
  }
  await expect(slider).toHaveAttribute("aria-valuenow", "100");

  // Auch kleine Schritte zeigen sofort Wirkung: Fünf Pfeiltasten von links bringen schon ein Stück Rot ins Bild.
  await page.keyboard.press("Home");
  expect((await shownAcross(page, red)).reds).toBe(0);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuenow", "5");
  expect((await shownAcross(page, red)).reds).toBeGreaterThan(4);

  // Die Beschriftungen sitzen an den oberen Ecken des Bildes, nicht des Rahmens.
  const label = (text: string) => stageOf(page).locator("span[aria-hidden]", { hasText: text });
  near((await box(label("Version 1"))).x, image.x + 8);
  const second = await box(label("Version 2"));
  near(second.x + second.width, image.x + image.width - 8);

  // Maus: Ziehen bis in den Rand links oder rechts neben dem Bild setzt die Linie an dessen Kante, in die Mitte des Bildes in dessen Mitte.
  const drag = async (toX: number) => {
    const grip = await center(slider);
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(toX, grip.y, { steps: 6 });
    await page.mouse.up();
  };
  await drag(image.x + image.width / 2);
  expect(Math.abs((await percentOf(slider)) - 50)).toBeLessThanOrEqual(1);
  await drag(stage.x + 12);
  await expect(slider).toHaveAttribute("aria-valuenow", "0");
  near((await center(slider)).x, image.x);
  await drag(stage.x + stage.width - 12);
  await expect(slider).toHaveAttribute("aria-valuenow", "100");
  near((await center(slider)).x, image.x + image.width);

  // Zoomt man über den Rahmen hinaus, ist die ganze Breite des Rahmens die Strecke der Linie.
  for (let i = 0; i < 8; i++) await stageOf(page).press("+");
  await expect.poll(async () => (await box(red)).width).toBeGreaterThan(stage.width);
  await slider.focus();
  await page.keyboard.press("Home");
  near((await center(slider)).x, stage.x, 3);
  await page.keyboard.press("End");
  near((await center(slider)).x, stage.x + stage.width, 3);
});

test("version compare: the address can be shared, reload and a fresh tab show the same comparison", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedHull(baseURL);

  await page.goto(COMPARE);
  await expect(region(page, "Version 1").getByText("first, red")).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/compare\?a=1&b=2$/);
  await expect(region(page, "Version 2").getByText("bigger and blue")).toBeVisible();

  // Dieselbe Adresse in einem neuen Tab (gleiche Anmeldung), die Seiten vertauscht.
  const other = await page.context().newPage();
  await other.goto("/p/space/a/hull/compare?a=2&b=1");
  await expect(other.getByRole("heading", { name: "Compare versions of Hull" })).toBeVisible();
  const [left, right] = [region(other, "Version 2"), region(other, "Version 1")];
  await expect(left.getByText("bigger and blue")).toBeVisible();
  expect((await box(left)).x).toBeLessThan((await box(right)).x);

  // Ungültige oder unvollständige Adressen: Bitte um die Auswahl bzw. Hinweis, kein Absturz.
  for (const search of ["", "?a=1", "?a=2&b=2", "?a=abc&b=2"]) {
    await other.goto(`/p/space/a/hull/compare${search}`);
    await expect(other.getByText("Choose two versions to compare")).toBeVisible();
  }
  await other.goto("/p/space/a/hull/compare?a=1&b=9");
  await expect(other.getByText("Version 9 does not exist")).toBeVisible();
  // Vom Hinweis zurück zur Detailseite.
  await other.getByRole("link", { name: "Back to Hull" }).click();
  await expect(other).toHaveURL(/\/p\/space\/a\/hull$/);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("version compare: the versions are stacked, nothing overflows, a finger moves the slider", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    await seedHull(baseURL);

    await page.goto(COMPARE);
    const [one, two] = [region(page, "Version 1"), region(page, "Version 2")];
    await expect(imageOf(one, 1)).toHaveJSProperty("naturalWidth", 320);
    await expect(imageOf(two, 2)).toHaveJSProperty("naturalWidth", 640);
    // Untereinander, in voller Breite.
    const [first, second] = [await box(one), await box(two)];
    expect(first.y + first.height).toBeLessThanOrEqual(second.y + 1);
    expect(first.x).toBeCloseTo(second.x, 0);
    expect(await overflows(page)).toBe(false);
    // Auch die Tabelle der Unterschiede passt in die Breite.
    await expect(region(page, "Differences in metadata").getByText("a blue hull")).toBeVisible();
    expect(await overflows(page)).toBe(false);

    await page.getByRole("button", { name: "Slider" }).tap();
    await expect(imageOf(stageOf(page), 2)).toHaveJSProperty("naturalWidth", 640);
    expect(await overflows(page)).toBe(false);
    const slider = sliderOf(page);
    await slider.scrollIntoViewIfNeeded();
    await expect(slider).toHaveAttribute("aria-valuenow", "50");

    // Wischen am Griff verschiebt die Trennlinie, die Seite scrollt dabei nicht.
    const scrolled = () => page.evaluate(() => document.querySelector("main")?.scrollTop ?? 0);
    const resting = await scrolled();
    const grip = await center(slider);
    await touch(page, [{ from: grip, to: { x: grip.x + 100, y: grip.y - 30 } }]);
    const moved = await percentOf(slider);
    expect(moved).toBeGreaterThan(50);
    expect(await scrolled()).toBe(resting);
    await touch(page, [{ from: await center(slider), to: { x: 10, y: grip.y } }]);
    const left = await percentOf(slider);
    expect(left).toBeLessThan(moved);

    // Ein senkrechtes Wischen am Griff scrollt dagegen die Seite (`touch-pan-y`) und lässt die Linie, wo sie ist.
    const handle = await center(slider);
    await touch(page, [{ from: handle, to: { x: handle.x, y: handle.y - 150 } }]);
    await expect.poll(scrolled).toBeGreaterThan(resting);
    expect(await percentOf(slider)).toBe(left);
  });
});
