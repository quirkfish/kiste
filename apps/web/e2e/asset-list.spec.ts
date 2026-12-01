import { COMFY_PNG, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { hitRow, libraryFilters } from "./helpers.ts";

/** Row of an asset in the list. */
const card = hitRow;

/** Two projects with one asset each: an image with a ComfyUI prompt and the tag `style/lowpoly`, a note. */
async function seedProjects(baseURL: string) {
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createProject("Mars Base");
  await data.createImage("moon-base", "Hull", ["style/lowpoly", "ship"]);
  await data.createNote("mars-base", "Dome", ["living"]);
  // Prompt and thumbnail come from background jobs.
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

  // The asset is in its project's cast (ADR 0025), with a loaded thumbnail (the session cookie is sent along) and
  // without the "Draft" badge.
  await page.goto("/p/moon-base");
  const hull = page.locator('main [data-cast-row="Hull"]');
  await expect(hull).toBeVisible();
  await expect(hull.getByText("Draft", { exact: true })).toHaveCount(0);
  const thumbnail = hull.locator("img");
  await expect(thumbnail).toHaveAttribute("loading", "lazy");
  await expect
    .poll(() => thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await expect(page.locator('main [data-cast-row="Dome"]')).toHaveCount(0); // other project

  // In the library with the project: type, status and tags on the card.
  await page.getByRole("searchbox", { name: "Search the library in Moon Base" }).press("Enter");
  await expect(page).toHaveURL(/\/bibliothek\?project=moon-base$/);
  const inLibrary = card(page, "Hull");
  await expect(inLibrary.getByText("Image", { exact: true })).toBeVisible();
  await expect(inLibrary.getByText("Draft", { exact: true })).toBeVisible();
  await expect(inLibrary.getByText("style/lowpoly")).toBeVisible();
  await expect(card(page, "Dome")).toBeHidden(); // other project
  await page.goBack();
  await expect(hull).toBeVisible();

  // ⌘K leads from the project page into the library (not into the project page's search field); its search field finds
  // the asset by a word from the ComfyUI prompt, across projects.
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
  // In the real date field (en-US: month, day, year) every digit of the year yields a valid date: 0002, 0020, 0202, 2026.
  const from = (await libraryFilters(page)).getByLabel("Created from");
  await from.focus(); // starts at the month
  await page.keyboard.type("01012026");
  await expect(from).toHaveValue("2026-01-01");
  await expect(from).toBeFocused(); // nothing left
  await expect(page).toHaveURL(/\/bibliothek\?from=2026-01-01$/);
  await expect(card(page, "Hull")).toBeVisible();
  // Intermediate states never reached the search, only the finished date.
  expect(fromValues).toEqual(["2026-01-01"]);
});

test("asset list: tag filter finds sub-tags, state lives in the URL", async ({ page, baseURL }) => {
  await setupAdmin(page);
  await seedProjects(baseURL);

  await page.goto("/bibliothek");
  await expect(card(page, "Hull")).toBeVisible();
  await expect(card(page, "Dome")).toBeVisible();

  // "style" also matches the tag "style/lowpoly".
  await (await libraryFilters(page)).getByLabel("Tag", { exact: true }).fill("style");
  await expect(card(page, "Dome")).toBeHidden();
  await expect(card(page, "Hull")).toBeVisible();
  await expect(page).toHaveURL(/\/bibliothek\?tag=style$/);

  // The address can be shared: reloading shows the same view, the back button the previous one.
  await page.reload();
  // The filter shows as a chip, and the popover shows its value.
  await expect(page.getByRole("button", { name: "Remove filter Tag: style" })).toBeVisible();
  await expect((await libraryFilters(page)).getByLabel("Tag", { exact: true })).toHaveValue(
    "style",
  );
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
  // Assets without a version are enough: this is about paging, not content.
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
  await expect(cards).toHaveCount(48); // first page, not all 60
  expect(searches).toHaveLength(1);
  expect(new URL(searches[0] ?? "").searchParams.get("limit")).toBe("48");

  // Scrolling to the end loads the next page by cursor.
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
  // The uploader sends the MIME type with parameters; the server stores it without, so that everything recognizes it.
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
