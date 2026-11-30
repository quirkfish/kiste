import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { agentNav, hitRow, libraryFilters, mainNav, projectNav, sidebar } from "./helpers.ts";

/** Zwei Projekte mit je einer Notiz und ein Agent: genug für die Seitenleiste. */
async function seedShell(baseURL: string) {
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createProject("Mars Base");
  await data.createNote("moon-base", "Hull");
  await data.createNote("mars-base", "Dome");
  await data.createAgent("comfy-bot", "ComfyUI");
}

const library = (page: Page) => page.getByRole("heading", { name: "Library", level: 1 });
/** Die Zeile eines Assets in der Liste. */
const card = hitRow;
const searchField = (page: Page) => page.getByRole("searchbox", { name: "Search text" });

test("sidebar: from the start to the library, a project and an agent", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedShell(baseURL);

  // Die Startseite ist der Start (ADR 0029), er steht oben in der Seitenleiste; die Bibliothek folgt über „All assets“.
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  await expect(mainNav(page).getByRole("heading", { name: "Workshop" })).toBeVisible();
  await expect(mainNav(page).getByRole("link", { name: "Start" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(mainNav(page).getByRole("link", { name: /Waiting for agents/ })).toHaveCount(0);
  const all = mainNav(page).getByRole("link", { name: "All assets" });
  await expect(all).not.toHaveAttribute("aria-current", "page");
  await all.click();
  await expect(page).toHaveURL(/\/bibliothek$/);
  await expect(library(page)).toBeVisible();
  await expect(all).toHaveAttribute("aria-current", "page");
  await expect(mainNav(page).getByRole("heading", { name: "Library" })).toBeVisible();
  await expect(card(page, "Hull")).toBeVisible();
  await expect(card(page, "Dome")).toBeVisible();

  // Ein Projekt führt auf seine Seite (die Besetzung, ADR 0025); von dort geht es in die Bibliothek mit dem Projekt.
  const moon = projectNav(page).getByRole("link", { name: "Moon Base" });
  await moon.click();
  await expect(page).toHaveURL(/\/p\/moon-base$/);
  await expect(page.getByRole("heading", { name: "Moon Base", level: 1 })).toBeVisible();
  await expect(moon).toHaveAttribute("aria-current", "page");
  await page.getByRole("searchbox", { name: "Search the library in Moon Base" }).press("Enter");
  await expect(page).toHaveURL(/\/bibliothek\?project=moon-base$/);
  await expect(card(page, "Hull")).toBeVisible();
  await expect(card(page, "Dome")).toBeHidden();
  await expect(moon).toHaveAttribute("aria-current", "page");
  await expect(all).not.toHaveAttribute("aria-current", "page");
  // Das Projekt steht als Chip da und in den Filtern; dort hebt man es auf.
  await expect(
    page.getByRole("button", { name: "Remove filter Project: Moon Base" }),
  ).toBeVisible();
  const project = (await libraryFilters(page)).getByLabel("Project", { exact: true });
  await expect(project).toHaveValue("moon-base");
  await project.selectOption("");
  await expect(page).toHaveURL(/\/bibliothek$/);
  await expect(card(page, "Dome")).toBeVisible();
  await expect(all).toHaveAttribute("aria-current", "page");

  // Auch auf den Seiten eines Projekts bleibt es markiert.
  await page.goto("/p/moon-base");
  await expect(page.getByRole("heading", { name: "Moon Base", level: 1 })).toBeVisible();
  await expect(moon).toHaveAttribute("aria-current", "page");

  // Ein Agent führt zu dem, was er angelegt hat.
  const comfy = agentNav(page).getByRole("link", { name: "ComfyUI" });
  await comfy.click();
  await expect(page).toHaveURL(/\/bibliothek\?creator=comfy-bot$/);
  await expect(comfy).toHaveAttribute("aria-current", "page");

  // „Manage“ gibt es nicht mehr; die alte Adresse der Projektliste führt zum Start.
  await expect(projectNav(page).getByRole("link", { name: "Manage" })).toHaveCount(0);
  await page.goto("/projekte");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();

  // Die alte Adresse der Suche leitet mit ihren Parametern um.
  await page.goto("/search?q=hull&type=text");
  await expect(page).toHaveURL(/\/bibliothek\?q=hull&type=text$/);
  await expect(library(page)).toBeVisible();
});

test.describe("light and dark", () => {
  test.use({ colorScheme: "light" });

  test("the switch at the bottom of the sidebar changes the whole page and survives a reload", async ({
    page,
  }) => {
    await setupAdmin(page);
    await page.goto("/bibliothek");
    await expect(library(page)).toBeVisible();

    // Grund hell `#E2E8EE`, dunkel `#0E1318` (ADR 0029).
    const LIGHT = "rgb(226, 232, 238)";
    const DARK = "rgb(14, 19, 24)";
    const html = page.locator("html");
    await expect(html).not.toHaveClass(/dark/);
    await expect(page.locator("body")).toHaveCSS("background-color", LIGHT);

    await page.getByRole("button", { name: "Toggle light/dark" }).click();
    await expect(html).toHaveClass(/dark/);
    await expect(page.locator("body")).toHaveCSS("background-color", DARK);

    // Die Wahl gilt auch nach dem Neuladen, schon vor dem ersten Rendern (kein Aufblitzen).
    await page.reload();
    await expect(library(page)).toBeVisible();
    await expect(html).toHaveClass(/dark/);
    await expect(page.locator("body")).toHaveCSS("background-color", DARK);

    await page.getByRole("button", { name: "Toggle light/dark" }).click();
    await page.reload();
    await expect(library(page)).toBeVisible();
    await expect(html).not.toHaveClass(/dark/);
    await expect(page.locator("body")).toHaveCSS("background-color", LIGHT);
  });
});

test("language: the switch translates the sidebar and the page and survives a reload", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedShell(baseURL);
  await page.goto("/bibliothek");
  await expect(library(page)).toBeVisible();

  await page.getByRole("button", { name: "Auf Deutsch umschalten" }).click();
  await expect(page.getByRole("heading", { name: "Bibliothek", level: 1 })).toBeVisible();
  const german = page.getByRole("navigation", { name: "Hauptnavigation" });
  await expect(german.getByRole("link", { name: "Alle Assets" })).toBeVisible();
  await expect(german.getByRole("button", { name: "Suche" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Projekte" })).toBeVisible();
  await expect(german.getByRole("link", { name: "Start" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Agenten" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Bibliothek", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Switch to English" }).click();
  await expect(library(page)).toBeVisible();
});

test("⌘K: from any page into the search field of the library", async ({ page, baseURL }) => {
  await setupAdmin(page);
  await seedShell(baseURL);

  // Von einer Seite ohne Suche.
  await page.goto("/tokens");
  await expect(page.getByRole("heading", { name: "My tokens", level: 1 })).toBeVisible();
  await page.keyboard.press("Control+K");
  await expect(page).toHaveURL(/\/bibliothek$/);
  await expect(searchField(page)).toBeFocused();

  // Von der Projektseite (die Besetzung, ohne eigenes Suchfeld).
  await page.goto("/p/moon-base");
  await expect(page.getByRole("heading", { name: "Moon Base", level: 1 })).toBeVisible();
  await expect(searchField(page)).toHaveCount(0);
  await page.keyboard.press("Meta+K");
  await expect(page).toHaveURL(/\/bibliothek$/);
  await expect(searchField(page)).toBeFocused();

  // In der Bibliothek selbst: Der Fokus kehrt zurück, der Text ist markiert, die Adresse bleibt.
  await searchField(page).fill("hull");
  await expect(page).toHaveURL(/\/bibliothek\?q=hull$/);
  await library(page).click();
  await expect(searchField(page)).not.toBeFocused();
  await page.keyboard.press("Control+K");
  await expect(searchField(page)).toBeFocused();
  await page.keyboard.type("dome");
  await expect(searchField(page)).toHaveValue("dome");
  await expect(page).toHaveURL(/\/bibliothek\?q=dome$/);
  await expect(card(page, "Dome")).toBeVisible();
  await expect(card(page, "Hull")).toBeHidden();

  // Der Eintrag „Search“ der Seitenleiste tut dasselbe.
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Account", level: 1 })).toBeVisible();
  await mainNav(page).getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/\/bibliothek$/);
  await expect(searchField(page)).toBeFocused();
});

test("projects: create on the start, rename and archive in the settings, restore on the start; the sidebar follows", async ({
  page,
}) => {
  await setupAdmin(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  const link = (name: string) => projectNav(page).getByRole("link", { name });

  await page.getByRole("button", { name: "New project" }).click();
  const create = page.getByRole("dialog", { name: "New project" });
  await create.getByLabel("Name").fill("Moon Base");
  await create.getByRole("button", { name: "Save" }).click();
  await expect(create).toBeHidden();
  await expect(link("Moon Base")).toHaveAttribute("href", "/p/moon-base");

  await page.goto("/p/moon-base/settings");
  const section = page.getByRole("main").getByRole("region", { name: "Project" });
  await section.getByLabel("Name").fill("Moon Colony");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("Saved");
  await expect(link("Moon Colony")).toBeVisible();
  await expect(link("Moon Base")).toHaveCount(0);

  await section.getByRole("button", { name: "Archive Moon Colony" }).click();
  await page
    .getByRole("dialog", { name: "Archive “Moon Colony”?" })
    .getByRole("button", { name: "Archive" })
    .click();
  await expect(link("Moon Colony")).toHaveCount(0);
  await expect(projectNav(page)).toContainText("No active projects");

  await page.goto("/");
  await page.getByText("Archived (1)").click();
  await page.getByRole("button", { name: "Restore Moon Colony" }).click();
  await expect(link("Moon Colony")).toBeVisible();
});

test("fonts: Bricolage Grotesque, Hanken Grotesk and JetBrains Mono come from our own server and nothing else is requested", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const origins = new Set<string>();
  const fonts: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol === "http:" || url.protocol === "https:") origins.add(url.origin);
    if (request.resourceType() === "font") fonts.push(url.pathname);
  });

  await page.goto("/bibliothek");
  await expect(library(page)).toBeVisible();
  const loaded = () =>
    page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts]
        .filter((face) => face.status === "loaded")
        .map((face) => face.family.replaceAll('"', ""));
    });
  // Die Sans-Schrift trägt den Text, die Mono-Schrift das Kürzel ⌘K in der Seitenleiste.
  await expect
    .poll(loaded)
    .toEqual(expect.arrayContaining(["Hanken Grotesk Variable", "JetBrains Mono Variable"]));
  expect([...origins]).toEqual([new URL(baseURL).origin]);
  expect(fonts.length).toBeGreaterThan(0);
  expect(fonts.every((path) => /^\/assets\/.+\.woff2$/.test(path))).toBe(true);

  // Keine Schrift ist als data:-URI eingebettet (die CSP erlaubt das nicht, ADR 0007), auch nicht die kleinste Teilmenge,
  // die diese Seite gar nicht lädt.
  const faces = await page.evaluate(() =>
    [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .filter((rule): rule is CSSFontFaceRule => rule instanceof CSSFontFaceRule)
      .map((rule) => ({
        family: rule.style.getPropertyValue("font-family").replaceAll(/["']/g, ""),
        src: rule.style.getPropertyValue("src"),
      })),
  );
  expect(new Set(faces.map((face) => face.family))).toEqual(
    new Set(["Bricolage Grotesque Variable", "Hanken Grotesk Variable", "JetBrains Mono Variable"]),
  );
  for (const { src } of faces) expect(src).toMatch(/^url\("?\/assets\/[^")]+\.woff2"?\)/);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the sidebar is a drawer, every target is at least 44 px and nothing scrolls sideways", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    await seedShell(baseURL);

    await page.goto("/bibliothek");
    await expect(library(page)).toBeVisible();
    const drawer = sidebar(page);
    await expect(drawer).toBeHidden();
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    const size = async (locator: ReturnType<Page["locator"]>) => {
      const rect = await locator.boundingBox();
      if (!rect) throw new Error("nicht sichtbar");
      return rect;
    };
    expect((await size(menu)).height).toBeGreaterThanOrEqual(44);
    expect((await size(menu)).width).toBeGreaterThanOrEqual(44);

    await menu.click();
    await expect(drawer).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    // Alle Ziele der Schublade, Links wie Knöpfe, sind mindestens 44 px hoch und breit.
    const targets = await drawer.locator("a, button").all();
    expect(targets.length).toBeGreaterThan(8);
    const small: string[] = [];
    for (const target of targets) {
      const { width, height } = await size(target);
      if (width < 44 || height < 44) {
        const name = (await target.getAttribute("aria-label")) ?? (await target.innerText());
        small.push(`${name.trim()}: ${Math.round(width)}×${Math.round(height)}`);
      }
    }
    expect(small).toEqual([]);

    // Ein Projekt zu wählen schließt die Schublade; Esc schließt sie auch.
    await projectNav(page).getByRole("link", { name: "Moon Base" }).click();
    await expect(page).toHaveURL(/\/p\/moon-base$/);
    await expect(drawer).toBeHidden();
    await menu.click();
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(menu).toHaveAttribute("aria-expanded", "false");

    // Auf keiner Seite des Rahmens scrollt etwas waagerecht, weder die Seite noch die Fläche darin.
    for (const path of [
      "/bibliothek",
      "/bibliothek?project=moon-base",
      "/",
      "/tokens",
      "/account",
      "/p/moon-base",
      "/p/moon-base/a/hull",
    ]) {
      await page.goto(path);
      await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
      const overflow = await page.evaluate(() => {
        const main = document.querySelector("main");
        return {
          page: document.documentElement.scrollWidth - window.innerWidth,
          main: (main?.scrollWidth ?? 0) - (main?.clientWidth ?? 0),
        };
      });
      expect({ path, ...overflow }).toEqual({ path, page: 0, main: 0 });
    }
  });
});
