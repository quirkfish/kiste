import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { apiAs } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { castRowMenu, expectPhoneFit, sidewaysFindings } from "./helpers.ts";

// Rows and grid of the cast (ADR 0029, section 6): one action per row, on pointer or focus (always on the phone), a
// "…" menu for the rare ones, the grid for image, 3D and video, "Start pass · n" sticks to the bottom.

/** "Kestrel" without sync: Sketch has been seen (inventory), then `fresh` arrive as new images. */
async function project(page: Page, baseURL: string, fresh: string[] = ["Boom"]) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kestrel");
  await data.createNote("kestrel", "Sketch");
  const seen = await apiAs(page.context(), "PUT", "/api/v1/projects/kestrel/seen", {
    until: new Date().toISOString(),
  });
  expect(seen.status()).toBe(200);
  await new Promise((resolve) => setTimeout(resolve, 20));
  for (const name of fresh) await data.createImage("kestrel", name);
  return data;
}

const rows = (page: Page) => page.locator("main [data-cast-row]");
const row = (page: Page, name: string) => page.locator(`main [data-cast-row="${name}"]`);
const actionsOf = (page: Page, name: string) => row(page, name).locator("[data-slot=row-actions]");
const layout = (page: Page) => page.getByRole("radiogroup", { name: "View" });

test("row actions appear on pointer or focus, Tab reaches them; in states other than “New” no verdicts on the row", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL);
  await page.goto("/p/kestrel?state=all");
  await expect(rows(page)).toHaveCount(2);
  await page.mouse.move(0, 0);
  await expect(actionsOf(page, "Boom")).toHaveCSS("opacity", "0");

  // Tab from the name: Looks good, None fits, the menu; while the focus is in the row, they are shown.
  await row(page, "Boom").getByRole("link", { name: "Boom" }).focus();
  await page.keyboard.press("Tab");
  await expect(row(page, "Boom").getByRole("button", { name: "Looks good" })).toBeFocused();
  await expect(actionsOf(page, "Boom")).toHaveCSS("opacity", "1");
  await page.keyboard.press("Tab");
  await expect(row(page, "Boom").getByRole("button", { name: "None fits …" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "More for Boom" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Comment",
    "Needed for …",
  ]);
  await expect(page.getByRole("menu").getByRole("menuitemcheckbox")).toHaveText(["History"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "More for Boom" })).toBeFocused();

  // Inventory: no verdicts on the row, the menu without Comment; the verdicts are in the expanded row.
  await expect(row(page, "Sketch").getByRole("group")).toHaveCount(0);
  await expect(row(page, "Sketch").getByRole("button", { name: "Looks good" })).toHaveCount(0);
  await row(page, "Sketch").hover();
  await expect(actionsOf(page, "Sketch")).toHaveCSS("opacity", "1");
  await page.getByRole("button", { name: "More for Sketch" }).click();
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Needed for …"]);
  await page.keyboard.press("Escape");
  await castRowMenu(page, "Sketch", "History");
  const details = page.getByRole("region", { name: "History of Sketch" });
  await expect(details.getByRole("group", { name: "Verdict on Sketch" })).toBeVisible();
  // Expanded, the actions stay visible, even without pointer and focus.
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(actionsOf(page, "Boom")).toHaveCSS("opacity", "0");
  await expect(actionsOf(page, "Sketch")).toHaveCSS("opacity", "1");
});

test("grid: default for images, a card opens the page, the same entries as the list, the choice stays after reloading", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL, ["One", "Two", "Three"]);
  await page.goto("/p/kestrel?state=new&type=image");
  await expect(layout(page).getByRole("radio", { name: "Grid" })).toBeChecked();
  await expect(rows(page)).toHaveCount(3);
  const inGrid = await rows(page).evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-cast-row")),
  );

  // A click on the card (here below the keys, in the preview) opens the asset page.
  const card = row(page, "Two");
  const preview = await card.boundingBox();
  if (!preview) throw new Error("Card without a size");
  await page.mouse.click(preview.x + preview.width / 2, preview.y + 90);
  await expect(page).toHaveURL(/\/p\/kestrel\/a\/two$/);
  await page.goBack();

  await layout(page).getByRole("radio", { name: "List" }).click();
  await expect(rows(page)).toHaveCount(3);
  expect(
    await rows(page).evaluateAll((els) => els.map((el) => el.getAttribute("data-cast-row"))),
  ).toEqual(inGrid);
  await page.reload();
  await expect(layout(page).getByRole("radio", { name: "List" })).toBeChecked();
  // Without a type filter the list applies.
  await page.goto("/p/kestrel?state=all");
  await expect(layout(page).getByRole("radio", { name: "List" })).toBeChecked();
});

test("“Start pass · n” sticks to the bottom edge in the “New” state and leads into the pass", async ({
  page,
  baseURL,
}) => {
  const names = Array.from({ length: 14 }, (_, i) => `Image${String(i + 1).padStart(2, "0")}`);
  await project(page, baseURL, names);
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto("/p/kestrel?state=new");
  await expect(rows(page)).toHaveCount(14);
  const dock = page
    .locator("[data-slot=pass-dock]")
    .getByRole("link", { name: "Start pass, 14 new" });
  // The list is longer than the window: the button still stands at the bottom edge in view.
  await expect(dock).toBeInViewport();
  const box = await dock.boundingBox();
  expect(box && box.y + box.height).toBeGreaterThan(600);
  await page.goto("/p/kestrel?state=never");
  await expect(page.locator("[data-slot=pass-dock]")).toHaveCount(0);
  await page.goto("/p/kestrel?state=new");
  await dock.click();
  await expect(page).toHaveURL(/\/p\/kestrel\/durchgang/);
});

test("105 entries: list and grid load more while scrolling, nothing sticks out sideways", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kestrel");
  const names = Array.from({ length: 105 }, (_, i) => `Note${String(i + 1).padStart(3, "0")}`);
  for (let i = 0; i < names.length; i += 15) {
    await Promise.all(names.slice(i, i + 15).map((name) => data.createNote("kestrel", name)));
  }
  for (const view of ["list", "grid"] as const) {
    await page.goto("/p/kestrel?state=new&type=text");
    await layout(page)
      .getByRole("radio", { name: view === "list" ? "List" : "Grid" })
      .click();
    await expect(rows(page).first()).toBeVisible();
    await expect(async () => {
      await page.locator("main").evaluate((main) => main.scrollTo(0, main.scrollHeight));
      await expect(rows(page)).toHaveCount(105, { timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    expect(await sidewaysFindings(page), view).toEqual([]);
  }
});

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("list and grid fit the phone, with the sticky “Start pass”; the actions show without a pointer", async ({
    page,
    baseURL,
  }) => {
    await project(page, baseURL, ["One", "Two", "Three", "Four", "Five"]);
    await page.goto("/p/kestrel?state=new");
    await expect(rows(page)).toHaveCount(5);
    await expect(
      page.locator("[data-slot=pass-dock]").getByRole("link", { name: "Start pass, 5 new" }),
    ).toBeInViewport();
    await expect(actionsOf(page, "One")).toHaveCSS("opacity", "1");
    await expectPhoneFit(page, "cast list with the pass dock");

    await layout(page).getByRole("radio", { name: "Grid" }).click();
    await expect(row(page, "One").getByRole("button", { name: "Looks good" })).toBeVisible();
    await expect(actionsOf(page, "One")).toHaveCSS("opacity", "1");
    await expectPhoneFit(page, "cast grid with the pass dock");

    await castRowMenu(page, "Two", "History");
    await expect(page.getByRole("region", { name: "History of Two" })).toBeVisible();
    await expectPhoneFit(page, "cast grid with an open card");
  });
});
