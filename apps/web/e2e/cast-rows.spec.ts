import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { apiAs } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { castRowMenu, expectPhoneFit, sidewaysFindings } from "./helpers.ts";

// Zeilen und Raster der Besetzung (ADR 0029, Abschnitt 6, #396): eine Handlung je Zeile, bei Zeiger oder Fokus (am Handy
// immer), ein Menü „…“ für das Seltene, das Raster für Bild, 3D und Video, „Durchgang starten · n“ haftet unten.

/** „Kritzel“ ohne Abgleich: Skizze ist gesehen (Bestand), danach kommen `fresh` als neue Bilder. */
async function project(page: Page, baseURL: string, fresh: string[] = ["Boom"]) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  await data.createNote("kritzel", "Skizze");
  const seen = await apiAs(page.context(), "PUT", "/api/v1/projects/kritzel/seen", {
    until: new Date().toISOString(),
  });
  expect(seen.status()).toBe(200);
  await new Promise((resolve) => setTimeout(resolve, 20));
  for (const name of fresh) await data.createImage("kritzel", name);
  return data;
}

const rows = (page: Page) => page.locator("main [data-cast-row]");
const row = (page: Page, name: string) => page.locator(`main [data-cast-row="${name}"]`);
const actionsOf = (page: Page, name: string) => row(page, name).locator("[data-slot=row-actions]");
const layout = (page: Page) => page.getByRole("radiogroup", { name: "View" });

test("Zeilenaktionen erscheinen bei Zeiger oder Fokus, Tab erreicht sie; in anderen Zuständen als „Neu“ keine Urteile an der Zeile", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL);
  await page.goto("/p/kritzel?state=all");
  await expect(rows(page)).toHaveCount(2);
  await page.mouse.move(0, 0);
  await expect(actionsOf(page, "Boom")).toHaveCSS("opacity", "0");

  // Tab vom Namen aus: Passt, Keiner passt, das Menü; solange der Fokus in der Zeile ist, stehen sie da.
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

  // Bestand: keine Urteile an der Zeile, das Menü ohne Kommentieren; die Urteile stehen im Aufgeklappten.
  await expect(row(page, "Skizze").getByRole("group")).toHaveCount(0);
  await expect(row(page, "Skizze").getByRole("button", { name: "Looks good" })).toHaveCount(0);
  await row(page, "Skizze").hover();
  await expect(actionsOf(page, "Skizze")).toHaveCSS("opacity", "1");
  await page.getByRole("button", { name: "More for Skizze" }).click();
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Needed for …"]);
  await page.keyboard.press("Escape");
  await castRowMenu(page, "Skizze", "History");
  const details = page.getByRole("region", { name: "History of Skizze" });
  await expect(details.getByRole("group", { name: "Verdict on Skizze" })).toBeVisible();
  // Aufgeklappt bleiben die Aktionen sichtbar, auch ohne Zeiger und Fokus.
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(actionsOf(page, "Boom")).toHaveCSS("opacity", "0");
  await expect(actionsOf(page, "Skizze")).toHaveCSS("opacity", "1");
});

test("Raster: Standard für Bilder, Karte öffnet die Seite, dieselben Einträge wie die Liste, die Wahl bleibt nach dem Neuladen", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL, ["Eins", "Zwei", "Drei"]);
  await page.goto("/p/kritzel?state=new&type=image");
  await expect(layout(page).getByRole("radio", { name: "Grid" })).toBeChecked();
  await expect(rows(page)).toHaveCount(3);
  const inGrid = await rows(page).evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-cast-row")),
  );

  // Ein Klick auf die Karte (hier unter den Tasten, in der Vorschau) öffnet die Asset-Seite.
  const card = row(page, "Zwei");
  const preview = await card.boundingBox();
  if (!preview) throw new Error("Karte ohne Maße");
  await page.mouse.click(preview.x + preview.width / 2, preview.y + 90);
  await expect(page).toHaveURL(/\/p\/kritzel\/a\/zwei$/);
  await page.goBack();

  await layout(page).getByRole("radio", { name: "List" }).click();
  await expect(rows(page)).toHaveCount(3);
  expect(
    await rows(page).evaluateAll((els) => els.map((el) => el.getAttribute("data-cast-row"))),
  ).toEqual(inGrid);
  await page.reload();
  await expect(layout(page).getByRole("radio", { name: "List" })).toBeChecked();
  // Ohne Typfilter gilt die Liste.
  await page.goto("/p/kritzel?state=all");
  await expect(layout(page).getByRole("radio", { name: "List" })).toBeChecked();
});

test("„Durchgang starten · n“ haftet im Zustand „Neu“ am unteren Rand und führt in den Durchgang", async ({
  page,
  baseURL,
}) => {
  const names = Array.from({ length: 14 }, (_, i) => `Bild${String(i + 1).padStart(2, "0")}`);
  await project(page, baseURL, names);
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto("/p/kritzel?state=new");
  await expect(rows(page)).toHaveCount(14);
  const dock = page
    .locator("[data-slot=pass-dock]")
    .getByRole("link", { name: "Start pass, 14 new" });
  // Die Liste ist länger als das Fenster: Der Knopf steht trotzdem am unteren Rand im Bild.
  await expect(dock).toBeInViewport();
  const box = await dock.boundingBox();
  expect(box && box.y + box.height).toBeGreaterThan(600);
  await page.goto("/p/kritzel?state=never");
  await expect(page.locator("[data-slot=pass-dock]")).toHaveCount(0);
  await page.goto("/p/kritzel?state=new");
  await dock.click();
  await expect(page).toHaveURL(/\/p\/kritzel\/durchgang/);
});

test("105 Einträge: Liste und Raster laden beim Scrollen nach, nichts steht seitlich über", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  const names = Array.from({ length: 105 }, (_, i) => `Notiz${String(i + 1).padStart(3, "0")}`);
  for (let i = 0; i < names.length; i += 15) {
    await Promise.all(names.slice(i, i + 15).map((name) => data.createNote("kritzel", name)));
  }
  for (const view of ["list", "grid"] as const) {
    await page.goto("/p/kritzel?state=new&type=text");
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

  test("Liste und Raster passen aufs Handy, mit haftendem „Durchgang starten“; die Aktionen stehen ohne Zeiger da", async ({
    page,
    baseURL,
  }) => {
    await project(page, baseURL, ["Eins", "Zwei", "Drei", "Vier", "Fünf"]);
    await page.goto("/p/kritzel?state=new");
    await expect(rows(page)).toHaveCount(5);
    await expect(
      page.locator("[data-slot=pass-dock]").getByRole("link", { name: "Start pass, 5 new" }),
    ).toBeInViewport();
    await expect(actionsOf(page, "Eins")).toHaveCSS("opacity", "1");
    await expectPhoneFit(page, "cast list with the pass dock");

    await layout(page).getByRole("radio", { name: "Grid" }).click();
    await expect(row(page, "Eins").getByRole("button", { name: "Looks good" })).toBeVisible();
    await expect(actionsOf(page, "Eins")).toHaveCSS("opacity", "1");
    await expectPhoneFit(page, "cast grid with the pass dock");

    await castRowMenu(page, "Zwei", "History");
    await expect(page.getByRole("region", { name: "History of Zwei" })).toBeVisible();
    await expectPhoneFit(page, "cast grid with an open card");
  });
});
