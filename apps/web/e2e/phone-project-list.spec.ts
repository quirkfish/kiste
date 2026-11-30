import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { inviteMember, OUTSIDER, type Person } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Handy-Prüfung der Projekte auf dem Start (#194, #393, ADR 0015, ADR 0029): für den globalen Admin mit einem aktiven und
// einem archivierten Projekt (dann steht „Archived (1)“ da) und für einen Menschen ohne Mitgliedschaft (Leerzustand). In
// einer eigenen Datei, damit mehrere Web-Issues nicht dieselbe Stelle in `phone.spec.ts` ändern.

/** Meldet `person` (aus `inviteMember`) über das Formular an; danach steht der Start da. */
async function signIn(page: Page, person: Person) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Handle").fill(person.handle);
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
    await data.createProject("Space Boys");
    const old = await data.createProject("Old Stuff");
    const archived = await page.request.post(`/api/v1/projects/${old.id}/archive`, {
      headers: { Origin: new URL(baseURL).origin },
    });
    expect(archived.status()).toBe(200);

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "New project" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Empty" }).getByRole("link")).toHaveText([
      "Space Boys",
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
