import { unwrap } from "@kiste/api";
import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

/** Kopf der Detailseite mit dem Status der angezeigten Version. */
const head = (page: Page) => page.locator("main header").first();
/** Die Aktionen am Status der angezeigten Version. */
const actions = (page: Page, version: number) =>
  page.getByRole("group", { name: `Status of version ${version}` });

/**
 * Zweite Verwerfung mit veralteter Ansicht (#199): Die Seite zeigt eine Version in Prüfung; inzwischen verwirft das
 * Admin-Token sie mit Begründung A. Wer danach auf der veralteten Seite mit Begründung B verwirft, sieht den Hinweis samt
 * Begründung A statt „Unknown error“; B ist nicht gespeichert, und die Seite zeigt den echten Stand.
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

  // Jemand anderes verwirft zuerst; die Seite weiß davon nichts und zeigt weiter „Reject“.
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
  // Der Dialog bleibt mit dem Text offen.
  await expect(reason).toHaveValue("Wrong colour");

  // Geschlossen zeigt die Seite den echten Stand: verworfen, ohne „Reject“.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(head(page).getByText("Rejected", { exact: true })).toBeVisible();
  await expect(actions(page, 1).getByRole("button")).toHaveText([/^To review$/, /^Approve/]);

  // Auf dem Server steht nur die erste Begründung.
  const history = unwrap(
    await data.client.api.GET("/assets/{id}/status-history", {
      params: { path: { id: hull.id } },
    }),
  ).items;
  expect(history.filter((c) => c.to === "rejected").map((c) => c.reason)).toEqual([
    "Too dark, edges are jagged",
  ]);
});
