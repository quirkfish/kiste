import { ADMIN_TOKEN, expect, test } from "./fixtures.ts";
import { projectNav } from "./helpers.ts";

// Credentials only for this test's throwaway server.
const USER = { name: "E2E Admin", handle: "e2e-admin", password: "e2e-password-1234" };

test("first run: set up, sign out, sign in, create a project", async ({ page }) => {
  // After signing in the start page is shown; the global admin also creates projects there (ADR 0029).
  const startHeading = page.getByRole("heading", { name: "Start", level: 1 });

  // A fresh server has no user yet: the app leads to setup.
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel("Admin token").fill(ADMIN_TOKEN);
  await page.getByLabel("Name", { exact: true }).fill(USER.name);
  await page.getByLabel("Username").fill(USER.handle);
  await page.getByLabel("Password", { exact: true }).fill(USER.password);
  await page.getByLabel("Repeat password").fill(USER.password);
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(startHeading).toBeVisible();
  await expect(page).toHaveURL(/\/$/);

  await page.getByRole("button", { name: "User menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  // The session is really gone: the home page requires signing in again.
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);

  await page.getByLabel("Username").fill(USER.handle);
  await page.getByLabel("Password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(startHeading).toBeVisible();

  // Without projects the start page says so and offers "New project".
  await expect(page.getByText("No projects yet")).toBeVisible();
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Name").fill("Moon Base");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  // The new project is still empty: it is a chip under "Empty" on the start page, with the slug from the name in the
  // address; the sidebar only counts it (ADR 0029).
  const link = page.getByRole("list", { name: "Empty" }).getByRole("link", { name: "Moon Base" });
  await expect(link).toHaveAttribute("href", "/p/moon-base");
  await expect(projectNav(page).getByRole("link", { name: "1 empty project" })).toBeVisible();
});
