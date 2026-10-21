import { setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Das Handy (F-110, ADR 0012): Der Dialog, wenn das Abmelden scheitert, passt auf den Schirm, und seine Knöpfe sind groß
// genug für den Daumen.

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the sign-out failed dialog fits the phone", async ({ page }) => {
    await setupAdmin(page);
    await page.route("**/api/v1/auth/logout", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: "internal_error", message: "Kaputt" } }),
          })
        : route.continue(),
    );
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();

    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("button", { name: "User menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    const dialog = page.getByRole("dialog", { name: "Sign-out failed" });
    await expect(dialog.getByRole("alert")).toHaveText("Internal server error");
    await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
    await expectPhoneFit(page, "sign-out failed dialog");

    // Man bleibt angemeldet.
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/$/);
    expect((await page.request.get("/api/v1/auth/me")).status()).toBe(200);
  });
});
