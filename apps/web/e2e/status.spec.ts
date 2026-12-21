import type { Page } from "@playwright/test";
import { unwrap } from "@quirkfish/kiste-api";
import { COMFY_PNG, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetTab } from "./helpers.ts";

const panel = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** Header of the detail page with the status of the shown version. */
const head = (page: Page) => page.locator("main header").first();
/** The status actions of the shown version. */
const actions = (page: Page, version: number) =>
  page.getByRole("group", { name: `Status of version ${version}` });
const noOverflow = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector("main");
    return !!main && main.scrollWidth <= main.clientWidth;
  });

/**
 * The full flow: reject with a reason, the reason is visible (comment timeline and history), upload a new version: it
 * is a draft again, the rejected version stays rejected.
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
  // The reject button is gone; the focus was not lost but moved to the group.
  await expect(actions(page, 1).getByRole("button")).toHaveText([/^To review$/, /^Approve/]);
  await expect(actions(page, 1)).toBeFocused();

  // The reason is an entry of its own among the comments, with its author and without comment actions ...
  await assetTab(page, "Comments");
  const entry = panel(page, "Comments")
    .getByRole("listitem")
    .filter({ hasText: "Too dark, edges are jagged" });
  await expect(entry.getByText("E2E Admin")).toBeVisible();
  await expect(entry.getByText("set the status to")).toBeVisible();
  await expect(entry.getByRole("button")).toHaveCount(0);
  // ... and in the version's history.
  await assetTab(page, "Versions");
  const versions = panel(page, "Versions");
  await versions.getByText("Status history (1 change)").click();
  await expect(versions.getByText("Too dark, edges are jagged")).toBeVisible();
  await expect(versions.getByText("E2E Admin")).toBeVisible();

  // The server recorded the change with actor and reason too.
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

  // Upload a new version: it becomes the current one and is a draft again.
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
  // The rejected version 1 stays rejected; its entry does not belong to version 2, "All versions" shows it.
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
 * Offline, a decision does not pause (`NEVER_PAUSE`): "Approve" fails at once with a message instead of hanging in
 * "pending", and when the connection comes back no request is sent later; the status on the server stays.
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
  // Offline, the full-resolution image can fail too (its own alert); only the action's message is wanted here.
  await expect(
    page.getByRole("main").getByRole("alert").filter({ hasText: "No connection to the server." }),
  ).toHaveText("No connection to the server. Check your connection and try again.");
  await expect(head(page).getByText("Draft", { exact: true })).toBeVisible();
  await expect(actions(page, 1).getByRole("button", { name: "Approve" })).toBeEnabled();
  const offline = sent.length;
  expect(offline).toBeLessThanOrEqual(1);

  await page.context().setOffline(false);
  // The connection is back (the page loads again); a paused mutation would run now.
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

    // All actions are on screen (no sideways scrolling) and large enough to tap.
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
    await dialog.getByLabel("Reason (optional)").fill("Too long, please shorten");
    await dialog.getByRole("button", { name: "Reject", exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect(head(page).getByText("Rejected", { exact: true })).toBeVisible();
    await assetTab(page, "Comments");
    await expect(
      panel(page, "Comments").getByRole("listitem").filter({ hasText: "Too long, please shorten" }),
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

  // ? shows the page's shortcuts (those that apply now: approve only while the version is not approved yet).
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

  // In input fields and on the viewer stage they are letters.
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

  // j shows the previous, k the next version; at the edge k does nothing.
  await page.locator("h1").click();
  await page.keyboard.press("j");
  await expect(page).toHaveURL(/\?v=1$/);
  await expect(page.getByText("Showing version 1", { exact: true })).toBeVisible();
  await page.keyboard.press("j");
  await expect(page).toHaveURL(/\?v=1$/);
  await page.keyboard.press("k");
  await expect(page).toHaveURL(/\?v=2$/);
  await expect(page.getByText("Showing version 2 (current)")).toBeVisible();

  // a approves the shown version, without a dialog.
  await page.keyboard.press("a");
  await expect(head(page).getByText("Approved", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toBeHidden();

  // r opens the dialog; inside it r, a, j and k are text.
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
