import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { inviteMember, type Person } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";

// Einladen und Reset-Links aus der Verwaltung (#204, F-71, ADR 0017): Der Admin arbeitet in der Seite des Tests über die
// Oberfläche, die eingeladene Person im anonymen Browser (`visitor`). Der Link kommt aus der einmaligen Anzeige des Dialogs.

const ANNA: Person = { handle: "anna", name: "Anna Berg", password: "anna-password-1234" };

/** Der Link aus der einmaligen Anzeige; danach schließt „Done“ den Dialog. */
async function takeLink(page: Page, title: string) {
  const dialog = page.getByRole("dialog", { name: title });
  await expect(dialog).toBeVisible();
  const url = (await dialog.locator("code").textContent()) ?? "";
  expect(url).toContain("/einladung#t=");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  return url;
}

/** Nimmt die Einladung im anonymen Browser an; danach steht der Eingang da. */
async function accept(visitor: Page, url: string, person: Person) {
  await visitor.goto(url);
  await expect(visitor.getByRole("heading", { name: "Accept invitation" })).toBeVisible();
  await visitor.getByLabel("Name").fill(person.name);
  await visitor.getByLabel("Handle").fill(person.handle);
  await visitor.getByLabel("Password", { exact: true }).fill(person.password);
  await visitor.getByLabel("Repeat password").fill(person.password);
  await visitor.getByRole("button", { name: "Create account" }).click();
  await expect(visitor.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
}

test("invite with project A as viewer: the link works, the person sees A and not B, the list shows it as used", async ({
  page,
  baseURL,
  visitor,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Moon Base");
  await data.createProject("Space Boys");

  await page.goto("/admin/users");
  await expect(page.getByText("No invitations yet")).toBeVisible();
  await page.getByRole("button", { name: "Invite person" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite person" });
  await dialog.getByLabel("Suggested name").fill(ANNA.name);
  await dialog.getByRole("button", { name: "Add project" }).click();
  await dialog
    .getByRole("combobox", { name: "Project", exact: true })
    .selectOption({ label: "Moon Base" });
  await expect(dialog.getByRole("combobox", { name: "Role in Moon Base" })).toHaveValue("viewer");
  await dialog.getByRole("button", { name: "Create link" }).click();
  // Der Test-Server läuft auf localhost: Die Anzeige warnt, dass andere den Link nicht erreichen.
  await expect(page.getByRole("note")).toContainText("points to localhost");
  const url = await takeLink(page, "Invitation created");
  expect(url.startsWith(`${baseURL}/einladung#t=inv_`)).toBe(true);

  const list = page.getByRole("list", { name: "Invitations" });
  await expect(list.getByText("Open", { exact: true })).toBeVisible();
  await expect(list.getByText("Moon Base · Viewer")).toBeVisible();

  await accept(visitor, url, ANNA);
  await visitor.goto("/projekte");
  const main = visitor.getByRole("main");
  await expect(main.getByRole("link", { name: "Moon Base" })).toBeVisible();
  await expect(main.getByRole("link", { name: "Space Boys" })).toHaveCount(0);

  await page.reload();
  await expect(list.getByText("Used", { exact: true })).toBeVisible();
  await expect(list.getByText(`used by @${ANNA.handle}`)).toBeVisible();
});

test("a revoked invitation shows the error state of the invitation page", async ({
  page,
  visitor,
}) => {
  await setupAdmin(page);
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "Invite person" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite person" });
  await dialog.getByLabel("Note").fill("Zweiter Versuch");
  await dialog.getByRole("button", { name: "Create link" }).click();
  const url = await takeLink(page, "Invitation created");

  await page.getByRole("button", { name: "Revoke invitation Zweiter Versuch" }).click();
  await page
    .getByRole("dialog", { name: "Revoke invitation “Zweiter Versuch”?" })
    .getByRole("button", { name: "Revoke invitation" })
    .click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(
    page.getByRole("list", { name: "Invitations" }).getByText("Revoked", { exact: true }),
  ).toBeVisible();

  await visitor.goto(url);
  await expect(visitor.getByRole("heading", { name: "Link not valid" })).toBeVisible();
  await expect(visitor.getByLabel("Password")).toHaveCount(0);
});

test("a reset link issued in the dialog sets a new password; signing in works with it", async ({
  page,
  baseURL,
  visitor,
  request,
}) => {
  await setupAdmin(page);
  await inviteMember(baseURL, ANNA);
  const fresh = "anna-new-password-5678";

  await page.goto("/admin/users");
  await page.getByRole("button", { name: `Issue reset link for ${ANNA.name}` }).click();
  const dialog = page.getByRole("dialog", { name: `Reset link for ${ANNA.name}` });
  await expect(dialog.getByRole("checkbox", { name: /Revoke tokens/ })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Create link" }).click();
  const url = await takeLink(page, "Reset link created");
  await expect(page.getByText(/Reset link open until/)).toBeVisible();

  await visitor.goto(url);
  await expect(visitor.getByRole("heading", { name: "Set new password" })).toBeVisible();
  await visitor.getByLabel("New password").fill(fresh);
  await visitor.getByLabel("Repeat password").fill(fresh);
  await visitor.getByRole("button", { name: "Set password" }).click();
  await expect(visitor.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();

  const login = (password: string) =>
    request.post("/api/v1/auth/login", { data: { handle: ANNA.handle, password } });
  expect((await login(ANNA.password)).status()).toBe(401);
  expect((await login(fresh)).status()).toBe(200);
});
