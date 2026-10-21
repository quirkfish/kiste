import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { inviteMember, OUTSIDER, type Person } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Handy-Prüfung der Projektliste `/projekte` (#194, ADR 0015): für den globalen Admin mit einem aktiven und einem
// archivierten Projekt (dann steht „Show archived“ da) und für einen Menschen ohne Mitgliedschaft (Leerzustand). In einer
// eigenen Datei, damit mehrere Web-Issues nicht dieselbe Stelle in `phone.spec.ts` ändern.

/** Meldet `person` (aus `inviteMember`) über das Formular an; danach steht der Eingang da. */
async function signIn(page: Page, person: Person) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Handle").fill(person.handle);
  await page.getByLabel("Password").fill(person.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
}

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the project list fits the phone for a global admin, “Show archived” included", async ({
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

    await page.goto("/projekte");
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "New project" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Show archived (1)" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit Space Boys" })).toBeVisible();
    await expectPhoneFit(page, "project list (admin)");

    await page.getByRole("checkbox", { name: "Show archived (1)" }).tap();
    await expect(page.getByRole("button", { name: "Restore Old Stuff" })).toBeVisible();
    await expectPhoneFit(page, "project list with archived (admin)");
  });

  test("the project list fits the phone for a person without a project", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    await inviteMember(baseURL, OUTSIDER);
    await signIn(page, OUTSIDER);

    await page.goto("/projekte");
    await expect(page.getByText("You are not a member of any project yet")).toBeVisible();
    await expectPhoneFit(page, "project list (no project)");
  });
});
