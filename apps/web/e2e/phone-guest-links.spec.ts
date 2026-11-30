import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetAction, expectPhoneFit } from "./helpers.ts";

// Gast-Links am Handy (ADR 0015, #216) bei 390 × 844, je mit `expectPhoneFit`: die Asset-Seite mit dem Knopf, der Dialog
// (Formular), die Anzeige des langen Links (er bricht in seinem Kasten um, die Seite wird nicht breiter), das Panel mit
// Karten und die Rückfrage vor dem Widerrufen.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("guest link button, dialog, link display, panel and confirmation fit the phone", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  await data.createImage("space-boys", "Hull");
  const fits = (what: string) => expectPhoneFit(page, `${what}, 390 × 844`);

  await page.goto("/p/space-boys/a/hull");
  // Der Gast-Link steht im Menü „…“ (ADR 0029); das offene Menü passt aufs Handy.
  await page.getByRole("button", { name: "More actions" }).click();
  const button = page.getByRole("menuitem", { name: "Guest link", exact: true });
  await expect(button).toBeVisible();
  await fits("asset page with the menu and its guest link entry");

  // Eine erste Karte, damit das Panel mehr als den Leerzustand zeigt.
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Create guest link" });
  await dialog.getByLabel("Label").fill("For the client from the studio next door, round two");
  await fits("guest link dialog");
  await dialog.getByRole("button", { name: "Create link" }).click();

  const created = page.getByRole("dialog", { name: "Guest link created" });
  await expect(created).toBeVisible();
  await fits("guest link display");
  const code = created.locator("code");
  expect(await code.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await created.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  await assetAction(page, "Guest link");
  await dialog.getByRole("button", { name: "Create link" }).click();
  await created.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  const panel = page.getByRole("region", { name: "Guest links" });
  await expect(panel.getByRole("listitem")).toHaveCount(2);
  await panel.scrollIntoViewIfNeeded();
  await fits("guest links panel");

  await panel.getByRole("button", { name: /^Revoke guest link “For the client/ }).click();
  await expect(page.getByRole("dialog", { name: /^Revoke guest link/ })).toBeVisible();
  await fits("revoke confirmation");
});
