import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { png } from "./png.ts";

// Deleting an archived project for good (ADR 0035): the danger action in the settings of an archived project, the
// dialog with counts and warnings, the typed slug, keyboard only; afterwards the start page without the project.

const image = () => new Blob([png(8, 8, () => [200, 30, 30, 255])], { type: "image/png" });

test("an admin deletes an archived project: counts, in-game warning, typed slug, then the start page", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  const project = await data.createProject("Moon Base");
  await data.createFile("moon-base", "Anchor", { path: "anchor.png", data: image() });
  const origin = { Origin: new URL(baseURL).origin };
  const synced = await page.request.put("/api/v1/projects/moon-base/usage", {
    headers: origin,
    data: { entries: [{ asset: "anchor", version: 1, path: "anchor.png" }] },
  });
  expect(synced.status()).toBe(200);

  // Active: no danger action.
  await page.goto("/p/moon-base/settings");
  const settings = page.getByRole("region", { name: "Project" });
  await expect(settings.getByRole("button", { name: "Archive Moon Base" })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Delete project…" })).toHaveCount(0);

  const archived = await page.request.post(`/api/v1/projects/${project.id}/archive`, {
    headers: origin,
  });
  expect(archived.status()).toBe(200);
  await page.reload();
  const open = settings.getByRole("button", { name: "Delete project…" });
  await open.focus();
  await page.keyboard.press("Enter");

  const dialog = page.getByRole("dialog", { name: "Delete “Moon Base” for good?" });
  await expect(dialog.getByText("1 asset", { exact: true })).toBeVisible();
  await expect(dialog.getByText("1 version", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText("1 asset is still in the game");
  await expect(dialog.getByRole("alert")).toContainText("Anchor");

  const submit = dialog.getByRole("button", { name: "Delete for good" });
  await expect(submit).toBeDisabled();
  const input = dialog.getByLabel("Type the project's address moon-base to confirm");
  await input.focus();
  await page.keyboard.type("moon-bas");
  await expect(submit).toBeDisabled();
  await page.keyboard.type("e");
  await expect(submit).toBeEnabled();
  await page.keyboard.press("Enter");

  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Moon Base")).toHaveCount(0);
  const gone = await page.request.get("/api/v1/projects/moon-base");
  expect(gone.status()).toBe(404);
});
