import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

// Gast-Links auf der Asset-Seite gegen den echten Server (#216, F-76, ADR 0019): anlegen, der Link einmal sichtbar und
// kopierbar, danach nirgends mehr in der Seite; die Liste; der Abruf ohne Anmeldung (Playwrights `request`, ohne Cookie)
// antwortet 200, nach dem Widerruf 404. Die CSP-Wache der Fixtures läuft nebenbei.

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

test("create a guest link, see it once, list it, the guest fetch works; revoke it and the fetch is 404", async ({
  page,
  baseURL,
  request,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  await data.createImage("space-boys", "Hull");

  await page.goto("/p/space-boys/a/hull");
  const panel = page.getByRole("region", { name: "Guest links" });
  await expect(panel.getByText("No guest link yet")).toBeVisible();
  await page.getByRole("button", { name: "Guest link", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create guest link" });
  await expect(dialog.getByRole("combobox", { name: "Version" })).toHaveValue("1");
  await expect(dialog.getByRole("combobox", { name: "Valid for" })).toHaveValue("7");
  await dialog.getByRole("combobox", { name: "Valid for" }).selectOption({ label: "30 days" });
  await dialog.getByLabel("Label").fill("Für Kunde X");
  await dialog.getByRole("button", { name: "Create link" }).click();

  const created = page.getByRole("dialog", { name: "Guest link created" });
  await expect(created).toBeVisible();
  const url = (await created.locator("code").textContent()) ?? "";
  expect(url.startsWith(`${baseURL}/s/`)).toBe(true);
  const token = url.slice(`${baseURL}/s/`.length);
  expect(token.length).toBeGreaterThanOrEqual(40);
  // Der Test-Server läuft auf http://localhost: beide Warnungen, kein Fehler.
  await expect(created.getByRole("note")).toHaveCount(2);
  await created.getByRole("button", { name: "Copy guest link" }).click();
  await expect(created.getByRole("status")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await created.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  // Der Link ist nirgends mehr: nicht in der Seite, nicht im Speicher des Browsers.
  const card = panel.getByRole("listitem").filter({ hasText: "Für Kunde X" });
  await expect(card).toBeVisible();
  expect(await page.content()).not.toContain(token);
  expect(
    await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }])),
  ).not.toContain(token);
  await expect(card.getByText("Version 1")).toBeVisible();
  await expect(card.getByText("Active", { exact: true })).toBeVisible();
  await expect(card.getByText("Valid until")).toBeVisible();
  await expect(card.getByText("never opened")).toBeVisible();

  // Der Gast ohne Anmeldung.
  const shared = await request.get(`${baseURL}/api/v1/shared/${token}`);
  expect(shared.status()).toBe(200);
  expect((await shared.json()).name).toBe("Hull");

  // Ein neuer Dialog zeigt das Formular, nicht den alten Link.
  await page.getByRole("button", { name: "Guest link", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Create link" })).toBeVisible();
  expect(await page.content()).not.toContain(token);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  await card.getByRole("button", { name: "Revoke guest link “Für Kunde X” (version 1)" }).click();
  const confirm = page.getByRole("dialog", { name: "Revoke guest link “Für Kunde X”?" });
  await expect(confirm.getByText(/stops working immediately/)).toBeVisible();
  await confirm.getByRole("button", { name: "Revoke guest link" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(card.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(card.getByText(/revoked by E2E Admin/)).toBeVisible();
  await expect(card).toBeFocused();

  const gone = await request.get(`${baseURL}/api/v1/shared/${token}`);
  expect(gone.status()).toBe(404);
  expect((await gone.json()).error.code).toBe("not_found");
});
