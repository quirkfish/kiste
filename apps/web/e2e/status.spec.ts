import { unwrap } from "@kiste/api";
import type { Page } from "@playwright/test";
import { COMFY_PNG, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetTab } from "./helpers.ts";

const panel = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** Kopf der Detailseite mit dem Status der angezeigten Version. */
const head = (page: Page) => page.locator("main header").first();
/** Die Aktionen am Status der angezeigten Version. */
const actions = (page: Page, version: number) =>
  page.getByRole("group", { name: `Status of version ${version}` });
const noOverflow = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main");
    return !!main && main.scrollWidth <= main.clientWidth;
  });

/**
 * Der Weg aus dem Ticket: verwerfen mit Begründung, die Begründung ist sichtbar (Zeitleiste der Kommentare und Verlauf),
 * eine neue Version hochladen: Sie ist wieder ein Entwurf, die verworfene Version bleibt verworfen.
 */
test("status: reject with a reason, the reason shows, a new version starts as a draft again", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const hull = await data.createImage("moon-base", "Hull");
  await page.goto("/p/moon-base/a/hull");
  await expect(head(page).getByText("Draft", { exact: true })).toBeVisible();
  await expect(actions(page, 1).getByRole("button")).toHaveText([
    /^To review$/,
    /^Approve/,
    /^Reject/,
  ]);

  await actions(page, 1).getByRole("button", { name: "Reject" }).click();
  const dialog = page.getByRole("dialog", { name: "Reject version 1" });
  const reason = dialog.getByLabel("Reason (optional)");
  await expect(reason).toBeFocused();
  await reason.fill("Too dark, edges are jagged");
  await dialog.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(head(page).getByText("Rejected", { exact: true })).toBeVisible();
  // Der Verwerfen-Knopf ist weg; der Fokus ging nicht verloren, sondern auf die Gruppe.
  await expect(actions(page, 1).getByRole("button")).toHaveText([/^To review$/, /^Approve/]);
  await expect(actions(page, 1)).toBeFocused();

  // Die Begründung steht als eigener Eintrag zwischen den Kommentaren, mit Urheber und ohne Kommentar-Aktionen ...
  await assetTab(page, "Comments");
  const entry = panel(page, "Comments")
    .getByRole("listitem")
    .filter({ hasText: "Too dark, edges are jagged" });
  await expect(entry.getByText("E2E Admin")).toBeVisible();
  await expect(entry.getByText("set the status to")).toBeVisible();
  await expect(entry.getByRole("button")).toHaveCount(0);
  // ... und im Verlauf der Version.
  await assetTab(page, "Versions");
  const versions = panel(page, "Versions");
  await versions.getByText("Status history (1 change)").click();
  await expect(versions.getByText("Too dark, edges are jagged")).toBeVisible();
  await expect(versions.getByText("E2E Admin")).toBeVisible();

  // Auch der Server hat den Wechsel mit Akteur und Begründung festgehalten.
  const history = unwrap(
    await data.client.api.GET("/assets/{id}/status-history", {
      params: { path: { id: hull.id } },
    }),
  ).items;
  expect(history).toMatchObject([
    {
      version: 1,
      from: "draft",
      to: "rejected",
      reason: "Too dark, edges are jagged",
      actor: { handle: "e2e-admin" },
    },
  ]);

  // Neue Version hochladen: Sie wird die aktuelle und ist wieder ein Entwurf.
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Upload new version", exact: true }).click(),
  ]);
  await chooser.setFiles({ name: "hull-v2.png", mimeType: "image/png", buffer: COMFY_PNG });
  await page
    .getByRole("dialog", { name: "New version of Hull" })
    .getByRole("button", { name: "Upload", exact: true })
    .click();
  await expect(page.getByText("Showing version 2 (current)")).toBeVisible();
  await expect(head(page).getByText("Draft", { exact: true })).toBeVisible();
  await expect(actions(page, 2).getByRole("button")).toHaveText([
    /^To review$/,
    /^Approve/,
    /^Reject/,
  ]);
  // Die verworfene Version 1 bleibt verworfen; ihr Eintrag gehört nicht zu Version 2, „Alle Versionen“ zeigt ihn.
  const asset = unwrap(
    await data.client.api.GET("/assets/{id}", { params: { path: { id: hull.id } } }),
  );
  expect(asset).toMatchObject({ status: "draft", currentVersion: 2 });
  const stored = unwrap(
    await data.client.api.GET("/assets/{id}/versions/{n}", {
      params: { path: { id: hull.id, n: 1 } },
    }),
  );
  expect(stored.status).toBe("rejected");
  await assetTab(page, "Comments");
  const comments = panel(page, "Comments");
  await expect(comments.getByText("Too dark, edges are jagged")).toBeHidden();
  await comments.getByRole("checkbox", { name: "All versions" }).check();
  await expect(
    comments
      .getByRole("listitem")
      .filter({ hasText: "Too dark, edges are jagged" })
      .getByRole("link", { name: "Version 1" }),
  ).toHaveAttribute("href", /\?v=1&tab=comments$/);
});

/**
 * Offline pausiert eine Entscheidung nicht (#173, `NEVER_PAUSE`): „Approve“ scheitert sofort mit Meldung, statt in „läuft“
 * hängen zu bleiben, und kommt die Verbindung wieder, geht keine Anfrage nach; der Status auf dem Server bleibt.
 */
test("status: offline, approve fails at once with a message; back online, nothing is sent later", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const hull = await data.createImage("moon-base", "Hull");
  await page.goto("/p/moon-base/a/hull");
  await expect(head(page).getByText("Draft", { exact: true })).toBeVisible();

  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/versions/1/status")) {
      sent.push(request.url());
    }
  });

  await page.context().setOffline(true);
  await actions(page, 1).getByRole("button", { name: "Approve" }).click();
  // Offline kann auch das Bild in voller Auflösung scheitern (eigener Alert); gesucht ist nur die Meldung der Aktion.
  await expect(
    page.getByRole("main").getByRole("alert").filter({ hasText: "No connection to the server." }),
  ).toHaveText("No connection to the server. Check your connection and try again.");
  await expect(head(page).getByText("Draft", { exact: true })).toBeVisible();
  await expect(actions(page, 1).getByRole("button", { name: "Approve" })).toBeEnabled();
  const offline = sent.length;
  expect(offline).toBeLessThanOrEqual(1);

  await page.context().setOffline(false);
  // Die Verbindung ist zurück (die Seite lädt wieder); eine pausierte Mutation liefe jetzt nach.
  await page.waitForTimeout(500);
  expect(sent.length).toBe(offline);
  const asset = unwrap(
    await data.client.api.GET("/assets/{id}", { params: { path: { id: hull.id } } }),
  );
  expect(asset.status).toBe("draft");
  const history = unwrap(
    await data.client.api.GET("/assets/{id}/status-history", {
      params: { path: { id: hull.id } },
    }),
  ).items;
  expect(history).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("status: approve and reject are reachable with taps, nothing overflows", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Moon Base");
    await data.createNote("moon-base", "Brief");
    await page.goto("/p/moon-base/a/brief");
    await expect(head(page).getByText("Draft", { exact: true })).toBeVisible();

    // Alle Aktionen liegen im Bild (kein seitliches Scrollen) und sind groß genug zum Tippen.
    for (const name of ["To review", "Approve", "Reject"]) {
      const rect = await actions(page, 1).getByRole("button", { name }).boundingBox();
      expect(rect && rect.x >= 0 && rect.x + rect.width <= 375, name).toBe(true);
      expect(rect && rect.height >= 40, name).toBe(true);
    }
    expect(await noOverflow(page)).toBe(true);

    await actions(page, 1).getByRole("button", { name: "Approve" }).tap();
    await expect(head(page).getByText("Approved", { exact: true })).toBeVisible();
    await expect(actions(page, 1).getByRole("button")).toHaveText([/^To review$/, /^Reject/]);

    await actions(page, 1).getByRole("button", { name: "Reject" }).tap();
    const dialog = page.getByRole("dialog", { name: "Reject version 1" });
    const box = await dialog.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 375).toBe(true);
    expect(box && box.y >= 0 && box.y + box.height <= 812).toBe(true);
    await dialog.getByLabel("Reason (optional)").fill("Zu lang, bitte kürzen");
    await dialog.getByRole("button", { name: "Reject", exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect(head(page).getByText("Rejected", { exact: true })).toBeVisible();
    await assetTab(page, "Comments");
    await expect(
      panel(page, "Comments").getByRole("listitem").filter({ hasText: "Zu lang, bitte kürzen" }),
    ).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
  });
});

test("status: shortcuts a, r, j and k in a real browser; never inside inputs, the dialog or the viewer stage", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const hull = await data.createImage("moon-base", "Hull");
  await data.addImageVersion(hull.id, "hull-v2.png", "second try");
  await page.goto("/p/moon-base/a/hull");
  await expect(page.getByText("Showing version 2 (current)")).toBeVisible();

  // ? zeigt die Kürzel der Seite (die, die jetzt gelten: Freigeben ist es erst, wenn die Version noch nicht freigegeben ist).
  await page.locator("h1").click();
  await page.keyboard.press("Shift+?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  for (const text of [
    "Approve the shown version",
    "Reject the shown version (asks for a reason)",
    "Show the previous version",
    "Show the next version",
  ]) {
    await expect(help.getByText(text)).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();

  // In Eingabefeldern und auf der Viewer-Bühne sind es Buchstaben.
  const tag = page.getByLabel("Add tag");
  await tag.focus();
  await page.keyboard.type("arjk");
  await expect(tag).toHaveValue("arjk");
  await page.getByRole("application", { name: "Image view: Hull" }).focus();
  await page.keyboard.press("a");
  await page.keyboard.press("r");
  await page.keyboard.press("j");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page).toHaveURL(/\/a\/hull$/);
  await expect(head(page).getByText("Draft", { exact: true })).toBeVisible();

  // j zeigt die vorige, k die nächste Version; am Rand tut k nichts.
  await page.locator("h1").click();
  await page.keyboard.press("j");
  await expect(page).toHaveURL(/\?v=1$/);
  await expect(page.getByText("Showing version 1", { exact: true })).toBeVisible();
  await page.keyboard.press("j");
  await expect(page).toHaveURL(/\?v=1$/);
  await page.keyboard.press("k");
  await expect(page).toHaveURL(/\?v=2$/);
  await expect(page.getByText("Showing version 2 (current)")).toBeVisible();

  // a gibt die angezeigte Version frei, ohne Dialog.
  await page.keyboard.press("a");
  await expect(head(page).getByText("Approved", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toBeHidden();

  // r öffnet den Dialog; darin sind r, a, j und k Text.
  await page.keyboard.press("r");
  const dialog = page.getByRole("dialog", { name: "Reject version 2" });
  const reason = dialog.getByLabel("Reason (optional)");
  await expect(reason).toBeFocused();
  await page.keyboard.type("rajk");
  await expect(reason).toHaveValue("rajk");
  await expect(page).toHaveURL(/\?v=2$/);
  await expect(head(page).getByText("Approved", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
