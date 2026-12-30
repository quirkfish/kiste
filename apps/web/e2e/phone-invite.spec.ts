import type { Page } from "@playwright/test";
import { setupAdmin } from "./data.ts";
import { createInvitation, createPasswordReset, inviteMember } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { box, emulateSafeArea, expectPhoneFit } from "./helpers.ts";

// The pages without the app shell on the phone (F-110, ADR 0012): sign-in, setup and accepting invitations and reset
// links fit in portrait and landscape, with notch and home indicator (`env(safe-area-inset-*)`). Besides
// `expectPhoneFit`, the card lies entirely inside the safe area, also when scrolled to the bottom.

const SIZES = [
  { width: 390, height: 844, insets: { top: 47, bottom: 34 } },
  // In landscape a phone has notches at the sides and a narrow strip at the bottom.
  { width: 844, height: 390, insets: { left: 47, right: 47, bottom: 21 } },
];

/** The page's card lies inside the safe area at the top, at the bottom (scrolled) and at the sides. */
async function expectInsideSafeArea(
  page: Page,
  where: string,
  size: { width: number; height: number },
  insets: { top?: number; right?: number; bottom?: number; left?: number },
) {
  const card = page.locator("main > div").first();
  await page.evaluate(() => window.scrollTo(0, 0));
  const top = await box(card);
  expect.soft(top.y, `${where}: card under the top inset`).toBeGreaterThanOrEqual(insets.top ?? 0);
  expect
    .soft(top.x, `${where}: card under the left inset`)
    .toBeGreaterThanOrEqual(insets.left ?? 0);
  expect
    .soft(top.x + top.width, `${where}: card under the right inset`)
    .toBeLessThanOrEqual(size.width - (insets.right ?? 0));
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const bottom = await box(card);
  expect
    .soft(bottom.y + bottom.height, `${where}: card under the bottom inset`)
    .toBeLessThanOrEqual(size.height - (insets.bottom ?? 0));
  await page.evaluate(() => window.scrollTo(0, 0));
}

for (const { insets, ...size } of SIZES) {
  const where = `${size.width} × ${size.height}`;
  test.describe(`phone, ${where}`, () => {
    test.use({ viewport: size, hasTouch: true, isMobile: true });

    test("sign-in, setup, invitation and reset pages fit the phone", async ({ page, baseURL }) => {
      await emulateSafeArea(page, insets);
      const fits = async (what: string) => {
        await expectPhoneFit(page, `${what}, ${where}`);
        await expectInsideSafeArea(page, `${what}, ${where}`, size, insets);
      };

      await page.goto("/login");
      await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
      await fits("sign-in");
      // Before the admin is set up.
      await page.goto("/setup");
      await expect(page.getByRole("heading", { name: "Setup" })).toBeVisible();
      await fits("setup");

      // Signed in as admin: the notice that accepting switches the account.
      await setupAdmin(page);
      const invitation = await createInvitation(baseURL, { suggestedName: "Anna Berg" });
      await page.goto(invitation.url);
      await expect(page.getByText(/You are signed in as/)).toBeVisible();
      await fits("invitation form, signed in");

      await page.context().clearCookies();
      await page.goto("/login");
      await page.goto(invitation.url);
      await expect(page.getByRole("heading", { name: "Accept invitation" })).toBeVisible();
      await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Anna Berg");
      await expect(page.getByText(/You are signed in as/)).toHaveCount(0);
      await fits("invitation form");

      const dora = await inviteMember(baseURL, {
        handle: "dora",
        name: "Dora",
        password: "dora-password-1234",
      });
      const reset = await createPasswordReset(baseURL, dora.id);
      await page.goto("/login");
      await page.goto(reset.url);
      await expect(page.getByRole("heading", { name: "Set new password" })).toBeVisible();
      await fits("reset form");

      // After a reload the fragment is gone: the error state.
      await page.reload();
      await expect(page.getByRole("heading", { name: "Link not valid" })).toBeVisible();
      await fits("invalid link");
    });
  });
}
