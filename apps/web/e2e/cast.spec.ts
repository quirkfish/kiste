import { unwrap } from "@kiste/api";
import type { Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { apiAs, inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Die Projektseite ist die Besetzung (ADR 0025, Abschnitt 1, #349): jedes Asset einmal, nach seinem Zustand.

/**
 * „Kritzel“ mit je einem Asset in jedem der fünf Zustände für den Admin: Ziel wartet (ein Lauf eines Agenten ohne Favorit),
 * Boom ist neu (nach dem Durchgang angelegt), Held im Spiel, Alt nicht mehr im Spiel, Skizze nie. Dazu „Moon Base“ ohne
 * Abgleich mit einem Asset.
 */
async function castProject(page: Page, baseURL: string) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  await data.createProject("Moon Base");
  await data.createImage("kritzel", "Held");
  await data.createImage("kritzel", "Alt");
  await data.createNote("kritzel", "Skizze");
  await data.createImage("kritzel", "Ziel");
  await data.createNote("moon-base", "Briefing");

  // Abgleich mit dem Spiel wie `kiste sync`: erst Held und Alt, dann nur noch Held.
  const sync = async (entries: { asset: string; version: number; path: string }[]) =>
    unwrap(
      await data.client.api.PUT("/projects/{project}/usage", {
        params: { path: { project: "kritzel" } },
        body: { entries },
      }),
    );
  await sync([
    { asset: "held", version: 1, path: "sprites/held.png" },
    { asset: "alt", version: 1, path: "sprites/alt.png" },
  ]);
  await sync([{ asset: "held", version: 1, path: "sprites/held.png" }]);

  // Alles bis hierher hat der Admin gesehen; was danach kommt, ist neu.
  const seen = await apiAs(page.context(), "PUT", "/api/v1/projects/kritzel/seen", {
    until: new Date().toISOString(),
  });
  expect(seen.status()).toBe(200);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await data.createImage("kritzel", "Boom");
  const agent = await seedAsAgent(baseURL, "claude", "Claude");
  await agent.createCandidateSet("kritzel", "Ziel, Lauf 1", 2, { target: "kritzel/ziel" });
}

const states = (page: Page) => page.getByRole("navigation", { name: "States" });
const rows = (page: Page) => page.locator("main [data-cast-row]");

test("ein Projekt mit Assets in allen fünf Zuständen: Zahlen, Zeilen, ein Zustand filtert und steht in der Adresse", async ({
  page,
  baseURL,
}) => {
  await castProject(page, baseURL);
  await page.goto("/p/kritzel");
  await expect(page.getByRole("heading", { name: "Kritzel", level: 1 })).toBeVisible();

  await expect(states(page).getByRole("link")).toHaveText([
    /Waiting for you\s*1/,
    /New\s*1/,
    /In game\s*1/,
    /Left the game\s*1/,
    /Never in game\s*1/,
    /All\s*5/,
  ]);
  // Vorgewählt ist „Wartet auf dich“: das Ziel des Laufs, der Lauf selbst hat keine eigene Zeile.
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Ziel");
  await expect(rows(page).getByText("Candidates without a favorite")).toBeVisible();
  await expect(page.getByText(/Synced with the game: /)).toBeVisible();

  await states(page)
    .getByRole("link", { name: /In game/ })
    .click();
  await expect(page).toHaveURL(/\/p\/kritzel\?state=in_game$/);
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Held");
  await expect(rows(page).getByText("sprites/held.png")).toBeVisible();

  // „Alle“: jedes Asset genau einmal, der Lauf mit Ziel nie als eigene Zeile.
  await states(page).getByRole("link", { name: /All/ }).click();
  await expect(page).toHaveURL(/state=all/);
  await expect(rows(page)).toHaveCount(5);
  expect(await rows(page).evaluateAll((els) => els.map((el) => el.dataset.castRow))).toEqual([
    "Ziel",
    "Boom",
    "Held",
    "Alt",
    "Skizze",
  ]);
  await expect(page.locator('main [data-cast-row="Ziel, Lauf 1"]')).toHaveCount(0);
  await expect(
    page.locator('main [data-cast-row="Skizze"]').getByText("Not in game"),
  ).toBeVisible();
  await expect(page.locator('main [data-cast-row="Alt"]').getByText(/in game until/)).toBeVisible();

  // Aufklappen: die Versionen, die im Spiel markiert.
  await page.getByRole("button", { name: "History of Held" }).click();
  await expect(page).toHaveURL(/open=held/);
  const details = page.getByRole("region", { name: "History of Held" });
  await expect(details.getByRole("link", { name: "v1" })).toBeVisible();
  await expect(details.getByText("In game")).toBeVisible();

  // „Open in inbox“ an Ziel führt zum Eintrag, der es warten lässt: dem Lauf, nicht dem Asset.
  await page
    .locator('main [data-cast-row="Ziel"]')
    .getByRole("link", { name: "Open in inbox" })
    .click();
  await expect(page).toHaveURL(/\/\?entry=kritzel%2Fziel-lauf-1$/);
  await expect(
    page.getByRole("region", { name: "Entries" }).getByRole("link", { name: /^Ziel, Lauf 1/ }),
  ).toHaveAttribute("aria-current", "page");
});

test("ein Projekt ohne Abgleich zeigt „Bestand“ und den Hinweis", async ({ page, baseURL }) => {
  await castProject(page, baseURL);
  await page.goto("/p/moon-base");

  await expect(states(page).getByRole("link")).toHaveText([
    /Waiting for you\s*0/,
    /New\s*1/,
    /Inventory\s*0/,
    /All\s*1/,
  ]);
  const hint = page.getByRole("note");
  await expect(hint).toContainText("kiste init");
  await expect(hint).toContainText("kiste sync");
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Briefing");
  // Die bisherige Ansicht ist verlinkt.
  await page.getByRole("link", { name: "Search in the library" }).click();
  await expect(page).toHaveURL(/\/bibliothek\?project=moon-base$/);
});

test("ein Betrachter sieht die Seite", async ({ page, baseURL, openAs }) => {
  await castProject(page, baseURL);
  const viewer = ROLE_USERS.viewer;
  await inviteMember(baseURL, {
    ...viewer,
    memberships: [{ project: "kritzel", role: "viewer" }],
  });
  const own = await openAs(viewer);
  await own.goto("/p/kritzel?state=all");

  await expect(own.getByRole("heading", { name: "Kritzel", level: 1 })).toBeVisible();
  await expect(own.getByText("In this project you can only view.")).toBeVisible();
  // Der Reiter „Assets“ ist mit Zustand in der Adresse der aktive.
  await expect(
    own.getByRole("navigation", { name: "Project views" }).getByRole("link", { name: "Assets" }),
  ).toHaveAttribute("aria-current", "page");
  // Ein Betrachter entscheidet nicht: Für ihn wartet nichts, alles neu (kein Durchgang).
  await expect(states(own).getByRole("link", { name: /All/ })).toHaveText(/All\s*5/);
  await expect(rows(own)).toHaveCount(5);
  await expect(own.getByRole("button", { name: "Upload files" })).toHaveCount(0);
});

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("die Besetzung passt aufs Handy, auch aufgeklappt", async ({ page, baseURL }) => {
    await castProject(page, baseURL);
    await page.goto("/p/kritzel?state=all");
    await expect(rows(page)).toHaveCount(5);
    await expectPhoneFit(page, "cast");

    await page.getByRole("button", { name: "History of Held" }).click();
    await expect(page.getByRole("region", { name: "History of Held" })).toBeVisible();
    await expectPhoneFit(page, "cast with an open row");

    await page.goto("/p/moon-base");
    await expect(page.getByRole("note")).toBeVisible();
    await expectPhoneFit(page, "cast without sync");
  });
});
