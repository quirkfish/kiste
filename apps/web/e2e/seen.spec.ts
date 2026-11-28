import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// „Alles gesehen“ (ADR 0025, Abschnitt 2, #350): ein Klick leert „Neu“, 5 s zurückgehalten mit „Rückgängig“; die Seitenleiste
// und der Leerzustand des Eingangs sagen, wo es Neues gibt.

/** „Kritzel“ mit zwei Bildern und einer Notiz (nichts ist beurteilt, alles neu) und „Moon Base“ ohne Assets. */
async function project(page: Page, baseURL: string) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  await data.createProject("Moon Base");
  await data.createImage("kritzel", "Held");
  await data.createImage("kritzel", "Boom");
  await data.createNote("kritzel", "Skizze");
  return data;
}

const states = (page: Page) => page.getByRole("navigation", { name: "States" });
const rows = (page: Page) => page.locator("main [data-cast-row]");
const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "Projects" }).getByRole("link", { name: /^Kritzel/ });
const markSeen = (page: Page, count: number) =>
  page.getByRole("button", { name: `Mark ${count} in the project as seen` });
const notice = (page: Page) => page.locator("[data-slot=held-notice]");
/** Die Anfragen von „Alles gesehen“ an den Server. */
function seenRequests(page: Page) {
  const bodies: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && request.url().endsWith("/projects/kritzel/seen")) {
      bodies.push(request.postDataJSON());
    }
  });
  return bodies;
}

test("Alles gesehen: Neu ist leer, die Zahl der Seitenleiste weg; ein danach hochgeladenes Asset ist neu", async ({
  page,
  baseURL,
}) => {
  const data = await project(page, baseURL);
  const sent = seenRequests(page);
  await page.goto("/p/kritzel?state=new");
  await expect(rows(page)).toHaveCount(3);
  await expect(sidebar(page)).toContainText("3 new");

  await markSeen(page, 3).click();
  // Der Hinweis hält die Marke zurück; die Seite zeigt schon, wie es danach aussieht.
  await expect(notice(page)).toContainText("Marked as seen · Kritzel");
  await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(markSeen(page, 3)).toHaveCount(0);
  await expect(sidebar(page)).not.toContainText("new");
  expect(sent).toEqual([]);

  // Nach 5 s geht sie raus; der Hinweis endet, wenn alles neu geladen ist.
  await expect(notice(page)).toHaveCount(0, { timeout: 15_000 });
  expect(sent).toHaveLength(1);
  await expect(states(page).getByRole("link", { name: /^New/ })).toHaveText(/New\s*0/);
  await expect(sidebar(page)).not.toContainText("new");
  await page.reload();
  await expect(states(page).getByRole("link", { name: /^New/ })).toHaveText(/New\s*0/);
  await expect(sidebar(page)).not.toContainText("new");

  // Was danach eintrifft, ist neu.
  await data.createImage("kritzel", "Später");
  await page.reload();
  await expect(states(page).getByRole("link", { name: /^New/ })).toHaveText(/New\s*1/);
  await states(page).getByRole("link", { name: /^New/ }).click();
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Später");
  await expect(sidebar(page)).toContainText("1 new");
  await expect(markSeen(page, 1)).toBeVisible();
});

test("Rückgängig binnen 5 s lässt alles, wie es war", async ({ page, baseURL }) => {
  await project(page, baseURL);
  const sent = seenRequests(page);
  await page.goto("/p/kritzel?state=new");
  await expect(rows(page)).toHaveCount(3);

  await markSeen(page, 3).click();
  await expect(rows(page)).toHaveCount(0);
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect(notice(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(3);
  await expect(sidebar(page)).toContainText("3 new");
  await expect(markSeen(page, 3)).toBeVisible();

  // Auch nach der Frist hört der Server nichts, und nach dem Neuladen ist alles noch neu.
  await page.waitForTimeout(5500);
  expect(sent).toEqual([]);
  await page.reload();
  await expect(rows(page)).toHaveCount(3);
});

test("mit Typfilter nennt die Schaltfläche die Zahl des ganzen Projekts, und die Marke gilt für alle Typen", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL);
  await page.goto("/p/kritzel?state=new&type=text");
  await expect(rows(page)).toHaveCount(1);
  await expect(markSeen(page, 3)).toBeVisible();

  await markSeen(page, 3).click();
  await expect(notice(page)).toHaveCount(0, { timeout: 15_000 });
  await page.goto("/p/kritzel?state=new");
  await expect(states(page).getByRole("link", { name: /^New/ })).toHaveText(/New\s*0/);
  await expect(rows(page)).toHaveCount(0);
});

test("der Eingang ohne Aufgaben nennt die Projekte mit Neuem und verlinkt ihre Liste „Neu“", async ({
  page,
  baseURL,
}) => {
  await project(page, baseURL);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "All done" })).toBeVisible();
  await expect(page.getByText("New since your last pass:")).toBeVisible();
  // Nur das Projekt mit Neuem steht da.
  await expect(page.locator("[data-slot=new-in-projects] li")).toHaveCount(1);
  await page.getByRole("link", { name: "Kritzel, 3 new" }).click();
  await expect(page).toHaveURL(/\/p\/kritzel\?state=new$/);
  await expect(rows(page)).toHaveCount(3);
});

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("die Schaltfläche, der Hinweis und der Leerzustand des Eingangs passen aufs Handy", async ({
    page,
    baseURL,
  }) => {
    await project(page, baseURL);
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Kritzel, 3 new" })).toBeVisible();
    await expectPhoneFit(page, "inbox empty with new projects");

    await page.goto("/p/kritzel?state=new");
    await expect(markSeen(page, 3)).toBeVisible();
    await expectPhoneFit(page, "cast with mark all seen");

    await markSeen(page, 3).click();
    await expect(notice(page)).toBeVisible();
    await expectPhoneFit(page, "cast with the held notice");
  });
});
