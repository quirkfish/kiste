import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetAction, expectPhoneFit } from "./helpers.ts";

// Guest links on the phone (ADR 0015) at 390 × 844, each with `expectPhoneFit`: the asset page with the button, the
// dialog (form), the display of the long link (it wraps inside its box, the page does not get wider), the panel with
// cards and the confirmation before revoking.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("guest link button, dialog, link display, panel and confirmation fit the phone", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  await data.createImage("space-crew", "Hull");
  const fits = (what: string) => expectPhoneFit(page, `${what}, 390 × 844`);

  await page.goto("/p/space-crew/a/hull");
  // The guest link sits in the “…” menu (ADR 0029); the open menu fits the phone.
  await page.getByRole("button", { name: "More actions" }).click();
  const button = page.getByRole("menuitem", { name: "Guest link", exact: true });
  await expect(button).toBeVisible();
  await fits("asset page with the menu and its guest link entry");

  // A first card, so the panel shows more than the empty state.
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
