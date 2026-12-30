import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { inviteMember, OUTSIDER, type Person } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Phone check of the projects on the start page (ADR 0015, ADR 0029): for the global admin with one active and one
// archived project (which shows "Archived (1)") and for a person without a membership (empty state).

/** Signs `person` (from `inviteMember`) in through the form; afterwards the start page is shown. */
async function signIn(page: Page, person: Person) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Username").fill(person.handle);
  await page.getByLabel("Password").fill(person.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
}

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the projects on the start fit the phone for a global admin, “Archived” included", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    const data = seed(baseURL);
    await data.createProject("Space Crew");
    const old = await data.createProject("Old Stuff");
    const archived = await page.request.post(`/api/v1/projects/${old.id}/archive`, {
      headers: { Origin: new URL(baseURL).origin },
    });
    expect(archived.status()).toBe(200);

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "New project" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Empty" }).getByRole("link")).toHaveText([
      "Space Crew",
    ]);
    await expectPhoneFit(page, "start projects (admin)");

    await page.getByText("Archived (1)").tap();
    await expect(page.getByRole("button", { name: "Restore Old Stuff" })).toBeVisible();
    await expectPhoneFit(page, "start projects with archived (admin)");

    await page.getByRole("button", { name: "New project" }).tap();
    await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
    await expectPhoneFit(page, "new project dialog");
  });

  test("the start fits the phone for a person without a project", async ({ page, baseURL }) => {
    await setupAdmin(page);
    await inviteMember(baseURL, OUTSIDER);
    await signIn(page, OUTSIDER);

    await expect(page.getByText("You are not a member of any project yet")).toBeVisible();
    await expectPhoneFit(page, "start (no project)");
  });
});
