import { ADMIN_TOKEN, expect, test } from "./fixtures.ts";
import { projectNav } from "./helpers.ts";

// Zugangsdaten nur für den Wegwerf-Server dieses Tests.
const USER = { name: "E2E Admin", handle: "e2e-admin", password: "e2e-password-1234" };

test("first run: set up, sign out, sign in, create a project", async ({ page }) => {
  // Nach der Anmeldung steht die Bibliothek da (die Startseite leitet dorthin); Projekte legt man unter /projekte an.
  const libraryHeading = page.getByRole("heading", { name: "Library", level: 1 });

  // Ein frischer Server hat noch keinen Benutzer: Die App führt zur Einrichtung.
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel("Admin token").fill(ADMIN_TOKEN);
  await page.getByLabel("Name", { exact: true }).fill(USER.name);
  await page.getByLabel("Handle").fill(USER.handle);
  await page.getByLabel("Password", { exact: true }).fill(USER.password);
  await page.getByLabel("Repeat password").fill(USER.password);
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(libraryHeading).toBeVisible();
  await expect(page).toHaveURL(/\/bibliothek$/);

  await page.getByRole("button", { name: "User menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  // Die Sitzung ist wirklich weg: Die Startseite verlangt wieder die Anmeldung.
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);

  await page.getByLabel("Handle").fill(USER.handle);
  await page.getByLabel("Password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(libraryHeading).toBeVisible();

  await projectNav(page).getByRole("link", { name: "Manage" }).click();
  await expect(page).toHaveURL(/\/projekte$/);
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Name").fill("Moon Base");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  // Das neue Projekt steht in der Seitenleiste als Filter der Bibliothek, mit dem Slug aus dem Namen in der Adresse.
  const link = projectNav(page).getByRole("link", { name: "Moon Base" });
  await expect(link).toHaveAttribute("href", "/bibliothek?project=moon-base");
});
