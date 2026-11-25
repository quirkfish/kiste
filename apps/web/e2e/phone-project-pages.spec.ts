import type { ProjectRole } from "@kiste/api";
import { seed, setupAdmin } from "./data.ts";
import { inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Die beiden Projektansichten am Handy (F-110, ADR 0012) mit den Elementen aus #190: Rollenhinweis für Betrachter, Upload-
// Knopf für Bearbeiter. `phone.spec.ts` besucht sie nicht; die Prüfung steht darum hier, in einer eigenen Datei.

/** Was die Rolle auf der Asset-Liste sieht: Rollenhinweis oder Upload-Knopf (von Hand). */
const ROLES: { role: ProjectRole; notice: boolean; upload: boolean }[] = [
  { role: "viewer", notice: true, upload: false },
  { role: "editor", notice: false, upload: true },
];
const NOTICE = "In this project you can only view.";

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  for (const { role, notice, upload } of ROLES) {
    test(`project pages as ${role}: asset list and set list fit the phone`, async ({
      page,
      baseURL,
    }) => {
      await setupAdmin(page);
      const data = seed(baseURL);
      await data.createProject("Space Boys");
      await data.createNote("space-boys", "Briefing");
      const person = ROLE_USERS[role];
      await inviteMember(baseURL, { ...person, memberships: [{ project: "space-boys", role }] });
      await page.context().clearCookies();

      await page.goto("/login");
      await page.getByLabel("Handle").fill(person.handle);
      await page.getByLabel("Password").fill(person.password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();

      // Asset-Liste: Die Rolle ist bekannt, sobald Hinweis oder Upload-Knopf da sind.
      await page.goto("/p/space-boys");
      await expect(page.getByRole("heading", { name: "Space Boys", level: 1 })).toBeVisible();
      await expect(page.getByRole("link", { name: "Briefing" })).toBeVisible();
      const uploadButton = page.getByRole("button", { name: "Upload files" });
      if (upload) await expect(uploadButton).toBeVisible();
      else await expect(page.getByText(NOTICE)).toBeVisible();
      await expect(uploadButton).toHaveCount(upload ? 1 : 0);
      await expect(page.getByText(NOTICE)).toHaveCount(notice ? 1 : 0);
      await expectPhoneFit(page, `asset list as ${role}`);

      // Set-Liste: dieselbe Überschrift mit Hinweis, keinen Upload-Knopf (dort gibt es keinen).
      await page.getByRole("link", { name: "Candidate sets" }).click();
      await expect(page).toHaveURL(/\/p\/space-boys\/sets$/);
      await expect(page.getByRole("heading", { name: "Space Boys", level: 1 })).toBeVisible();
      if (notice) await expect(page.getByText(NOTICE)).toBeVisible();
      else await expect(page.getByText(NOTICE)).toHaveCount(0);
      await expect(uploadButton).toHaveCount(0);
      await expectPhoneFit(page, `set list as ${role}`);
    });
  }
});
