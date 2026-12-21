import type { ProjectRole } from "@kiste/core";
import type { Page } from "@playwright/test";
import { unwrap } from "@quirkfish/kiste-api";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { apiAs, inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { castRowMenu, expectPhoneFit, hitRow } from "./helpers.ts";

// The project page is the cast (ADR 0025, section 1): every asset once, by its state.

/**
 * "Kestrel" with one asset in each of the five states for the admin: Target is waiting (an agent run without a
 * favorite), Boom is new (created after the last pass), Hero is in game, Old has left the game, Sketch was never in it.
 * Plus "Moon Base" without sync, with one asset.
 */
async function castProject(page: Page, baseURL: string) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kestrel");
  await data.createProject("Moon Base");
  await data.createImage("kestrel", "Hero");
  await data.createImage("kestrel", "Old");
  await data.createNote("kestrel", "Sketch");
  await data.createImage("kestrel", "Target");
  await data.createNote("moon-base", "Briefing");

  // Sync with the game like `kiste sync`: first Hero and Old, then only Hero.
  const sync = async (entries: { asset: string; version: number; path: string }[]) =>
    unwrap(
      await data.client.api.PUT("/projects/{project}/usage", {
        params: { path: { project: "kestrel" } },
        body: { entries },
      }),
    );
  await sync([
    { asset: "hero", version: 1, path: "sprites/hero.png" },
    { asset: "old", version: 1, path: "sprites/old.png" },
  ]);
  await sync([{ asset: "hero", version: 1, path: "sprites/hero.png" }]);

  // The admin has seen everything up to here; whatever comes after is new.
  const seen = await apiAs(page.context(), "PUT", "/api/v1/projects/kestrel/seen", {
    until: new Date().toISOString(),
  });
  expect(seen.status()).toBe(200);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await data.createImage("kestrel", "Boom");
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  await agent.createCandidateSet("kestrel", "Target, run 1", 2, { target: "kestrel/target" });
}

const states = (page: Page) => page.getByRole("navigation", { name: "States" });
const rows = (page: Page) => page.locator("main [data-cast-row]");

test("a project with assets in all five states: counts, rows, a state filters and is kept in the address", async ({
  page,
  baseURL,
}) => {
  await castProject(page, baseURL);
  await page.goto("/p/kestrel");
  await expect(page.getByRole("heading", { name: "Kestrel", level: 1 })).toBeVisible();

  await expect(states(page).getByRole("link")).toHaveText([
    /Waiting for you\s*1/,
    /New\s*1/,
    /In game\s*1/,
    /Left the game\s*1/,
    /Never in game\s*1/,
    /All\s*5/,
  ]);
  // "Waiting for you" is preselected: the run's target; the run itself has no row of its own.
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Target");
  await expect(rows(page).getByText("Candidates without a favorite")).toBeVisible();
  await expect(page.getByText(/Synced with the game: /)).toBeVisible();

  await states(page)
    .getByRole("link", { name: /In game/ })
    .click();
  await expect(page).toHaveURL(/\/p\/kestrel\?state=in_game$/);
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Hero");
  await expect(rows(page).getByText("sprites/hero.png")).toBeVisible();

  // "All": every asset exactly once, the run with a target never as a row of its own.
  await states(page).getByRole("link", { name: /All/ }).click();
  await expect(page).toHaveURL(/state=all/);
  await expect(rows(page)).toHaveCount(5);
  expect(await rows(page).evaluateAll((els) => els.map((el) => el.dataset.castRow))).toEqual([
    "Target",
    "Boom",
    "Hero",
    "Old",
    "Sketch",
  ]);
  await expect(page.locator('main [data-cast-row="Target, run 1"]')).toHaveCount(0);
  await expect(
    page.locator('main [data-cast-row="Sketch"]').getByText("Not in game"),
  ).toBeVisible();
  await expect(page.locator('main [data-cast-row="Old"]').getByText(/in game until/)).toBeVisible();

  // Expand: the versions, the one in the game marked.
  await castRowMenu(page, "Hero", "History");
  await expect(page).toHaveURL(/open=hero/);
  const details = page.getByRole("region", { name: "History of Hero" });
  await expect(details.getByRole("link", { name: "v1" })).toBeVisible();
  await expect(details.getByText("In game")).toBeVisible();

  // "Open the question" on Target leads to what keeps it waiting: the run's page, not the asset.
  await page
    .locator('main [data-cast-row="Target"]')
    .getByRole("link", { name: "Open the question" })
    .click();
  await expect(page).toHaveURL(/\/p\/kestrel\/sets\/target-run-1$/);
  await expect(page.getByRole("list", { name: "Candidates" })).toBeVisible();
});

test("a project without sync shows “Inventory” and the hint", async ({ page, baseURL }) => {
  await castProject(page, baseURL);
  await page.goto("/p/moon-base");

  await expect(states(page).getByRole("link")).toHaveText([
    /Waiting for you\s*0/,
    /New\s*1/,
    /Inventory\s*0/,
    /All\s*1/,
  ]);
  // The hint is a narrow line; "Set up" expands how to turn on syncing.
  const hint = page.getByRole("note", { name: "Not synced with the game yet" });
  await hint.getByRole("button", { name: "Set up" }).click();
  await expect(hint).toContainText("kiste init");
  await expect(hint).toContainText("kiste sync");
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Briefing");
  // The browser remembers "Hide" per user and project: after reloading the hint stays away.
  await hint.getByRole("button", { name: "Hide" }).click();
  await expect(hint).toHaveCount(0);
  await page.reload();
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Briefing");
  await expect(page.getByRole("note", { name: "Not synced with the game yet" })).toHaveCount(0);
  // The search field jumps to the library with ↵, with the project as a filter and the term.
  const field = page.getByRole("searchbox", { name: "Search the library in Moon Base" });
  await field.fill("brief");
  await field.press("Enter");
  await expect(page).toHaveURL(/\/library\?project=moon-base&q=brief$/);
  await expect(hitRow(page, "Briefing")).toBeVisible();
});

test("a viewer sees the page", async ({ page, baseURL, openAs }) => {
  await castProject(page, baseURL);
  const viewer = ROLE_USERS.viewer;
  await inviteMember(baseURL, {
    ...viewer,
    memberships: [{ project: "kestrel", role: "viewer" }],
  });
  const own = await openAs(viewer);
  await own.goto("/p/kestrel?state=all");

  await expect(own.getByRole("heading", { name: "Kestrel", level: 1 })).toBeVisible();
  await expect(own.getByText("In this project you can only view.")).toBeVisible();
  // With a state in the address, the "Assets" tab is the active one.
  await expect(
    own.getByRole("navigation", { name: "Project views" }).getByRole("link", { name: "Assets" }),
  ).toHaveAttribute("aria-current", "page");
  // A viewer does not decide: nothing waits for them, everything is new (no pass).
  await expect(states(own).getByRole("link", { name: /All/ })).toHaveText(/All\s*5/);
  await expect(rows(own)).toHaveCount(5);
  await expect(own.getByRole("button", { name: "Upload files" })).toHaveCount(0);
});

/**
 * "Kestrel", reported on by two games (ADR 0026): `kestrel-game` uses Hero, `moon-game` uses Old. With `member` the
 * human of that role becomes a member; the result is their credentials.
 */
async function twoConsumers(page: Page, baseURL: string, member: ProjectRole = "project_admin") {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kestrel");
  await data.createImage("kestrel", "Hero");
  await data.createImage("kestrel", "Old");
  const sync = async (consumer: string, asset: string) =>
    unwrap(
      await data.client.api.PUT("/projects/{project}/usage", {
        params: { path: { project: "kestrel" } },
        body: { consumer, entries: [{ asset, version: 1, path: `sprites/${asset}.png` }] },
      }),
    );
  await sync("kestrel-game", "hero");
  await sync("moon-game", "old");
  const person = ROLE_USERS[member];
  await inviteMember(baseURL, { ...person, memberships: [{ project: "kestrel", role: member }] });
  return person;
}

const consumers = (page: Page) =>
  page.getByRole("region", { name: "Consumers" }).getByRole("list", { name: "Consumers" });

test("two consumers: the row names its consumer, a project admin signs one off, and its asset has left the game", async ({
  page,
  baseURL,
  openAs,
}) => {
  const admin = await openAs(await twoConsumers(page, baseURL, "project_admin"));
  // They have seen everything up to here: otherwise both would be under "New", which comes before the game states.
  const seen = await apiAs(admin.context(), "PUT", "/api/v1/projects/kestrel/seen", {
    until: new Date().toISOString(),
  });
  expect(seen.status()).toBe(200);
  await admin.goto("/p/kestrel?state=in_game");
  await expect(rows(admin)).toHaveCount(2);
  await expect(
    admin.locator('main [data-cast-row="Hero"]').getByText("kestrel-game · sprites/hero.png"),
  ).toBeVisible();
  await expect(
    admin.locator('main [data-cast-row="Old"]').getByText("moon-game · sprites/old.png"),
  ).toBeVisible();

  await admin
    .getByRole("navigation", { name: "Project views" })
    .getByRole("link", { name: "Settings" })
    .click();
  await expect(consumers(admin).getByRole("heading", { level: 3 })).toHaveText([
    "kestrel-game",
    "moon-game",
  ]);
  await expect(consumers(admin).getByText("1 file in the game", { exact: false })).toHaveCount(2);
  await admin.getByRole("button", { name: "Sign off moon-game" }).click();
  const dialog = admin.getByRole("dialog", { name: "Sign off moon-game?" });
  await expect(dialog).toContainText("no longer count as in the game");
  await dialog.getByRole("button", { name: "Sign off" }).click();
  await expect(dialog).toBeHidden();
  await expect(consumers(admin).getByRole("heading", { level: 3 })).toHaveText(["kestrel-game"]);

  await admin.goto("/p/kestrel?state=all");
  await expect(
    admin.getByRole("navigation", { name: "States" }).getByRole("link", { name: /Left the game/ }),
  ).toHaveText(/Left the game\s*1/);
  await admin.goto("/p/kestrel?state=left_game");
  await expect(rows(admin)).toHaveAttribute("data-cast-row", "Old");
  await admin.goto("/p/kestrel?state=in_game");
  await expect(rows(admin)).toHaveAttribute("data-cast-row", "Hero");

  // The asset's page names the lines per consumer.
  await admin.goto("/p/kestrel/a/old");
  const inGame = admin.getByRole("region", { name: "In the game" });
  await expect(inGame.getByText("moon-game · sprites/old.png")).toBeVisible();
  await expect(inGame.getByText(/until/)).toBeVisible();
});

test("an editor sees the consumers, but no “Sign off”", async ({ page, baseURL, openAs }) => {
  const editor = await openAs(await twoConsumers(page, baseURL, "editor"));
  await editor.goto("/p/kestrel/settings");
  await expect(consumers(editor).getByRole("heading", { level: 3 })).toHaveText([
    "kestrel-game",
    "moon-game",
  ]);
  await expect(editor.getByRole("button", { name: /Sign off/ })).toHaveCount(0);
  await expect(editor.getByRole("region", { name: "Members" })).toHaveCount(0);
});

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the cast fits the phone, also expanded", async ({ page, baseURL }) => {
    await castProject(page, baseURL);
    await page.goto("/p/kestrel?state=all");
    await expect(rows(page)).toHaveCount(5);
    await expectPhoneFit(page, "cast");

    await castRowMenu(page, "Hero", "History");
    await expect(page.getByRole("region", { name: "History of Hero" })).toBeVisible();
    await expectPhoneFit(page, "cast with an open row");

    await page.goto("/p/moon-base");
    await expect(page.getByRole("note")).toBeVisible();
    await expectPhoneFit(page, "cast without sync");
  });

  test("the consumers in the settings and the sign-off confirmation fit the phone", async ({
    page,
    baseURL,
  }) => {
    // The global admin: `openAs` opens a context without the phone's dimensions.
    await twoConsumers(page, baseURL);
    const admin = page;
    await admin.goto("/p/kestrel/settings");
    await expect(consumers(admin).getByRole("heading", { level: 3 })).toHaveCount(2);
    await expectPhoneFit(admin, "consumers");

    await admin.getByRole("button", { name: "Sign off moon-game" }).click();
    await expect(admin.getByRole("dialog", { name: "Sign off moon-game?" })).toBeVisible();
    await expectPhoneFit(admin, "sign-off confirmation");

    await admin.goto("/p/kestrel/a/hero");
    await expect(admin.getByRole("region", { name: "In the game" })).toBeVisible();
    await expectPhoneFit(admin, "asset in the game");
  });
});

test("cleanup (ADR 0027): “Left the game” to the trash at once, with confirmation; without sync there is no button", async ({
  page,
  baseURL,
}) => {
  await castProject(page, baseURL);
  await page.goto("/p/kestrel?state=left_game");
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Old");
  await page.getByRole("button", { name: "Move 1 to trash" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Move 1 asset that left the game to the trash?");
  await dialog.getByRole("button", { name: "Move 1 to trash" }).click();
  await expect(dialog).toBeHidden();
  await expect(states(page).getByRole("link", { name: /Left the game/ })).toHaveText(/0/);
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /to trash/ })).toHaveCount(0);

  // "Never in game": Sketch goes, the new Boom stays new.
  await states(page)
    .getByRole("link", { name: /Never in game/ })
    .click();
  await page.getByRole("button", { name: "Move 1 to trash" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Move 1 to trash" }).click();
  await expect(states(page).getByRole("link", { name: /New/ })).toHaveText(/1/);

  // Without sync everything is "Inventory", not "never in game".
  await apiAs(page.context(), "PUT", "/api/v1/projects/moon-base/seen", {
    until: new Date().toISOString(),
  });
  await page.goto("/p/moon-base?state=never");
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Briefing");
  await expect(page.getByRole("button", { name: /to trash/ })).toHaveCount(0);
});

test("needed for (ADR 0028): mark on the row, a state of its own, protected from cleanup; the asset page shows the purpose", async ({
  page,
  baseURL,
}) => {
  await castProject(page, baseURL);
  await page.goto("/p/kestrel?state=never");
  await expect(states(page).getByRole("link", { name: /Needed/ })).toHaveCount(0);
  await castRowMenu(page, "Sketch", "Needed for …");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Purpose").fill("itch");
  await dialog.getByRole("button", { name: "Mark" }).click();
  await expect(dialog).toBeHidden();

  await expect(states(page).getByRole("link", { name: /Needed/ })).toHaveText(/1/);
  await expect(states(page).getByRole("link", { name: /Never in game/ })).toHaveText(/0/);
  await expect(page.getByRole("button", { name: /to trash/ })).toHaveCount(0);
  await states(page)
    .getByRole("link", { name: /Needed/ })
    .click();
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Sketch");
  await expect(rows(page).getByText("for itch")).toBeVisible();

  await rows(page).getByRole("link", { name: "Sketch" }).click();
  await expect(page.getByText("for itch")).toBeVisible();
  await expect(page.getByRole("button", { name: "Move to trash" })).toHaveCount(0);
});
