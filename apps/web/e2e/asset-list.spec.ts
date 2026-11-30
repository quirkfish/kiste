import { COMFY_PNG, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { hitRow, libraryFilters } from "./helpers.ts";

/** Zeile eines Assets in der Liste. */
const card = hitRow;

/** Zwei Projekte mit je einem Asset: ein Bild mit ComfyUI-Prompt und Tag `stil/lowpoly`, eine Notiz. */
async function seedProjects(baseURL: string) {
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createProject("Mars Base");
  await data.createImage("moon-base", "Hull", ["stil/lowpoly", "schiff"]);
  await data.createNote("mars-base", "Dome", ["wohnen"]);
  // Prompt und Thumbnail kommen aus Hintergrund-Jobs.
  await expect.poll(async () => (await data.search({ q: "spaceship" })).length).toBe(1);
  await expect
    .poll(async () => (await data.search({ project: "moon-base" }))[0]?.thumbnailSha256)
    .toBeTruthy();
}

test("asset list: create via API, see it in the project, find it in the library", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedProjects(baseURL);

  // Das Asset steht in der Besetzung seines Projekts (ADR 0025), mit geladenem Thumbnail (das Session-Cookie geht mit) und
  // ohne die Marke „Entwurf“.
  await page.goto("/p/moon-base");
  const hull = page.locator('main [data-cast-row="Hull"]');
  await expect(hull).toBeVisible();
  await expect(hull.getByText("Draft", { exact: true })).toHaveCount(0);
  const thumbnail = hull.locator("img");
  await expect(thumbnail).toHaveAttribute("loading", "lazy");
  await expect
    .poll(() => thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await expect(page.locator('main [data-cast-row="Dome"]')).toHaveCount(0); // anderes Projekt

  // In der Bibliothek mit dem Projekt: Typ, Status und Tags an der Karte.
  await page.getByRole("searchbox", { name: "Search the library in Moon Base" }).press("Enter");
  await expect(page).toHaveURL(/\/bibliothek\?project=moon-base$/);
  const inLibrary = card(page, "Hull");
  await expect(inLibrary.getByText("Image", { exact: true })).toBeVisible();
  await expect(inLibrary.getByText("Draft", { exact: true })).toBeVisible();
  await expect(inLibrary.getByText("stil/lowpoly")).toBeVisible();
  await expect(card(page, "Dome")).toBeHidden(); // anderes Projekt
  await page.goBack();
  await expect(hull).toBeVisible();

  // ⌘K bringt von der Projektseite in die Bibliothek (nicht in das Suchfeld der Projektseite); ihr Suchfeld findet es über
  // ein Wort aus dem ComfyUI-Prompt, projektübergreifend.
  await page.keyboard.press("Control+K");
  await expect(page).toHaveURL(/\/bibliothek$/);
  const search = page.getByRole("searchbox", { name: "Search text" });
  await expect(search).toBeFocused();
  await search.fill("spaceship");
  await expect(page).toHaveURL(/\/bibliothek\?q=spaceship$/);
  const found = card(page, "Hull");
  await expect(found).toBeVisible();
  await expect(found.locator("mark", { hasText: "spaceship" })).toBeVisible();
  await expect(found.getByRole("link", { name: "Moon Base" })).toHaveAttribute(
    "href",
    "/p/moon-base",
  );
  await expect(card(page, "Dome")).toBeHidden();
});

test("asset list: typing a date never searches for a half-typed year; the finished date applies without leaving the field", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedProjects(baseURL);
  const fromValues: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/search") && url.searchParams.has("from")) {
      fromValues.push(url.searchParams.get("from") ?? "");
    }
  });

  await page.goto("/bibliothek");
  await expect(card(page, "Hull")).toBeVisible();
  // Im echten Datumsfeld (en-US: Monat, Tag, Jahr) ergibt jede Ziffer des Jahres ein gültiges Datum: 0002, 0020, 0202, 2026.
  const from = (await libraryFilters(page)).getByLabel("Created from");
  await from.focus(); // beginnt beim Monat
  await page.keyboard.type("01012026");
  await expect(from).toHaveValue("2026-01-01");
  await expect(from).toBeFocused(); // nichts verlassen
  await expect(page).toHaveURL(/\/bibliothek\?from=2026-01-01$/);
  await expect(card(page, "Hull")).toBeVisible();
  // Zwischenstände haben die Suche nie erreicht, nur das fertige Datum.
  expect(fromValues).toEqual(["2026-01-01"]);
});

test("asset list: tag filter finds sub-tags, state lives in the URL", async ({ page, baseURL }) => {
  await setupAdmin(page);
  await seedProjects(baseURL);

  await page.goto("/bibliothek");
  await expect(card(page, "Hull")).toBeVisible();
  await expect(card(page, "Dome")).toBeVisible();

  // „stil“ trifft auch den Tag „stil/lowpoly“.
  await (await libraryFilters(page)).getByLabel("Tag", { exact: true }).fill("stil");
  await expect(card(page, "Dome")).toBeHidden();
  await expect(card(page, "Hull")).toBeVisible();
  await expect(page).toHaveURL(/\/bibliothek\?tag=stil$/);

  // Die Adresse ist teilbar: Neuladen zeigt dieselbe Ansicht, die Zurück-Taste die vorige.
  await page.reload();
  // Der Filter steht als Chip da, und im Popover steht sein Wert.
  await expect(page.getByRole("button", { name: "Remove filter Tag: stil" })).toBeVisible();
  await expect((await libraryFilters(page)).getByLabel("Tag", { exact: true })).toHaveValue("stil");
  await page.keyboard.press("Escape");
  await expect(card(page, "Hull")).toBeVisible();
  await expect(card(page, "Dome")).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/bibliothek$/);
  await expect(card(page, "Dome")).toBeVisible();
});

test("asset list: on a phone the filters sit in a sheet behind a button and nothing overflows", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await setupAdmin(page);
  await seedProjects(baseURL);

  await page.goto("/bibliothek?project=moon-base");
  await expect(card(page, "Hull")).toBeVisible();
  const overflows = () =>
    page.evaluate(() => document.querySelector("main")?.scrollWidth !== window.innerWidth);
  expect(await overflows()).toBe(false);

  await expect(page.getByRole("radiogroup", { name: "Type" })).toBeHidden();
  const filters = await libraryFilters(page);
  await filters
    .getByRole("radiogroup", { name: "Type" })
    .getByRole("radio", { name: "Image" })
    .click();
  await expect(page).toHaveURL(/\/bibliothek\?project=moon-base&type=image$/);
  await filters.getByRole("button", { name: "Done" }).click();
  await expect(filters).toBeHidden();
  await expect(page.getByRole("button", { name: "Filters (1)" })).toBeFocused();
  await expect(card(page, "Hull")).toBeVisible();
  expect(await overflows()).toBe(false);
});

test("asset list: a long project loads page by page while scrolling", async ({ page, baseURL }) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Big");
  // Assets ohne Version genügen: Es geht um das Blättern, nicht um den Inhalt.
  for (let i = 0; i < 60; i += 10) {
    await Promise.all(
      Array.from({ length: 10 }, (_, j) =>
        data.client.api.POST("/assets", {
          body: { project: "big", name: `Asset ${String(i + j).padStart(2, "0")}` },
        }),
      ),
    );
  }
  const searches: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/search") searches.push(request.url());
  });

  await page.goto("/bibliothek?project=big");
  const cards = page.locator("main [data-hit-id]");
  await expect(cards).toHaveCount(48); // erste Seite, nicht alle 60
  expect(searches).toHaveLength(1);
  expect(new URL(searches[0] ?? "").searchParams.get("limit")).toBe("48");

  // Ans Ende scrollen lädt die nächste Seite per Cursor.
  await page.locator("main").evaluate((main) => main.scrollTo(0, main.scrollHeight));
  await expect(cards).toHaveCount(60);
  expect(searches).toHaveLength(2);
  expect(new URL(searches[1] ?? "").searchParams.get("cursor")).toBeTruthy();
});

test("asset list: a PNG uploaded as image/png; charset=binary is an image with a thumbnail", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  // Der Uploader nennt den MIME-Typ mit Parametern; der Server speichert ihn ohne, damit alles ihn erkennt.
  const asset = await data.createFile("moon-base", "Hull", {
    path: "hull.png",
    data: new Blob([COMFY_PNG], { type: "image/png; charset=binary" }),
  });
  expect(asset.type).toBe("image");
  await expect
    .poll(async () => (await data.search({ project: "moon-base" }))[0]?.thumbnailSha256)
    .toBeTruthy();

  await page.goto("/bibliothek?project=moon-base");
  const hull = card(page, "Hull");
  await expect(hull.getByText("Image", { exact: true })).toBeVisible();
  await expect
    .poll(() => hull.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
});
