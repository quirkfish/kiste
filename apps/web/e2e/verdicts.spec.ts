import type { Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { castRowMenu, expectPhoneFit } from "./helpers.ts";

// Urteile an der Zeile der Besetzung (ADR 0025, Abschnitt 3, #351): Passt, Nehmen, Keiner passt, Kommentieren, 5 s
// zurückgehalten. „Passt“ gilt immer der angezeigten Version.

/**
 * „Kritzel“ ohne Durchgang (alles nicht Beurteilte ist neu): Rakete mit einem Lauf des Agenten, dessen Favorit #1 die
 * aktuelle Version v2 ist; Skizze ohne Lauf in v1.
 */
async function project(page: Page, baseURL: string) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  const rakete = await data.createImage("kritzel", "Rakete");
  const skizze = await data.createImage("kritzel", "Skizze");
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  const { set } = await agent.createCandidateSet("kritzel", "Rakete, Lauf 1", 3, {
    target: "kritzel/rakete",
  });
  await agent.setFavorite(set.id, 1);
  return { data, agent, rakete, skizze, set };
}

const rows = (page: Page) => page.locator("main [data-cast-row]");
const row = (page: Page, name: string) => page.locator(`main [data-cast-row="${name}"]`);
const verdicts = (page: Page, name: string) =>
  row(page, name).getByRole("group", { name: `Verdict on ${name}` });
const notice = (page: Page) => page.locator("[data-slot=held-notice]");
const statusOf = async (data: ReturnType<typeof seed>, assetId: string) =>
  Object.fromEntries((await data.versions(assetId)).map((v) => [v.number, v.status]));

/** Die Urteile, die der Browser an den Server schickt (Entscheidungen und Statuswechsel). */
function verdictRequests(page: Page) {
  const sent: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url()).pathname;
    if (/\/candidate-sets\/[^/]+\/decision$|\/versions\/\d+\/status$/.test(url)) {
      sent.push(`${request.method()} ${url}`);
    }
  });
  return sent;
}

test("Passt mit Lauf entscheidet ihn und bestätigt die Version, Passt ohne Lauf gibt frei; beide Zeilen verlassen „Neu“", async ({
  page,
  baseURL,
}) => {
  const { data, rakete, skizze, set } = await project(page, baseURL);
  await page.goto("/p/kritzel?state=new");
  await expect(rows(page)).toHaveCount(2);

  await verdicts(page, "Rakete").getByRole("button", { name: "Looks good" }).click();
  await expect(notice(page)).toContainText("Looks good: #1 · Rakete, Lauf 1");
  await expect(row(page, "Rakete")).toHaveCount(0);
  await verdicts(page, "Skizze").getByRole("button", { name: "Looks good" }).click();
  await expect(notice(page).last()).toContainText("Looks good: v1 · Skizze");
  await expect(rows(page)).toHaveCount(0);

  // Nach 5 s gehen beide raus.
  await expect
    .poll(async () => (await data.candidateSet(set.id)).decision?.kind, { timeout: 15_000 })
    .toBe("picked");
  await expect.poll(() => statusOf(data, rakete.id)).toEqual({ 1: "draft", 2: "approved" });
  await expect.poll(() => statusOf(data, skizze.id)).toEqual({ 1: "approved" });

  await page.goto("/p/kritzel?state=all");
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByRole("navigation", { name: "States" })).toContainText(/New\s*0/);
  await expect(row(page, "Rakete").getByText("Confirmed")).toBeVisible();
  await expect(row(page, "Skizze").getByText("Confirmed")).toBeVisible();
});

test("Nehmen #2 im Aufgeklappten: die aktuelle Version wechselt, der Agent hat den Thread „Gewählt: #2 statt …“", async ({
  page,
  baseURL,
}) => {
  const { data, rakete, set } = await project(page, baseURL);
  await page.goto("/p/kritzel?state=new");
  await castRowMenu(page, "Rakete", "History");
  const details = page.getByRole("region", { name: "History of Rakete" });
  // Die Wahl #1 ist aktuell und lässt sich nicht nehmen.
  await expect(details.getByRole("button", { name: "Take candidate 2" })).toBeVisible();
  await expect(details.getByRole("button", { name: "Take candidate 1" })).toHaveCount(0);

  await details.getByRole("button", { name: "Take candidate 2" }).click();
  await expect(notice(page)).toContainText("Taken: #2 · Rakete, Lauf 1");
  await expect(row(page, "Rakete")).toHaveCount(0);

  await expect
    .poll(async () => (await data.versions(rakete.id)).length, { timeout: 15_000 })
    .toBe(3);
  await expect
    .poll(() => statusOf(data, rakete.id))
    .toEqual({
      1: "draft",
      2: "draft",
      3: "approved",
    });
  const threads = await data.commentsOf(set.id);
  expect(threads.some((c) => c.body.startsWith("Gewählt: #2 statt"))).toBe(true);
});

test("Rückgängig binnen 5 s: der Server hat nichts gesehen, die Zeile ist wieder in „Neu“", async ({
  page,
  baseURL,
}) => {
  const { data, skizze } = await project(page, baseURL);
  const sent = verdictRequests(page);
  await page.goto("/p/kritzel?state=new");
  await verdicts(page, "Skizze").getByRole("button", { name: "Looks good" }).click();
  await expect(row(page, "Skizze")).toHaveCount(0);
  await notice(page).getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "Skizze")).toBeVisible();
  await page.waitForTimeout(6000);
  expect(sent).toEqual([]);
  expect(await statusOf(data, skizze.id)).toEqual({ 1: "draft" });
});

test("Ein Betrachter sieht keine Urteile, ein Kommentator nur „Kommentieren“", async ({
  page,
  baseURL,
  openAs,
}) => {
  await project(page, baseURL);
  for (const role of ["viewer", "commenter"] as const) {
    await inviteMember(baseURL, {
      ...ROLE_USERS[role],
      memberships: [{ project: "kritzel", role }],
    });
  }
  const viewer = await openAs(ROLE_USERS.viewer);
  await viewer.goto("/p/kritzel?state=new");
  await expect(row(viewer, "Skizze")).toBeVisible();
  await expect(row(viewer, "Skizze").getByRole("group")).toHaveCount(0);
  await expect(viewer.getByRole("button", { name: "Looks good" })).toHaveCount(0);

  // Der Kommentator hat keine Tasten an der Zeile; „Kommentieren“ steht im Menü „…“.
  const commenter = await openAs(ROLE_USERS.commenter);
  await commenter.goto("/p/kritzel?state=new");
  await expect(row(commenter, "Skizze")).toBeVisible();
  await expect(row(commenter, "Skizze").getByRole("group")).toHaveCount(0);
  await commenter.getByRole("button", { name: "More for Skizze" }).click();
  await expect(commenter.getByRole("menu").getByRole("menuitem")).toHaveText(["Comment"]);
  await commenter.keyboard.press("Escape");
  await castRowMenu(commenter, "Rakete", "History");
  await expect(
    commenter.getByRole("region", { name: "History of Rakete" }).getByRole("button", {
      name: /^Take candidate/,
    }),
  ).toHaveCount(0);
});

test("Lädt der Agent zwischen Laden und „Passt“ eine neue Version hoch, ist danach die angezeigte freigegeben und die neue nicht", async ({
  page,
  baseURL,
}) => {
  const { data, agent, rakete, skizze, set } = await project(page, baseURL);
  await page.goto("/p/kritzel?state=new");
  await expect(rows(page)).toHaveCount(2);

  // Die Seite zeigt Rakete v2 (aus dem Lauf) und Skizze v1; jetzt liefert der Agent je eine neue Version.
  await agent.addImageVersion(rakete.id, "rakete-neu.png", "nachgebessert");
  await agent.addImageVersion(skizze.id, "skizze-neu.png", "nachgebessert");

  await verdicts(page, "Rakete").getByRole("button", { name: "Looks good" }).click();
  await verdicts(page, "Skizze").getByRole("button", { name: "Looks good" }).click();
  await expect
    .poll(async () => (await data.candidateSet(set.id)).decision?.kind, { timeout: 15_000 })
    .toBe("picked");
  await expect
    .poll(() => statusOf(data, skizze.id), { timeout: 15_000 })
    .toEqual({ 1: "approved", 2: "draft" });
  expect(await statusOf(data, rakete.id)).toEqual({ 1: "draft", 2: "approved", 3: "draft" });

  // Die neuen Versionen sind danach wieder neu.
  await page.goto("/p/kritzel?state=new");
  await expect(rows(page)).toHaveCount(2);
});

test("Rohmaterial-Set: hat der Agent dem Kandidaten inzwischen eine andere Version zugeordnet, schreibt „Passt“ nichts und sagt das", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  const ziel = await data.createImage("kritzel", "Ziel");
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  const { set } = await agent.createRawCandidateSet(
    "kritzel",
    "Ziel, Rohmaterial",
    2,
    "kritzel/ziel",
  );
  await page.goto("/p/kritzel?state=new");
  await expect(row(page, "Ziel")).toBeVisible();

  // Der Agent baut aus #1 neu und hängt den Kandidaten an v2.
  await agent.addImageVersion(ziel.id, "ziel-neu.png", "neu gebaut");
  await agent.setBuilt(set.id, 1, { version: 2 });

  await verdicts(page, "Ziel").getByRole("button", { name: "Looks good" }).click();
  const failed = page.locator("[data-slot=held-notice][data-state=failed]");
  await expect(failed).toContainText("The agent has delivered a different version", {
    timeout: 15_000,
  });
  await expect(failed.getByRole("button", { name: "Try again" })).toHaveCount(0);
  expect((await data.candidateSet(set.id)).decision).toBeNull();
  expect(await statusOf(data, ziel.id)).toEqual({ 1: "draft", 2: "draft" });
  // Die Zeile ist wieder da (die Liste ist neu geladen).
  await expect(row(page, "Ziel")).toBeVisible();
});

test("Kommentieren an der Zeile: der Kommentar steht an der aktuellen Version, die Zeile ist danach nicht mehr neu", async ({
  page,
  baseURL,
}) => {
  const { data, skizze } = await project(page, baseURL);
  await page.goto("/p/kritzel?state=new");
  await castRowMenu(page, "Skizze", "Comment");
  const dialog = page.getByRole("dialog", { name: "Comment on Skizze v1" });
  await dialog.getByRole("combobox", { name: "New comment" }).fill("Etwas heller, bitte");
  await dialog.getByRole("button", { name: "Comment" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, "Skizze")).toHaveCount(0);
  const comments = await data.commentsOf(skizze.id);
  expect(comments.map((c) => [c.body, c.version])).toEqual([["Etwas heller, bitte", 1]]);
});

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("die Urteile passen aufs Handy, an der Zeile und an den Kandidaten", async ({
    page,
    baseURL,
  }) => {
    await project(page, baseURL);
    await page.goto("/p/kritzel?state=new");
    await expect(verdicts(page, "Skizze")).toBeVisible();
    await expectPhoneFit(page, "cast with verdicts");

    await castRowMenu(page, "Rakete", "History");
    await expect(
      page.getByRole("region", { name: "History of Rakete" }).getByRole("button", {
        name: "Take candidate 2",
      }),
    ).toBeVisible();
    await expectPhoneFit(page, "cast with candidates to take");
  });
});
