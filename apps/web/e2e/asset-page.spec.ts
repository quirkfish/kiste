import type { Page } from "@playwright/test";
import { unwrap } from "@quirkfish/kiste-api";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetAction, assetTab, expectPhoneFit } from "./helpers.ts";

// The asset page following ADR 0029: content first, approve and reject without scrolling, the tabs on the right (below
// on the phone), the "…" menu, shortcuts from every tab and the jump to a thread.

/** An image with two versions and three comments, the first on version 1 (resolved), the others on version 2. */
async function seedHull(baseURL: string) {
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const hull = await data.createImage("moon-base", "Hull");
  await data.addImageVersion(hull.id, "hull-v2.png", "second try");
  const old = await data.createComment(hull.id, "Too dark in v1", { version: 1 });
  await data.resolveComment(old.id);
  for (let i = 0; i < 2; i++) await data.createComment(hull.id, `Comment ${i}`, { version: 2 });
  return { data, hull, old };
}

const inViewport = (page: Page, name: string, role: "button" | "tab" = "button") =>
  expect(page.getByRole(role, { name, exact: role === "button" })).toBeInViewport();

for (const size of [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
]) {
  test(`asset page ${size.width} × ${size.height}: stage left, tabs right, approve and reject without scrolling`, async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    await seedHull(baseURL);
    await page.setViewportSize(size);
    await page.goto("/p/moon-base/a/hull");
    const stage = page.getByRole("application", { name: "Image view: Hull" });
    await expect(stage).toBeVisible();

    // Header, stage, version strip and tabs are inside the window, none of it below the fold.
    await inViewport(page, "To review");
    await expect(page.getByRole("button", { name: /^Approve/ })).toBeInViewport();
    await expect(page.getByRole("button", { name: /^Reject/ })).toBeInViewport();
    await inViewport(page, "More actions");
    await expect(stage).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("navigation", { name: "Version strip" })).toBeInViewport();
    await expect(page.getByRole("tablist", { name: "Asset sections" })).toBeInViewport();
    const [stageBox, tabsBox] = [
      await stage.boundingBox(),
      await page.getByRole("tablist").boundingBox(),
    ];
    expect(stageBox && tabsBox && stageBox.x + stageBox.width <= tabsBox.x).toBe(true);
    // The tabs are about 380 px wide.
    expect(tabsBox && Math.abs(tabsBox.width - 380) <= 8).toBe(true);
    // The stage takes the rest of the column: at least 18 rem, and the page does not scroll.
    expect(stageBox?.height ?? 0).toBeGreaterThanOrEqual(288);
    expect(
      await page.getByRole("main").evaluate((main) => main.scrollHeight - main.clientHeight),
    ).toBeLessThanOrEqual(0);
  });
}

test("asset page with a 3D model at 1440 × 900 and 1280 × 720: the stage takes the rest of the column, the version strip stays in the window, the page does not scroll", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createHull("moon-base", "Hull");
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize(size);
    await page.goto("/p/moon-base/a/hull");
    const stage = page.getByRole("application", { name: "3D view: Hull" });
    await expect(stage.locator("canvas")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("navigation", { name: "Version strip" })).toBeInViewport({
      ratio: 1,
    });
    expect((await stage.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(288);
    expect(
      await page.getByRole("main").evaluate((main) => main.scrollHeight - main.clientHeight),
    ).toBeLessThanOrEqual(0);
  }
});

test("asset page: the menu holds the rare actions; tabs and keys work from every tab; a / r only on this page", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const { data, hull } = await seedHull(baseURL);
  await page.goto("/p/moon-base/a/hull");

  await page.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Upload new version",
    "Guest link",
    "Move",
    "Needed for …",
    "Archive",
    "Move to trash",
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "More actions" })).toBeFocused();

  // A dialog from the menu returns the focus to "…" when closed.
  await assetAction(page, "Needed for …");
  const needed = page.getByRole("dialog", { name: "What is “Hull” needed for?" });
  await expect(needed).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(needed).toBeHidden();
  await expect(page.getByRole("button", { name: "More actions" })).toBeFocused();

  // The tabs with the arrow keys; the address carries the tab.
  await page.getByRole("tab", { name: "Details" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: /^Versions/ })).toBeFocused();
  await expect(page).toHaveURL(/\?tab=versions$/);
  await expect(page.getByRole("region", { name: "Versions", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Files", exact: true })).toBeHidden();

  // From the "Versions" tab: a approves the shown version.
  await page.locator("h1").click();
  await page.keyboard.press("a");
  await expect(
    page.locator("main header").first().getByText("Approved", { exact: true }),
  ).toBeVisible();
  // From "Versions": c opens "Comments" with the editor.
  await page.keyboard.press("c");
  await expect(page.getByRole("combobox", { name: "New comment" })).toBeFocused();
  await expect(page.getByRole("tab", { name: /^Comments/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("button", { name: "Cancel" }).click();

  // On the project page the asset page's a and r do not apply.
  await data.client.api.POST("/assets/{id}/versions/{n}/status", {
    params: { path: { id: hull.id, n: 2 } },
    body: { status: "review" },
  });
  await page.getByRole("main").getByRole("link", { name: "Moon Base" }).first().click();
  await expect(page).toHaveURL(/\/p\/moon-base$/);
  await page.keyboard.press("a");
  await page.keyboard.press("r");
  await expect(page.getByRole("dialog")).toBeHidden();
  const versions = unwrap(
    await data.client.api.GET("/assets/{id}/versions", { params: { path: { id: hull.id } } }),
  ).items;
  expect(versions.find((v) => v.number === 2)?.status).toBe("review");
});

test("asset page: a link to a thread opens Comments and focuses the thread, also for another version", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const { old } = await seedHull(baseURL);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`/p/moon-base/a/hull?thread=${old.id}`);
  const comments = page.getByRole("region", { name: "Comments", exact: true });
  const thread = comments.getByRole("listitem").filter({ hasText: "Too dark in v1" });
  await expect(thread).toBeFocused();
  await expect(thread).toBeInViewport();
  await expect(comments.getByRole("checkbox", { name: "All versions" })).toBeChecked();
  await expect(page.getByRole("tab", { name: /^Comments/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Changing the version (strip) leaves the jump, the "Comments" tab stays.
  await page
    .getByRole("navigation", { name: "Version strip" })
    .getByRole("link", { name: /^v1/ })
    .click();
  await expect(page).toHaveURL(/\/a\/hull\?v=1&tab=comments$/);
  await expect(page.getByRole("tab", { name: /^Comments/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Switching the tab to "Details" does not write the default into the address.
  await assetTab(page, "Details");
  await expect(page).toHaveURL(/\/a\/hull\?v=1$/);
});

test("asset page: the thread link of `GET /feedback/open` (kiste feedback, MCP) opens the thread in Comments", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const hull = await comfy.createImage("moon-base", "Hull");
  await data.addImageVersion(hull.id, "hull-v2.png", "second try");
  await data.createComment(hull.id, "Rust too orange in v1", { version: 1 });
  // What the agent reads: a link into the web UI per thread.
  const feedback = unwrap(await comfy.client.api.GET("/feedback/open", {}));
  const url = new URL(feedback.items[0]?.threads[0]?.url ?? "");
  expect(url.search).toMatch(/^\?v=1&thread=[\w-]+$/);

  await page.goto(url.pathname + url.search);
  const comments = page.getByRole("region", { name: "Comments", exact: true });
  const thread = comments.getByRole("listitem").filter({ hasText: "Rust too orange in v1" });
  await expect(thread).toBeFocused();
  await expect(page.getByRole("tab", { name: /^Comments/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByText("Showing version 1", { exact: true })).toBeAttached();
});

test("asset page: a long title takes at most two lines; the version strip stays above the fold", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const name =
    "Hull of the very long named transport vessel with many extra words that would wrap onto a third and even a fourth line of the header";
  await data.createImage("moon-base", name);
  const slug = (await data.search({ project: "moon-base" }))[0]?.slug;
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize(size);
    await page.goto(`/p/moon-base/a/${slug}`);
    const heading = page.getByRole("heading", { name, level: 1 });
    await expect(heading).toHaveAttribute("title", name);
    const lines = await heading.evaluate(
      (el) =>
        el.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(el).lineHeight),
    );
    expect(Math.round(lines)).toBeLessThanOrEqual(2);
    await expect(page.getByRole("navigation", { name: "Version strip" })).toBeInViewport({
      ratio: 1,
    });
  }
});

test("asset page: with many versions the strip scrolls the shown one into view, never the page", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const hull = await data.createImage("moon-base", "Hull");
  for (let n = 2; n <= 24; n++) await data.addImageVersion(hull.id, `hull-${n}.png`, `v${n}`);
  await page.setViewportSize({ width: 1280, height: 720 });
  const strip = page.getByRole("navigation", { name: "Version strip" });
  const chip = (n: number) => strip.getByRole("link", { name: new RegExp(`^v${n}\\D`) });
  /** Is the entry horizontally fully in the visible part of the strip? (Vertically the page can lie lower.) */
  const inStrip = (n: number) =>
    expect
      .poll(async () => {
        const [item, list] = [await chip(n).boundingBox(), await strip.locator("ol").boundingBox()];
        return (
          !!item && !!list && item.x >= list.x - 1 && item.x + item.width <= list.x + list.width + 1
        );
      })
      .toBe(true);

  await page.goto("/p/moon-base/a/hull?v=1");
  await expect(chip(1)).toHaveAttribute("aria-current", /.+/);
  await inStrip(1);
  expect(await page.getByRole("main").evaluate((el) => el.scrollTop)).toBe(0);

  // Change with `k` up to the newest: it comes back into view.
  await page.goto("/p/moon-base/a/hull?v=12");
  await inStrip(12);
  await page.locator("h1").click();
  for (let n = 13; n <= 24; n++) {
    await page.keyboard.press("k");
    await expect(page).toHaveURL(new RegExp(`v=${n}$`));
  }
  await inStrip(24);
  expect(await page.getByRole("main").evaluate((el) => el.scrollTop)).toBe(0);
});

for (const size of [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test.describe(`phone ${size.width} × ${size.height}`, () => {
    test.use({ viewport: size, hasTouch: true, isMobile: true });

    test("asset page: stage on top, tabs below, every tab and the menu fit", async ({
      page,
      baseURL,
    }) => {
      await setupAdmin(page);
      await seedHull(baseURL);
      await page.goto("/p/moon-base/a/hull");
      const stage = page.getByRole("application", { name: "Image view: Hull" });
      await expect(page.getByRole("img", { name: "Hull", exact: true })).toHaveJSProperty(
        "naturalWidth",
        64,
        { timeout: 15_000 },
      );
      const tabs = page.getByRole("tablist", { name: "Asset sections" });
      const [stageBox, tabsBox] = [await stage.boundingBox(), await tabs.boundingBox()];
      expect(stageBox && tabsBox && stageBox.y + stageBox.height <= tabsBox.y).toBe(true);
      await expect(page.getByRole("region", { name: "Files", exact: true })).toBeAttached();
      await expectPhoneFit(page, `asset page, details, ${size.width} × ${size.height}`);
      for (const tab of ["Versions", "Comments"] as const) {
        await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).tap();
        await expect(page.getByRole("region", { name: tab, exact: true })).toBeVisible();
        await expectPhoneFit(page, `asset page, ${tab}, ${size.width} × ${size.height}`);
      }
      await page.getByRole("button", { name: "More actions" }).tap();
      await expect(page.getByRole("menuitem", { name: "Move", exact: true })).toBeVisible();
      await expectPhoneFit(page, `asset page, menu, ${size.width} × ${size.height}`);
    });
  });
}
