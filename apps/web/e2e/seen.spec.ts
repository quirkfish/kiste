import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// "Mark all as seen" (ADR 0025, section 2): one click empties "New", held back for 5 s with "Undo"; the sidebar and the
// project wall on the start page (ADR 0029) say where there is something new.

/** "Kestrel" with two images and a note (nothing is judged, everything is new) and "Moon Base" without assets. */
async function project(page: Page, baseURL: string) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kestrel");
  await data.createProject("Moon Base");
  await data.createImage("kestrel", "Hero");
  await data.createImage("kestrel", "Boom");
  await data.createNote("kestrel", "Sketch");
  return data;
}

const states = (page: Page) => page.getByRole("navigation", { name: "States" });
const rows = (page: Page) => page.locator("main [data-cast-row]");
const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "Projects" }).getByRole("link", { name: /^Kestrel/ });
const markSeen = (page: Page, count: number) =>
  page.getByRole("button", { name: `Mark ${count} in the project as seen` });
const notice = (page: Page) => page.locator("[data-slot=held-notice]");
/** The "mark all as seen" requests to the server. */
function seenRequests(page: Page) {
  const bodies: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && request.url().endsWith("/projects/kestrel/seen")) {
      bodies.push(request.postDataJSON());
    }
  });
  return bodies;
}

test("mark all as seen: New is empty, the sidebar count is gone; an asset uploaded afterwards is new", async ({
  page,
  baseURL,
}) => {
  const data = await project(page, baseURL);
  const sent = seenRequests(page);
  await page.goto("/p/kestrel?state=new");
  await expect(rows(page)).toHaveCount(3);
  await expect(sidebar(page)).toContainText("3 new");

  await markSeen(page, 3).click();
  // The notice holds the mark back; the page already shows how it will look afterwards.
  await expect(notice(page)).toContainText("Marked as seen · Kestrel");
  await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(markSeen(page, 3)).toHaveCount(0);
  await expect(sidebar(page)).not.toContainText("new");
  expect(sent).toEqual([]);

  // After 5 s it is sent; the notice ends when everything has reloaded.
  await expect(notice(page)).toHaveCount(0, { timeout: 15_000 });
  expect(sent).toHaveLength(1);
  await expect(states(page).getByRole("link", { name: /^New/ })).toHaveText(/New\s*0/);
  await expect(sidebar(page)).not.toContainText("new");
  await page.reload();
  await expect(states(page).getByRole("link", { name: /^New/ })).toHaveText(/New\s*0/);
  await expect(sidebar(page)).not.toContainText("new");

  // Whatever arrives afterwards is new.
  await data.createImage("kestrel", "Later");
  await page.reload();
  await expect(states(page).getByRole("link", { name: /^New/ })).toHaveText(/New\s*1/);
  await states(page).getByRole("link", { name: /^New/ }).click();
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Later");
  await expect(sidebar(page)).toContainText("1 new");
  await expect(markSeen(page, 1)).toBeVisible();
});

test("Undo within 5 s leaves everything as it was", async ({ page, baseURL }) => {
  await project(page, baseURL);
  const sent = seenRequests(page);
  await page.goto("/p/kestrel?state=new");
  await expect(rows(page)).toHaveCount(3);

  await markSeen(page, 3).click();
  await expect(rows(page)).toHaveCount(0);
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect(notice(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(3);
  await expect(sidebar(page)).toContainText("3 new");
  await expect(markSeen(page, 3)).toBeVisible();

  // Even after the delay the server hears nothing, and after reloading everything is still new.
  await page.waitForTimeout(5500);
  expect(sent).toEqual([]);
  await page.reload();
  await expect(rows(page)).toHaveCount(3);
});

test("with a type filter the button names the count of the whole project, and the mark applies to all types", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL);
  await page.goto("/p/kestrel?state=new&type=text");
  await expect(rows(page)).toHaveCount(1);
  await expect(markSeen(page, 3)).toBeVisible();

  await markSeen(page, 3).click();
  await expect(notice(page)).toHaveCount(0, { timeout: 15_000 });
  await page.goto("/p/kestrel?state=new");
  await expect(states(page).getByRole("link", { name: /^New/ })).toHaveText(/New\s*0/);
  await expect(rows(page)).toHaveCount(0);
});

test("the start page names the projects with something new and leads into their pass with “Start pass”; after marking all as seen it shows “Open”", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL);
  await page.goto("/");
  await expect(page.getByText(/3 new in 1 project$/)).toBeVisible();
  // Only the project with assets is a tile; Moon Base is under "Empty".
  const wall = page.getByRole("list", { name: "Projects" });
  await expect(wall.getByRole("heading", { level: 3 })).toHaveText(["Kestrel"]);
  await expect(page.getByRole("list", { name: "Empty" }).getByRole("link")).toHaveText([
    "Moon Base",
  ]);
  await expect(wall.getByRole("link", { name: /^Start pass/ })).toHaveAttribute(
    "href",
    "/p/kestrel/durchgang",
  );

  await page.goto("/p/kestrel?state=new");
  await markSeen(page, 3).click();
  await expect(notice(page)).toHaveCount(0, { timeout: 15_000 });
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Start" }).click();
  await expect(wall.getByRole("link", { name: "Open Kestrel" })).toBeVisible();
  await expect(page.getByText("Nothing new")).toBeVisible();
});

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the button, the notice and the start page with new items fit the phone", async ({
    page,
    baseURL,
  }) => {
    await project(page, baseURL);
    await page.goto("/");
    await expect(page.getByRole("link", { name: /^Start pass/ })).toBeVisible();
    await expectPhoneFit(page, "start with new projects");

    await page.goto("/p/kestrel?state=new");
    await expect(markSeen(page, 3)).toBeVisible();
    await expectPhoneFit(page, "cast with mark all seen");

    await markSeen(page, 3).click();
    await expect(notice(page)).toBeVisible();
    await expectPhoneFit(page, "cast with the held notice");
  });
});
