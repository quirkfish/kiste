import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit, hitRow, libraryFilters, mainNav, projectNav, sidebar } from "./helpers.ts";

/** Two projects with a note each, an empty one and an agent: enough for the sidebar. */
async function seedShell(baseURL: string) {
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createProject("Mars Base");
  await data.createNote("moon-base", "Hull");
  await data.createNote("mars-base", "Dome");
  await data.createProject("Empty Box");
  await data.createAgent("comfy-bot", "ComfyUI");
}

const library = (page: Page) => page.getByRole("heading", { name: "Library", level: 1 });
/** The row of an asset in the list. */
const card = hitRow;
const searchField = (page: Page) => page.getByRole("searchbox", { name: "Search text" });

test("sidebar: from the start to the library and a project; empty projects only counted", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seedShell(baseURL);

  // The home page is the start page (ADR 0029), at the top of the sidebar, the library below it; nothing else.
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  await expect(mainNav(page).getByRole("link", { name: "Start" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(mainNav(page).getByRole("link")).toHaveText(["Start", /^Library/]);
  await expect(mainNav(page).getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Agents" })).toHaveCount(0);
  const all = mainNav(page).getByRole("link", { name: "Library" });
  await expect(all).not.toHaveAttribute("aria-current", "page");

  // The projects with assets by name, each in its project color; the line below counts the empty one and leads to the
  // start page.
  await expect(projectNav(page).getByRole("link")).toHaveText([
    /^Mars Base/,
    /^Moon Base/,
    "1 empty project",
  ]);
  await expect(projectNav(page).getByRole("link", { name: "Moon Base" })).toHaveAttribute(
    "data-crate",
    /\w+/,
  );
  await expect(projectNav(page).getByRole("link", { name: "1 empty project" })).toHaveAttribute(
    "href",
    "/",
  );

  await all.click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(library(page)).toBeVisible();
  await expect(all).toHaveAttribute("aria-current", "page");
  await expect(card(page, "Hull")).toBeVisible();
  await expect(card(page, "Dome")).toBeVisible();

  // A project leads to its page (the cast, ADR 0025); from there into the library with the project.
  const moon = projectNav(page).getByRole("link", { name: "Moon Base" });
  await moon.click();
  await expect(page).toHaveURL(/\/p\/moon-base$/);
  await expect(page.getByRole("heading", { name: "Moon Base", level: 1 })).toBeVisible();
  await expect(moon).toHaveAttribute("aria-current", "page");
  await page.getByRole("searchbox", { name: "Search the library in Moon Base" }).press("Enter");
  await expect(page).toHaveURL(/\/library\?project=moon-base$/);
  await expect(card(page, "Hull")).toBeVisible();
  await expect(card(page, "Dome")).toBeHidden();
  await expect(moon).toHaveAttribute("aria-current", "page");
  await expect(all).not.toHaveAttribute("aria-current", "page");
  // The project shows as a chip and in the filters; it is cleared there.
  await expect(
    page.getByRole("button", { name: "Remove filter Project: Moon Base" }),
  ).toBeVisible();
  const project = (await libraryFilters(page)).getByLabel("Project", { exact: true });
  await expect(project).toHaveValue("moon-base");
  await project.selectOption("");
  await expect(page).toHaveURL(/\/library$/);
  await expect(card(page, "Dome")).toBeVisible();
  await expect(all).toHaveAttribute("aria-current", "page");

  // On a project's pages it stays highlighted too, in its color.
  await page.goto("/p/moon-base");
  await expect(page.getByRole("heading", { name: "Moon Base", level: 1 })).toBeVisible();
  await expect(moon).toHaveAttribute("aria-current", "page");
  const ink = await moon.evaluate((link) => {
    const style = getComputedStyle(link);
    return { bg: style.backgroundColor, crate: style.getPropertyValue("--crate").trim() };
  });
  expect(ink.crate).not.toBe("");
  expect(ink.bg).not.toBe("rgba(0, 0, 0, 0)");

  // An empty project is listed while you are on its pages.
  await page.goto("/p/empty-box");
  await expect(projectNav(page).getByRole("link", { name: "Empty Box" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(projectNav(page).getByRole("link", { name: /empty project/ })).toHaveCount(0);

  // The old address of the project list leads to the start page.
  await page.goto("/projekte");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();

  // The old search address redirects with its parameters.
  await page.goto("/search?q=hull&type=text");
  await expect(page).toHaveURL(/\/library\?q=hull&type=text$/);
  await expect(library(page)).toBeVisible();
});

test.describe("light and dark", () => {
  test.use({ colorScheme: "light" });

  test("the switch at the bottom of the sidebar changes the whole page and survives a reload", async ({
    page,
  }) => {
    await setupAdmin(page);
    await page.goto("/library");
    await expect(library(page)).toBeVisible();

    // Background light `#E2E8EE`, dark `#0E1318` (ADR 0029).
    const LIGHT = "rgb(226, 232, 238)";
    const DARK = "rgb(14, 19, 24)";
    const html = page.locator("html");
    await expect(html).not.toHaveClass(/dark/);
    await expect(page.locator("body")).toHaveCSS("background-color", LIGHT);

    await page.getByRole("button", { name: "Toggle light/dark" }).click();
    await expect(html).toHaveClass(/dark/);
    await expect(page.locator("body")).toHaveCSS("background-color", DARK);

    // The choice holds after reloading too, already before the first render (no flash).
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
  await page.goto("/library");
  await expect(library(page)).toBeVisible();

  // The German labels below come from de.json: the test switches the UI language.
  await page.getByRole("button", { name: "DE: Auf Deutsch umschalten" }).click();
  await expect(page.getByRole("heading", { name: "Bibliothek", level: 1 })).toBeVisible();
  const german = page.getByRole("navigation", { name: "Hauptnavigation" });
  await expect(german.getByRole("link", { name: "Bibliothek" })).toBeVisible();
  await expect(german.getByRole("link", { name: "Start" })).toBeVisible();
  const projects = page.getByRole("navigation", { name: "Projekte" });
  await expect(projects.getByRole("link", { name: "1 leeres Projekt" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Bibliothek", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "EN: Switch to English" }).click();
  await expect(library(page)).toBeVisible();
});

test("⌘K: from any page into the search field of the library", async ({ page, baseURL }) => {
  await setupAdmin(page);
  await seedShell(baseURL);

  // From a page without search.
  await page.goto("/tokens");
  await expect(page.getByRole("heading", { name: "My tokens", level: 1 })).toBeVisible();
  await page.keyboard.press("Control+K");
  await expect(page).toHaveURL(/\/library$/);
  await expect(searchField(page)).toBeFocused();

  // From the project page (the cast, without a search field of its own).
  await page.goto("/p/moon-base");
  await expect(page.getByRole("heading", { name: "Moon Base", level: 1 })).toBeVisible();
  await expect(searchField(page)).toHaveCount(0);
  await page.keyboard.press("Meta+K");
  await expect(page).toHaveURL(/\/library$/);
  await expect(searchField(page)).toBeFocused();

  // In the library itself: the focus returns, the text is selected, the address stays.
  await searchField(page).fill("hull");
  await expect(page).toHaveURL(/\/library\?q=hull$/);
  await library(page).click();
  await expect(searchField(page)).not.toBeFocused();
  await page.keyboard.press("Control+K");
  await expect(searchField(page)).toBeFocused();
  await page.keyboard.type("dome");
  await expect(searchField(page)).toHaveValue("dome");
  await expect(page).toHaveURL(/\/library\?q=dome$/);
  await expect(card(page, "Dome")).toBeVisible();
  await expect(card(page, "Hull")).toBeHidden();

  // The sidebar shows the shortcut on the library link.
  await expect(mainNav(page).getByRole("link", { name: "Library" })).toHaveAttribute(
    "aria-keyshortcuts",
    "Control+K Meta+K",
  );
  await expect(mainNav(page).getByRole("link", { name: "Library" })).toContainText(/K$/);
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
  // Still empty: only counted in the sidebar (ADR 0029), listed on its own pages.
  await expect(link("1 empty project")).toBeVisible();
  await expect(link("Moon Base")).toHaveCount(0);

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
  await expect(link("1 empty project")).toBeVisible();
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

  await page.goto("/library");
  await expect(library(page)).toBeVisible();
  const loaded = () =>
    page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts]
        .filter((face) => face.status === "loaded")
        .map((face) => face.family.replaceAll('"', ""));
    });
  // The sans font carries the text, the mono font the ⌘K shortcut in the sidebar.
  await expect
    .poll(loaded)
    .toEqual(expect.arrayContaining(["Hanken Grotesk Variable", "JetBrains Mono Variable"]));
  expect([...origins]).toEqual([new URL(baseURL).origin]);
  expect(fonts.length).toBeGreaterThan(0);
  expect(fonts.every((path) => /^\/assets\/.+\.woff2$/.test(path))).toBe(true);

  // No font is embedded as a data: URI (the CSP does not allow it, ADR 0007), not even the smallest subset, which this
  // page does not load at all.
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

    await page.goto("/library");
    await expect(library(page)).toBeVisible();
    const drawer = sidebar(page);
    await expect(drawer).toBeHidden();
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    const size = async (locator: ReturnType<Page["locator"]>) => {
      const rect = await locator.boundingBox();
      if (!rect) throw new Error("not visible");
      return rect;
    };
    expect((await size(menu)).height).toBeGreaterThanOrEqual(44);
    expect((await size(menu)).width).toBeGreaterThanOrEqual(44);

    await menu.click();
    await expect(drawer).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    // All targets of the drawer, links and buttons alike, are at least 44 px tall and wide.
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
    await expect(projectNav(page).getByRole("link", { name: "1 empty project" })).toBeVisible();
    await expectPhoneFit(page, "drawer");

    // The user menu opens from the drawer, with administration, tokens, account, sign-out and
    // the repository and version.
    await page.getByRole("button", { name: "User menu" }).click();
    const userMenu = page.getByRole("menu");
    await expect(userMenu.getByRole("menuitem")).toHaveText([
      "Administration",
      "My tokens",
      "Account",
      "Sign out",
      "GitHub",
      /^Version \d+\.\d+\.\d+/,
    ]);
    await expectPhoneFit(page, "user menu");
    await page.keyboard.press("Escape");
    await expect(userMenu).toBeHidden();
    await expect(drawer).toBeVisible();

    // Choosing a project closes the drawer; Esc closes it too.
    await projectNav(page).getByRole("link", { name: "Moon Base" }).click();
    await expect(page).toHaveURL(/\/p\/moon-base$/);
    await expect(drawer).toBeHidden();
    await menu.click();
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(menu).toHaveAttribute("aria-expanded", "false");

    // On no page of the shell does anything scroll horizontally, neither the page nor the area inside it.
    for (const path of [
      "/library",
      "/library?project=moon-base",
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

test("motion (ADR 0029, section 7): a key gives way 2 px in 80 ms; with reduced motion it does not move and changes at once", async ({
  page,
}) => {
  await setupAdmin(page);
  await page.context().clearCookies();
  await page.goto("/login");
  const key = page.getByRole("button", { name: "Sign in" });
  await expect(key).toBeVisible();
  const pressed = async () => {
    await key.hover();
    await page.mouse.down();
    // The motion takes 80 ms; afterwards the key is down.
    await page.waitForTimeout(150);
    const style = await key.evaluate((element) => {
      const computed = getComputedStyle(element);
      return { translate: computed.translate, duration: computed.transitionDuration };
    });
    // Release beside it: no click, the form is not submitted.
    await page.mouse.move(1, 1);
    await page.mouse.up();
    return style;
  };
  expect(await pressed()).toEqual({ translate: "0px 2px", duration: "0.08s" });

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await pressed();
  expect(reduced.translate).toBe("none");
  expect(Number.parseFloat(reduced.duration)).toBeLessThan(0.001);
});
