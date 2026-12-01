import type { Locator, Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetTab, hitRow, libraryFilters } from "./helpers.ts";

const panel = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const card = hitRow;
/** Taps (on the phone) or clicks the button. */
const press = (button: Locator, phone: boolean) => (phone ? button.tap() : button.click());

/**
 * The whole flow: comment (with @ completion by keyboard), reply, resolve; in the list the card shows "open comments"
 * until the last one is resolved. The same steps run on the desktop and on the phone (375 px, by tap).
 */
async function commentReplyResolve(page: Page, baseURL: string, phone: boolean) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createNote("moon-base", "Brief");
  // The project's members and the agents are suggested; the admin is not a member here.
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
  // The "Comments" tab (ADR 0029): below the viewer on the phone, next to it on the desktop.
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

  // Comment: @ and a few letters bring up the list, arrows and Enter pick, the text stays behind it.
  await press(comments.getByRole("button", { name: /Write a comment/ }), phone);
  const editor = comments.getByRole("combobox", { name: "New comment" });
  await expect(editor).toBeFocused();
  await editor.fill("Please ");
  await editor.pressSequentially("@comf");
  const option = page.getByRole("option", { name: /ComfyUI/ });
  await expect(option).toBeVisible();
  if (phone) {
    const rect = await option.boundingBox();
    expect(rect && rect.x >= 0 && rect.x + rect.width <= 375).toBe(true);
  }
  await editor.press("ArrowDown");
  await editor.press("Enter");
  await expect(editor).toHaveValue("Please @comfy-bot ");
  await editor.pressSequentially("check the **edges**");
  await press(comments.getByRole("button", { name: "Comment", exact: true }), phone);

  const thread = comments.getByRole("listitem").filter({ hasText: "edges" });
  await expect(thread.getByText("E2E Admin")).toBeVisible();
  await expect(thread.locator("strong", { hasText: "edges" })).toBeVisible();
  // The mention is highlighted text, not a link.
  await expect(thread.locator(".mention", { hasText: "@comfy-bot" })).toBeVisible();
  await expect(thread.getByRole("link")).toHaveCount(0);
  await expect(editor).toBeHidden();

  // Reply.
  await press(thread.getByRole("button", { name: "Reply", exact: true }), phone);
  await comments.getByRole("combobox", { name: "Reply" }).fill("Done, next version follows");
  await press(thread.getByRole("button", { name: "Reply", exact: true }), phone);
  await expect(
    thread.getByRole("list", { name: "Replies" }).getByText("Done, next version follows"),
  ).toBeVisible();
  if (phone) expect(await overflows()).toBe(false);

  // The library card shows the open comment (also after reloading: the count comes from the server). It is reached
  // through the project page, without reloading.
  const backToProject = async () => {
    await page.getByRole("main").getByRole("link", { name: "Moon Base" }).click();
    await page.getByRole("searchbox", { name: "Search the library in Moon Base" }).press("Enter");
  };
  await backToProject();
  await expect(card(page, "Brief").getByText("1 open comment")).toBeVisible();
  await page.reload();
  await expect(card(page, "Brief").getByText("1 open comment")).toBeVisible();
  // The filters are behind the "Filters" button (a popover on the desktop, a sheet on the phone).
  await (await libraryFilters(page)).getByRole("checkbox", { name: "With open comments" }).check();
  await expect(page).toHaveURL(/openComments=true/);
  await page.keyboard.press("Escape");
  await expect(card(page, "Brief")).toBeVisible();

  // Resolve: there is no later version, so one tap is enough. The thread moves to "resolved".
  await card(page, "Brief").getByRole("link", { name: "Brief", exact: true }).click();
  await assetTab(page, "Comments");
  await press(
    comments
      .getByRole("listitem")
      .filter({ hasText: "edges" })
      .getByRole("button", { name: "Resolve" }),
    phone,
  );
  await expect(comments.getByText("edges")).toBeHidden();
  await press(comments.getByRole("button", { name: "1 resolved thread" }), phone);
  await expect(comments.getByText("Resolved by")).toBeVisible();
  await expect(comments.getByText("edges")).toBeVisible();

  // In the list the badge is gone without reloading; with the filter nothing is left.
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
  await data.createComment(hull.id, "The hull is too dark", { version: 1 });
  await data.createComment(hull.id, "Logo sits well", { version: 2 });
  const comments = panel(page, "Comments");

  // The current version 2 shows only its comment; the one on version 1 shows as a notice.
  await page.goto("/p/moon-base/a/hull?tab=comments");
  await expect(comments.getByText("Logo sits well")).toBeVisible();
  await expect(comments.getByText("The hull is too dark")).toBeHidden();
  await expect(comments.getByText("1 open thread on other versions.")).toBeVisible();
  await expect(comments.getByText("Admin token")).toBeVisible(); // the comment came with the admin token

  await comments.getByRole("checkbox", { name: "All versions" }).check();
  await expect(comments.getByText("The hull is too dark")).toBeVisible();
  await comments.getByRole("checkbox", { name: "All versions" }).uncheck();

  // Version 1 through the version strip below the stage (the tab stays): its thread is there; it is resolved with the
  // version that fixes it.
  await page
    .getByRole("navigation", { name: "Version strip" })
    .getByRole("link", { name: /^v1/ })
    .click();
  await expect(page).toHaveURL(/[?&]v=1(&|$)/);
  await expect(page).toHaveURL(/[?&]tab=comments(&|$)/);
  const thread = comments.getByRole("listitem").filter({ hasText: "too dark" });
  await expect(thread).toBeVisible();
  await thread.getByRole("button", { name: "Resolve" }).click();
  await thread.getByLabel("Fixed in").selectOption({ label: "Version 2" });
  await thread.getByRole("button", { name: "Resolve", exact: true }).click();
  await expect(comments.getByText("too dark")).toBeHidden();
  await comments.getByRole("button", { name: "1 resolved thread" }).click();
  const done = comments.getByRole("listitem").filter({ hasText: "too dark" });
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

  // The page starts on the "Details" tab: the shortcut still works and opens "Comments" (ADR 0029).
  await page.goto("/p/moon-base/a/hull");
  await expect(comments).toBeHidden();

  // In input fields c is a letter.
  const tag = page.getByLabel("Add tag");
  await tag.focus();
  await page.keyboard.press("c");
  await expect(tag).toHaveValue("c");
  await expect(editor).toBeHidden();
  // On the viewer stage the keys belong to the viewer.
  const stage = page.getByRole("application", { name: "Image view: Hull" });
  await stage.focus();
  await page.keyboard.press("c");
  await expect(editor).toBeHidden();
  await page.keyboard.press("Shift+?");
  await expect(page.getByRole("dialog")).toBeHidden();

  // On the page c opens the editor, and the character does not land in the field.
  await page.locator("h1").click();
  await page.keyboard.press("c");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("");
  await expect(page.getByRole("tab", { name: /^Comments/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page).toHaveURL(/\?tab=comments$/);
  await editor.fill("Two words");
  await page.keyboard.press("c");
  await expect(editor).toHaveValue("Two wordsc");

  // ? shows the page's shortcuts; Esc closes the dialog.
  await editor.fill("");
  await page.locator("h1").click();
  await page.keyboard.press("Shift+?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.getByText("Write a comment")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
});
