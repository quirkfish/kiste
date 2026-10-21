import type { Page } from "@playwright/test";
import { ADMIN, setupAdmin } from "./data.ts";
import { inviteMember } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";

// Benutzerverwaltung und Konto-Seite (F-70, F-71, ADR 0017, #203): Ein Admin deaktiviert und aktiviert einen zweiten
// Menschen und macht ihn zum Admin, der einzige Admin kann sich selbst weder deaktivieren noch herabstufen, und jeder
// ändert auf der Konto-Seite Name und Passwort. Weitere Konten entstehen über die API (`inviteMember`), nicht über die
// Oberfläche.

const DORA = { handle: "dora", name: "Dora Nagel", password: "dora-password-1234" };

const card = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, level: 2 }) });

/** Meldet sich über die Anmeldeseite an. */
async function signIn(page: Page, handle: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Handle").fill(handle);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("an admin disables, enables and promotes another person; the only admin cannot demote themselves", async ({
  page,
  baseURL,
  visitor,
}) => {
  await setupAdmin(page);
  await inviteMember(baseURL, DORA);

  await page.goto("/admin/users");
  await expect(page.getByRole("heading", { name: "Users", level: 1 })).toBeVisible();
  // Der einzige Admin: Bei sich selbst gibt es weder Deaktivieren noch Entziehen.
  const self = card(page, ADMIN.name);
  await expect(self.getByText("You")).toBeVisible();
  await expect(self.getByText("Admin", { exact: true })).toBeVisible();
  await expect(self.getByRole("button")).toHaveCount(0);

  // Deaktivieren: Die Anmeldung der Person scheitert danach.
  const dora = card(page, DORA.name);
  await expect(dora.getByText("@dora")).toBeVisible();
  await dora.getByRole("button", { name: `Disable ${DORA.name}` }).click();
  const disable = page.getByRole("dialog", { name: `Disable ${DORA.name}?` });
  await disable.getByRole("button", { name: "Disable account" }).click();
  await expect(disable).toBeHidden();
  await expect(dora.getByText("Disabled")).toBeVisible();

  await signIn(visitor, DORA.handle, DORA.password);
  await expect(visitor.getByRole("alert")).toHaveText("Wrong handle or password");

  // Aktivieren: Jetzt klappt sie.
  await dora.getByRole("button", { name: `Enable ${DORA.name}` }).click();
  const enable = page.getByRole("dialog", { name: `Enable ${DORA.name}?` });
  await enable.getByRole("button", { name: "Enable account" }).click();
  await expect(enable).toBeHidden();
  await expect(dora.getByText("Disabled")).toHaveCount(0);

  await signIn(visitor, DORA.handle, DORA.password);
  await expect(visitor.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  await visitor.getByRole("button", { name: "User menu" }).click();
  await expect(visitor.getByRole("menuitem", { name: "Account" })).toBeVisible();
  await expect(visitor.getByRole("menuitem", { name: "Administration" })).toHaveCount(0);
  await visitor.keyboard.press("Escape");

  // Admin-Recht: Nach dem Neuladen sieht die Person die Verwaltung im Menü und die Seite.
  await dora.getByRole("button", { name: `Make ${DORA.name} an admin` }).click();
  const grant = page.getByRole("dialog", { name: `Make ${DORA.name} an admin?` });
  await grant.getByRole("button", { name: "Make admin" }).click();
  await expect(grant).toBeHidden();
  await expect(dora.getByText("Admin", { exact: true })).toBeVisible();
  await expect(
    dora.getByRole("button", { name: `Revoke admin rights of ${DORA.name}` }),
  ).toBeVisible();

  await visitor.reload();
  await visitor.getByRole("button", { name: "User menu" }).click();
  await visitor.getByRole("menuitem", { name: "Administration" }).click();
  await expect(visitor).toHaveURL(/\/admin\/users$/);
  await expect(visitor.getByRole("heading", { name: "Users", level: 1 })).toBeVisible();
  await expect(card(visitor, ADMIN.name)).toBeVisible();
});

test("account page: change the name and the password, then sign in with the new one", async ({
  page,
  visitor,
}) => {
  await setupAdmin(page);
  await page.goto("/");
  await page.getByRole("button", { name: "User menu" }).click();
  await page.getByRole("menuitem", { name: "Account" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole("heading", { name: "Account", level: 1 })).toBeVisible();

  await page.getByLabel("Name", { exact: true }).fill("Erika Admin");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Name saved.")).toBeVisible();
  await expect(page.getByRole("button", { name: "User menu" })).toContainText("Erika Admin");

  const password = "e2e-new-password-5678";
  await page.getByLabel("Current password").fill(ADMIN.password);
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Repeat new password").fill(password);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText(/^Password changed\./)).toBeVisible();

  await signIn(visitor, ADMIN.handle, ADMIN.password);
  await expect(visitor.getByRole("alert")).toHaveText("Wrong handle or password");
  await signIn(visitor, ADMIN.handle, password);
  await expect(visitor.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "User menu" })).toContainText("Erika Admin");
});
