import type { Page } from "@playwright/test";
import { unwrap } from "@quirkfish/kiste-api";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

/** Header of the detail page with the status of the shown version. */
const head = (page: Page) => page.locator("main header").first();
/** The status actions of the shown version. */
const actions = (page: Page, version: number) =>
  page.getByRole("group", { name: `Status of version ${version}` });

/**
 * Second rejection with a stale view: the page shows a version in review; meanwhile the admin token rejects it with
 * reason A. Whoever then rejects on the stale page with reason B sees the notice with reason A instead of "Unknown
 * error"; B is not stored, and the page shows the real state.
 */
test("already rejected: a stale page shows the existing reason instead of an unknown error", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  const hull = await data.createImage("moon-base", "Hull");
  const setStatus = (status: "review" | "rejected", reason?: string) =>
    data.client.api.POST("/assets/{id}/versions/{n}/status", {
      params: { path: { id: hull.id, n: 1 } },
      body: { status, reason },
    });
  unwrap(await setStatus("review"));

  await page.goto("/p/moon-base/a/hull");
  await expect(head(page).getByText("In review", { exact: true })).toBeVisible();
  await expect(actions(page, 1).getByRole("button", { name: "Reject" })).toBeVisible();

  // Someone else rejects first; the page knows nothing of it and keeps showing "Reject".
  unwrap(await setStatus("rejected", "Too dark, edges are jagged"));
  await expect(actions(page, 1).getByRole("button", { name: "Reject" })).toBeVisible();

  await actions(page, 1).getByRole("button", { name: "Reject" }).click();
  const dialog = page.getByRole("dialog", { name: "Reject version 1" });
  const reason = dialog.getByLabel("Reason (optional)");
  await reason.fill("Wrong colour");
  await dialog.getByRole("button", { name: "Reject", exact: true }).click();

  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("This version has already been rejected.");
  await expect(alert).toContainText("Reason given by Admin token: Too dark, edges are jagged");
  await expect(alert).not.toContainText("Unknown error");
  // The dialog stays open with the text.
  await expect(reason).toHaveValue("Wrong colour");

  // Closed, the page shows the real state: rejected, without "Reject".
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(head(page).getByText("Rejected", { exact: true })).toBeVisible();
  await expect(actions(page, 1).getByRole("button")).toHaveText([/^To review$/, /^Approve/]);

  // Only the first reason is stored on the server.
  const history = unwrap(
    await data.client.api.GET("/assets/{id}/status-history", {
      params: { path: { id: hull.id } },
    }),
  ).items;
  expect(history.filter((c) => c.to === "rejected").map((c) => c.reason)).toEqual([
    "Too dark, edges are jagged",
  ]);
});
