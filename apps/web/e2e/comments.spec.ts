import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetTab, hitRow, libraryFilters } from "./helpers.ts";

const panel = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const card = hitRow;
/** Die Schaltfläche tippen (auf dem Handy) oder anklicken. */
const press = (button: Locator, phone: boolean) => (phone ? button.tap() : button.click());

/**
 * Der ganze Weg aus dem Ticket: kommentieren (mit @-Vervollständigung per Tastatur), antworten, erledigen; in der Liste
 * zeigt die Karte „offene Kommentare“, bis der letzte erledigt ist. Dieselben Schritte laufen am Desktop und auf dem
 * Handy (375 px, per Tipp).
 */
async function commentReplyResolve(page: Page, baseURL: string, phone: boolean) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createNote("moon-base", "Brief");
  // Vorgeschlagen werden die Mitglieder des Projekts und die Agenten (#194); der Admin ist hier kein Mitglied.
  await data.createAgent("comfy-bot", "ComfyUI");
  const comments = panel(page, "Comments");
  const overflows = () =>
    page.evaluate(() => {
      const main = document.querySelector("main");
      return !main || main.scrollWidth > main.clientWidth;
    });

  await page.goto("/bibliothek?project=moon-base");
  await expect(card(page, "Brief")).toBeVisible();
  await expect(card(page, "Brief").getByText(/open comment/)).toBeHidden();

  await page.goto("/p/moon-base/a/brief?tab=comments");
  await expect(comments.getByText("No comments on version 1 yet.")).toBeVisible();
  // Der Reiter „Kommentare“ (ADR 0029): auf dem Handy unter dem Viewer, am Desktop daneben.
  await expect(page.getByRole("region", { name: "Text viewer" })).toBeVisible();
  const [viewer, box] = await Promise.all([
    page.getByRole("region", { name: "Text viewer" }).boundingBox(),
    comments.boundingBox(),
  ]);
  if (phone) {
    expect(viewer && box && viewer.y < box.y).toBe(true);
    expect(await overflows()).toBe(false);
  } else {
    expect(viewer && box && viewer.x < box.x).toBe(true);
  }

  // Kommentieren: Mit @ und ein paar Buchstaben kommt die Liste, Pfeile und Enter wählen, der Text bleibt dahinter.
  await press(comments.getByRole("button", { name: /Write a comment/ }), phone);
  const editor = comments.getByRole("combobox", { name: "New comment" });
  await expect(editor).toBeFocused();
  await editor.fill("Bitte ");
  await editor.pressSequentially("@comf");
  const option = page.getByRole("option", { name: /ComfyUI/ });
  await expect(option).toBeVisible();
  if (phone) {
    const rect = await option.boundingBox();
    expect(rect && rect.x >= 0 && rect.x + rect.width <= 375).toBe(true);
  }
  await editor.press("ArrowDown");
  await editor.press("Enter");
  await expect(editor).toHaveValue("Bitte @comfy-bot ");
  await editor.pressSequentially("die **Kanten** prüfen");
  await press(comments.getByRole("button", { name: "Comment", exact: true }), phone);

  const thread = comments.getByRole("listitem").filter({ hasText: "Kanten" });
  await expect(thread.getByText("E2E Admin")).toBeVisible();
  await expect(thread.locator("strong", { hasText: "Kanten" })).toBeVisible();
  // Die Erwähnung ist hervorgehobener Text, kein Link.
  await expect(thread.locator(".mention", { hasText: "@comfy-bot" })).toBeVisible();
  await expect(thread.getByRole("link")).toHaveCount(0);
  await expect(editor).toBeHidden();

  // Antworten.
  await press(thread.getByRole("button", { name: "Reply", exact: true }), phone);
  await comments.getByRole("combobox", { name: "Reply" }).fill("Erledigt, nächste Version folgt");
  await press(thread.getByRole("button", { name: "Reply", exact: true }), phone);
  await expect(
    thread.getByRole("list", { name: "Replies" }).getByText("Erledigt, nächste Version folgt"),
  ).toBeVisible();
  if (phone) expect(await overflows()).toBe(false);

  // Die Karte in der Bibliothek zeigt den offenen Kommentar (auch nach dem Neuladen: Der Zähler kommt vom Server). Dorthin
  // geht es über die Projektseite, ohne Neuladen.
  const backToProject = async () => {
    await page.getByRole("main").getByRole("link", { name: "Moon Base" }).click();
    await page.getByRole("searchbox", { name: "Search the library in Moon Base" }).press("Enter");
  };
  await backToProject();
  await expect(card(page, "Brief").getByText("1 open comment")).toBeVisible();
  await page.reload();
  await expect(card(page, "Brief").getByText("1 open comment")).toBeVisible();
  // Die Filter liegen hinter dem Knopf „Filter“ (am Rechner ein Popover, auf dem Handy ein Blatt).
  await (await libraryFilters(page)).getByRole("checkbox", { name: "With open comments" }).check();
  await expect(page).toHaveURL(/openComments=true/);
  await page.keyboard.press("Escape");
  await expect(card(page, "Brief")).toBeVisible();

  // Erledigen: Es gibt keine spätere Version, also genügt ein Tipp. Der Thread wandert in „erledigt“.
  await card(page, "Brief").getByRole("link", { name: "Brief", exact: true }).click();
  await assetTab(page, "Comments");
  await press(
    comments
      .getByRole("listitem")
      .filter({ hasText: "Kanten" })
      .getByRole("button", { name: "Resolve" }),
    phone,
  );
  await expect(comments.getByText("Kanten")).toBeHidden();
  await press(comments.getByRole("button", { name: "1 resolved thread" }), phone);
  await expect(comments.getByText("Resolved by")).toBeVisible();
  await expect(comments.getByText("Kanten")).toBeVisible();

  // In der Liste ist die Marke weg, ohne Neuladen; mit dem Filter bleibt nichts übrig.
  await backToProject();
  await expect(card(page, "Brief")).toBeVisible();
  await expect(card(page, "Brief").getByText(/open comment/)).toBeHidden();
  await page.goto("/bibliothek?project=moon-base&openComments=true");
  await expect(page.getByText("No matching assets")).toBeVisible();
}

test("comments: comment, reply, resolve; the badge in the list disappears", async ({
  page,
  baseURL,
}) => {
  await commentReplyResolve(page, baseURL, false);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("comments: comment, reply, resolve with taps; the badge in the list disappears", async ({
    page,
    baseURL,
  }) => {
    await commentReplyResolve(page, baseURL, true);
  });
});

test("comments: threads per version, 'all versions', resolve with the fixing version", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const hull = await data.createImage("moon-base", "Hull");
  await data.addImageVersion(hull.id, "hull-v2.png", "second try");
  await data.createComment(hull.id, "Der Rumpf ist zu dunkel", { version: 1 });
  await data.createComment(hull.id, "Logo sitzt gut", { version: 2 });
  const comments = panel(page, "Comments");

  // Die aktuelle Version 2 zeigt nur ihren Kommentar; der von Version 1 steht als Hinweis da.
  await page.goto("/p/moon-base/a/hull?tab=comments");
  await expect(comments.getByText("Logo sitzt gut")).toBeVisible();
  await expect(comments.getByText("Der Rumpf ist zu dunkel")).toBeHidden();
  await expect(comments.getByText("1 open thread on other versions.")).toBeVisible();
  await expect(comments.getByText("Admin token")).toBeVisible(); // Der Kommentar kam mit dem Admin-Token

  await comments.getByRole("checkbox", { name: "All versions" }).check();
  await expect(comments.getByText("Der Rumpf ist zu dunkel")).toBeVisible();
  await comments.getByRole("checkbox", { name: "All versions" }).uncheck();

  // Version 1 über die Versionsleiste unter der Bühne (der Reiter bleibt): Dort steht ihr Thread; erledigt wird mit der
  // Version, die ihn behebt.
  await page
    .getByRole("navigation", { name: "Version strip" })
    .getByRole("link", { name: /^v1/ })
    .click();
  await expect(page).toHaveURL(/[?&]v=1(&|$)/);
  await expect(page).toHaveURL(/[?&]tab=comments(&|$)/);
  const thread = comments.getByRole("listitem").filter({ hasText: "zu dunkel" });
  await expect(thread).toBeVisible();
  await thread.getByRole("button", { name: "Resolve" }).click();
  await thread.getByLabel("Fixed in").selectOption({ label: "Version 2" });
  await thread.getByRole("button", { name: "Resolve", exact: true }).click();
  await expect(comments.getByText("zu dunkel")).toBeHidden();
  await comments.getByRole("button", { name: "1 resolved thread" }).click();
  const done = comments.getByRole("listitem").filter({ hasText: "zu dunkel" });
  await expect(done.getByText("fixed in")).toBeVisible();
  await expect(done.getByRole("link", { name: "Version 2" })).toHaveAttribute(
    "href",
    /\?v=2&tab=comments$/,
  );
});

test("comments: shortcut c opens the editor without typing, never inside inputs or the viewer stage; ? lists the shortcuts", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createImage("moon-base", "Hull");
  const comments = panel(page, "Comments");
  const editor = comments.getByRole("combobox", { name: "New comment" });

  // Die Seite beginnt im Reiter „Details“: Das Kürzel gilt trotzdem und öffnet „Kommentare“ (ADR 0029).
  await page.goto("/p/moon-base/a/hull");
  await expect(comments).toBeHidden();

  // In Eingabefeldern ist c ein Buchstabe.
  const tag = page.getByLabel("Add tag");
  await tag.focus();
  await page.keyboard.press("c");
  await expect(tag).toHaveValue("c");
  await expect(editor).toBeHidden();
  // Auf der Viewer-Bühne gehören die Tasten dem Viewer.
  const stage = page.getByRole("application", { name: "Image view: Hull" });
  await stage.focus();
  await page.keyboard.press("c");
  await expect(editor).toBeHidden();
  await page.keyboard.press("Shift+?");
  await expect(page.getByRole("dialog")).toBeHidden();

  // Auf der Seite öffnet c den Editor, und das Zeichen landet nicht im Feld.
  await page.locator("h1").click();
  await page.keyboard.press("c");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("");
  await expect(page.getByRole("tab", { name: /^Comments/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page).toHaveURL(/\?tab=comments$/);
  await editor.fill("Zwei Wörter");
  await page.keyboard.press("c");
  await expect(editor).toHaveValue("Zwei Wörterc");

  // ? zeigt die Kürzel der Seite; Esc schließt den Dialog.
  await editor.fill("");
  await page.locator("h1").click();
  await page.keyboard.press("Shift+?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.getByText("Write a comment")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
});
