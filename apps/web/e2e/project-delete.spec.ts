import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { png } from "./png.ts";

// Deleting an archived project for good (ADR 0035): from the settings of an archived project (counts, in-game warning,
// one plain confirmation, keyboard only; afterwards the start page) and from the archived list on the start page (the
// list stays, the project disappears).

const image = () => new Blob([png(8, 8, () => [200, 30, 30, 255])], { type: "image/png" });

test("an admin deletes an archived project in its settings: counts, in-game warning, one confirmation, then the start page", async ({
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

  const dialog = page.getByRole("dialog", { name: "Delete project “Moon Base”?" });
  await expect(dialog.getByText(/^1 asset · 1 version/)).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText("1 asset is still in the game");
  await expect(dialog.getByRole("alert")).toContainText("Anchor");
  await expect(dialog.getByRole("textbox")).toHaveCount(0);

  const submit = dialog.getByRole("button", { name: "Delete", exact: true });
  await expect(submit).toBeEnabled();
  await submit.focus();
  await page.keyboard.press("Enter");

  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Moon Base")).toHaveCount(0);
  const gone = await page.request.get("/api/v1/projects/moon-base");
  expect(gone.status()).toBe(404);
});

test("an admin deletes an archived project from the archived list on the start page; the list stays", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  const origin = { Origin: new URL(baseURL).origin };
  for (const name of ["Old Stuff", "Older Stuff"]) {
    const project = await data.createProject(name);
    const archived = await page.request.post(`/api/v1/projects/${project.id}/archive`, {
      headers: origin,
    });
    expect(archived.status()).toBe(200);
  }

  await page.goto("/");
  const main = page.getByRole("main");
  await main.getByText("Archived (2)").click();
  await main.getByRole("button", { name: "Delete Old Stuff" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete project “Old Stuff”?" });
  await expect(dialog.getByText(/^0 assets/)).toBeVisible();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(main.getByText("Archived (1)")).toBeVisible();
  await expect(main.getByText("Old Stuff", { exact: true })).toHaveCount(0);
  await expect(main.getByText("Older Stuff", { exact: true })).toBeVisible();
  const gone = await page.request.get("/api/v1/projects/old-stuff");
  expect(gone.status()).toBe(404);
});
