import { seed, setupAdmin } from "./data.ts";
import { createInvitation, inviteMember } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Invitations and reset links on the phone (F-110, ADR 0012), portrait and landscape, each with `expectPhoneFit`: the
// invite dialog with several project rows, the display of the long link (it scrolls inside its box, the page does
// not), the list of invitations and the reset dialog.

const SIZES = [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
];

for (const size of SIZES) {
  const where = `${size.width} × ${size.height}`;
  test.describe(`phone, ${where}`, () => {
    test.use({ viewport: size, hasTouch: true, isMobile: true });

    test("invite dialog, link display, invitations and reset dialog fit the phone", async ({
      page,
      baseURL,
    }) => {
      await setupAdmin(page);
      const data = seed(baseURL);
      for (const name of ["Moon Base", "Space Crew", "A project with a rather long name"]) {
        await data.createProject(name);
      }
      await inviteMember(baseURL, {
        handle: "dora",
        name: "Dora Nagel",
        password: "dora-password-1234",
      });
      await createInvitation(baseURL, {
        note: "For the colleague from the studio next door",
        memberships: [{ project: "moon-base", role: "editor" }],
      });
      const fits = (what: string) => expectPhoneFit(page, `${what}, ${where}`);

      await page.goto("/admin/users");
      const list = page.getByRole("list", { name: "Invitations" });
      await expect(list.getByText("Moon Base · Editor")).toBeVisible();
      await list.scrollIntoViewIfNeeded();
      await fits("invitations");

      await page.getByRole("button", { name: "Invite person" }).click();
      const invite = page.getByRole("dialog", { name: "Invite person" });
      for (let i = 0; i < 3; i++) await invite.getByRole("button", { name: "Add project" }).click();
      await expect(invite.getByRole("combobox", { name: "Project", exact: true })).toHaveCount(3);
      await fits("invite dialog");
      await invite.getByRole("button", { name: "Create link" }).click();

      const created = page.getByRole("dialog", { name: "Invitation created" });
      await expect(created).toBeVisible();
      await fits("link display");
      // The long link wraps inside its box, so nobody copies only the visible part of it by hand.
      const code = created.locator("code");
      expect(await code.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await created.getByRole("button", { name: "Done" }).click();
      await expect(page.getByRole("dialog")).toBeHidden();

      await page.getByRole("button", { name: "Issue reset link for Dora Nagel" }).click();
      const reset = page.getByRole("dialog", { name: "Reset link for Dora Nagel" });
      await expect(reset).toBeVisible();
      await fits("reset dialog");
      await reset.getByRole("button", { name: "Create link" }).click();
      await expect(page.getByRole("dialog", { name: "Reset link created" })).toBeVisible();
      await fits("reset link display");
    });
  });
}
