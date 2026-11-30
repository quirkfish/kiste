import { unwrap } from "@kiste/api";
import type { ProjectRole } from "@kiste/core";
import type { Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { apiAs, inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit, hitRow } from "./helpers.ts";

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

  // „Open the question“ an Ziel führt zu dem, was es warten lässt: der Seite des Laufs, nicht dem Asset.
  await page
    .locator('main [data-cast-row="Ziel"]')
    .getByRole("link", { name: "Open the question" })
    .click();
  await expect(page).toHaveURL(/\/p\/kritzel\/sets\/ziel-lauf-1$/);
  await expect(page.getByRole("list", { name: "Candidates" })).toBeVisible();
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
  // Der Hinweis ist eine schmale Zeile; „Set up“ klappt auf, wie man den Abgleich einschaltet.
  const hint = page.getByRole("note", { name: "Not synced with the game yet" });
  await hint.getByRole("button", { name: "Set up" }).click();
  await expect(hint).toContainText("kiste init");
  await expect(hint).toContainText("kiste sync");
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Briefing");
  // „Hide“ merkt sich der Browser je Benutzer und Projekt: Nach dem Neuladen bleibt der Hinweis weg.
  await hint.getByRole("button", { name: "Hide" }).click();
  await expect(hint).toHaveCount(0);
  await page.reload();
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Briefing");
  await expect(page.getByRole("note", { name: "Not synced with the game yet" })).toHaveCount(0);
  // Das Suchfeld springt mit ↵ in die Bibliothek, mit dem Projekt als Filter und dem Begriff.
  const field = page.getByRole("searchbox", { name: "Search the library in Moon Base" });
  await field.fill("brief");
  await field.press("Enter");
  await expect(page).toHaveURL(/\/bibliothek\?project=moon-base&q=brief$/);
  await expect(hitRow(page, "Briefing")).toBeVisible();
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

/**
 * „Kritzel“, für das zwei Spiele melden (ADR 0026): `kritzel-spiel` benutzt Held, `moon-spiel` Alt. Mit `member` wird der
 * Mensch dieser Rolle Mitglied; das Ergebnis sind seine Zugangsdaten.
 */
async function twoConsumers(page: Page, baseURL: string, member: ProjectRole = "project_admin") {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Kritzel");
  await data.createImage("kritzel", "Held");
  await data.createImage("kritzel", "Alt");
  const sync = async (consumer: string, asset: string) =>
    unwrap(
      await data.client.api.PUT("/projects/{project}/usage", {
        params: { path: { project: "kritzel" } },
        body: { consumer, entries: [{ asset, version: 1, path: `sprites/${asset}.png` }] },
      }),
    );
  await sync("kritzel-spiel", "held");
  await sync("moon-spiel", "alt");
  const person = ROLE_USERS[member];
  await inviteMember(baseURL, { ...person, memberships: [{ project: "kritzel", role: member }] });
  return person;
}

const consumers = (page: Page) =>
  page.getByRole("region", { name: "Consumers" }).getByRole("list", { name: "Consumers" });

test("zwei Verbraucher: die Zeile nennt ihren, ein Projekt-Admin meldet einen ab, dessen Asset ist nicht mehr im Spiel", async ({
  page,
  baseURL,
  openAs,
}) => {
  const admin = await openAs(await twoConsumers(page, baseURL, "project_admin"));
  // Alles bis hierher hat er gesehen: Sonst stünden beide unter „Neu“, das vor den Spiel-Zuständen kommt.
  const seen = await apiAs(admin.context(), "PUT", "/api/v1/projects/kritzel/seen", {
    until: new Date().toISOString(),
  });
  expect(seen.status()).toBe(200);
  await admin.goto("/p/kritzel?state=in_game");
  await expect(rows(admin)).toHaveCount(2);
  await expect(
    admin.locator('main [data-cast-row="Held"]').getByText("kritzel-spiel · sprites/held.png"),
  ).toBeVisible();
  await expect(
    admin.locator('main [data-cast-row="Alt"]').getByText("moon-spiel · sprites/alt.png"),
  ).toBeVisible();

  await admin
    .getByRole("navigation", { name: "Project views" })
    .getByRole("link", { name: "Settings" })
    .click();
  await expect(consumers(admin).getByRole("heading", { level: 3 })).toHaveText([
    "kritzel-spiel",
    "moon-spiel",
  ]);
  await expect(consumers(admin).getByText("1 file in the game", { exact: false })).toHaveCount(2);
  await admin.getByRole("button", { name: "Sign off moon-spiel" }).click();
  const dialog = admin.getByRole("dialog", { name: "Sign off moon-spiel?" });
  await expect(dialog).toContainText("no longer count as in the game");
  await dialog.getByRole("button", { name: "Sign off" }).click();
  await expect(dialog).toBeHidden();
  await expect(consumers(admin).getByRole("heading", { level: 3 })).toHaveText(["kritzel-spiel"]);

  await admin.goto("/p/kritzel?state=all");
  await expect(
    admin.getByRole("navigation", { name: "States" }).getByRole("link", { name: /Left the game/ }),
  ).toHaveText(/Left the game\s*1/);
  await admin.goto("/p/kritzel?state=left_game");
  await expect(rows(admin)).toHaveAttribute("data-cast-row", "Alt");
  await admin.goto("/p/kritzel?state=in_game");
  await expect(rows(admin)).toHaveAttribute("data-cast-row", "Held");

  // Die Seite des Assets nennt die Zeilen je Verbraucher.
  await admin.goto("/p/kritzel/a/alt");
  const inGame = admin.getByRole("region", { name: "In the game" });
  await expect(inGame.getByText("moon-spiel · sprites/alt.png")).toBeVisible();
  await expect(inGame.getByText(/until/)).toBeVisible();
});

test("ein Bearbeiter sieht die Verbraucher, aber kein „Abmelden“", async ({
  page,
  baseURL,
  openAs,
}) => {
  const editor = await openAs(await twoConsumers(page, baseURL, "editor"));
  await editor.goto("/p/kritzel/settings");
  await expect(consumers(editor).getByRole("heading", { level: 3 })).toHaveText([
    "kritzel-spiel",
    "moon-spiel",
  ]);
  await expect(editor.getByRole("button", { name: /Sign off/ })).toHaveCount(0);
  await expect(editor.getByRole("region", { name: "Members" })).toHaveCount(0);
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

  test("die Verbraucher in den Einstellungen und die Rückfrage zum Abmelden passen aufs Handy", async ({
    page,
    baseURL,
  }) => {
    // Der globale Admin: `openAs` öffnet einen Kontext ohne die Maße des Handys.
    await twoConsumers(page, baseURL);
    const admin = page;
    await admin.goto("/p/kritzel/settings");
    await expect(consumers(admin).getByRole("heading", { level: 3 })).toHaveCount(2);
    await expectPhoneFit(admin, "consumers");

    await admin.getByRole("button", { name: "Sign off moon-spiel" }).click();
    await expect(admin.getByRole("dialog", { name: "Sign off moon-spiel?" })).toBeVisible();
    await expectPhoneFit(admin, "sign-off confirmation");

    await admin.goto("/p/kritzel/a/held");
    await expect(admin.getByRole("region", { name: "In the game" })).toBeVisible();
    await expectPhoneFit(admin, "asset in the game");
  });
});

test("Aufräumen (ADR 0027): „Nicht mehr im Spiel“ auf einmal in den Papierkorb, mit Rückfrage; ohne Abgleich gibt es den Knopf nicht", async ({
  page,
  baseURL,
}) => {
  await castProject(page, baseURL);
  await page.goto("/p/kritzel?state=left_game");
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Alt");
  await page.getByRole("button", { name: "Move 1 to trash" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Move 1 asset that left the game to the trash?");
  await dialog.getByRole("button", { name: "Move 1 to trash" }).click();
  await expect(dialog).toBeHidden();
  await expect(states(page).getByRole("link", { name: /Left the game/ })).toHaveText(/0/);
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /to trash/ })).toHaveCount(0);

  // „Nie im Spiel“: Skizze geht, das neue Boom bleibt neu.
  await states(page)
    .getByRole("link", { name: /Never in game/ })
    .click();
  await page.getByRole("button", { name: "Move 1 to trash" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Move 1 to trash" }).click();
  await expect(states(page).getByRole("link", { name: /New/ })).toHaveText(/1/);

  // Ohne Abgleich ist alles „Bestand“, nicht „nie im Spiel“.
  await apiAs(page.context(), "PUT", "/api/v1/projects/moon-base/seen", {
    until: new Date().toISOString(),
  });
  await page.goto("/p/moon-base?state=never");
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Briefing");
  await expect(page.getByRole("button", { name: /to trash/ })).toHaveCount(0);
});

test("Gebraucht für (ADR 0028): an der Zeile markieren, eigener Schalter, vor dem Aufräumen geschützt; die Asset-Seite zeigt den Zweck", async ({
  page,
  baseURL,
}) => {
  await castProject(page, baseURL);
  await page.goto("/p/kritzel?state=never");
  await expect(states(page).getByRole("link", { name: /Needed/ })).toHaveCount(0);
  await rows(page).getByRole("button", { name: "“Skizze”: needed for …" }).click();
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
  await expect(rows(page)).toHaveAttribute("data-cast-row", "Skizze");
  await expect(rows(page).getByText("for itch")).toBeVisible();

  await rows(page).getByRole("link", { name: "Skizze" }).click();
  await expect(page.getByText("for itch")).toBeVisible();
  await expect(page.getByRole("button", { name: "Move to trash" })).toHaveCount(0);
});
