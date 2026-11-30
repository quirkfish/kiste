import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetAction, assetTab, hitRow } from "./helpers.ts";

const panel = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** Eintrag einer Version in der Versionsliste. */
const versionItem = (page: Page, number: number) =>
  panel(page, "Versions")
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: `Version ${number}`, exact: true }) });

/** Ein Bild mit zwei Versionen (die zweite ist aktuell) und ein zweites Projekt als Ziel zum Verschieben. */
async function seedHull(baseURL: string) {
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createProject("Mars Base");
  const hull = await data.createImage("moon-base", "Hull", ["schiff"]);
  await data.addImageVersion(hull.id, "hull-v2.png", "second try");
  // Prompt und Thumbnails beider Versionen entstehen per Job, einer nach dem anderen.
  await expect.poll(async () => (await data.search({ q: "spaceship" })).length).toBe(1);
  await expect
    .poll(async () => (await data.search({ project: "moon-base" }))[0]?.thumbnailSha256)
    .toBeTruthy();
  return hull;
}

test("asset detail: open from the list, see the prompt, switch version, add a tag", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedHull(baseURL);

  // Von der Karte in der Liste auf die Detailseite.
  await page.goto("/p/moon-base");
  await page.getByRole("link", { name: "Hull", exact: true }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/a\/hull$/);
  await expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeVisible();
  await expect(page.getByText("Showing version 2 (current)")).toBeVisible();

  // Die Metadaten der ComfyUI-PNG (Reiter „Details“) zeigen den Prompt und die ausgelesenen Werte.
  const metadata = panel(page, "Metadata");
  await expect(
    metadata.getByText("lowpoly spaceship hull, orange paint, studio light"),
  ).toBeVisible();
  await expect(metadata.getByText("ComfyUI", { exact: true })).toBeVisible();
  await expect(metadata.getByRole("button", { name: "Copy" })).toBeVisible();
  await expect(panel(page, "Files").getByText("hull-v2.png")).toBeVisible();
  // Der Bild-Viewer zeigt die Hauptdatei der Version.
  await expect(page.getByRole("img", { name: "Hull", exact: true })).toHaveAttribute(
    "src",
    /\/api\/v1\/assets\/[^/]+\/versions\/2\/files\/hull-v2\.png$/,
  );

  // Version wechseln (Reiter „Versionen“): Die Adresse trägt Nummer und Reiter, Dateiliste und Status folgen.
  await assetTab(page, "Versions");
  await expect(page).toHaveURL(/\/p\/moon-base\/a\/hull\?tab=versions$/);
  await expect(versionItem(page, 2).getByText("Current", { exact: true })).toBeVisible();
  await expect(versionItem(page, 2).getByText("second try")).toBeVisible();
  await versionItem(page, 1).getByRole("link", { name: "Version 1", exact: true }).click();
  await expect(page).toHaveURL(/\/p\/moon-base\/a\/hull\?v=1&tab=versions$/);
  await expect(page.getByText("Showing version 1", { exact: true })).toBeVisible();
  await assetTab(page, "Details");
  await expect(page).toHaveURL(/\/p\/moon-base\/a\/hull\?v=1$/);
  await expect(panel(page, "Files").getByText("hull.png", { exact: true })).toBeVisible();
  await expect(panel(page, "Files").getByText("hull-v2.png")).toBeHidden();

  // Tag hinzufügen: normalisiert, gespeichert und danach in der Liste filterbar.
  await page.getByLabel("Add tag").fill("Stil/Lowpoly");
  await page.getByLabel("Add tag").press("Enter");
  const tags = page.getByRole("list", { name: "Tags" });
  await expect(tags.getByText("stil/lowpoly")).toBeVisible();
  await expect(tags.getByText("schiff")).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\?v=1$/);
  await expect(page.getByRole("list", { name: "Tags" }).getByText("stil/lowpoly")).toBeVisible();

  await page.goto("/bibliothek?project=moon-base&tag=stil");
  await expect(hitRow(page, "Hull")).toBeVisible();
});

test("asset detail: make an older version current, then move the asset to another project", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedHull(baseURL);

  await page.goto("/p/moon-base/a/hull?tab=versions");
  await expect(versionItem(page, 2).getByText("Current", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Make version 1 current" }).click();
  await expect(versionItem(page, 1).getByText("Current", { exact: true })).toBeVisible();
  await expect(versionItem(page, 2).getByText("Current", { exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Make version 2 current" })).toBeVisible();

  // Verschieben (Menü „…“) ändert die Adresse; die Seite zeigt dasselbe Asset im neuen Projekt, im selben Reiter.
  await assetAction(page, "Move");
  await page.getByLabel("Target project").selectOption({ label: "Mars Base" });
  await page.getByRole("dialog").getByRole("button", { name: "Move", exact: true }).click();
  await expect(page).toHaveURL(/\/p\/mars-base\/a\/hull\?tab=versions$/);
  await expect(page.getByRole("heading", { name: "Hull", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Mars Base", exact: true }).first()).toBeVisible();
  await expect(versionItem(page, 1).getByText("Current", { exact: true })).toBeVisible();

  // Die alte Adresse gibt es nicht mehr.
  await page.goto("/p/moon-base/a/hull");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test("asset detail: viewer above the panels on a phone, next to them on a desktop", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedHull(baseURL);
  const box = async (locator: Locator) => {
    const rect = await locator.boundingBox();
    if (!rect) throw new Error("Element nicht sichtbar");
    return rect;
  };
  const viewer = page.getByRole("region", { name: "Image viewer" });
  const versions = panel(page, "Versions");

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/p/moon-base/a/hull?tab=versions");
  await expect(versions).toBeVisible();
  const phone = { viewer: await box(viewer), versions: await box(versions) };
  expect(phone.viewer.y).toBeLessThan(phone.versions.y);
  const overflows = () =>
    page.evaluate(() => {
      const main = document.querySelector("main");
      return !main || main.scrollWidth > main.clientWidth;
    });
  expect(await overflows()).toBe(false);

  await page.setViewportSize({ width: 1280, height: 800 });
  const desktop = { viewer: await box(viewer), versions: await box(versions) };
  expect(desktop.viewer.x).toBeLessThan(desktop.versions.x);
  expect(await overflows()).toBe(false);
});
