import type { ProjectRole } from "@quirkfish/kiste-api";
import { seed, setupAdmin } from "./data.ts";
import { inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// The project page on the phone (F-110, ADR 0012) with its role-dependent parts: the role notice for viewers, the
// upload button for editors. `phone.spec.ts` does not visit it, hence this separate file.

/** What the role sees on the asset list: the role notice or the (manual) upload button. */
const ROLES: { role: ProjectRole; notice: boolean; upload: boolean }[] = [
  { role: "viewer", notice: true, upload: false },
  { role: "editor", notice: false, upload: true },
];
const NOTICE = "In this project you can only view.";
/** A long name and a long description must not break the header. */
const LONG_NAME = "Space Crew Remastered Definitive Collectors Edition Soundtrack";
const LONG_DESCRIPTION = `${"Pixel art with 16 px tiles and a **long** cross-section through the mountain. ".repeat(6)}Supercalifragilisticexpialidocious.`;

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  for (const { role, notice, upload } of ROLES) {
    test(`project pages as ${role}: the project page fits the phone`, async ({ page, baseURL }) => {
      await setupAdmin(page);
      const data = seed(baseURL);
      await data.createProject("Space Crew");
      await data.createNote("space-crew", "Briefing");
      await data.client.api.PATCH("/projects/{project}", {
        params: { path: { project: "space-crew" } },
        body: { name: LONG_NAME, description: LONG_DESCRIPTION },
      });
      const person = ROLE_USERS[role];
      await inviteMember(baseURL, { ...person, memberships: [{ project: "space-crew", role }] });
      await page.context().clearCookies();

      await page.goto("/login");
      await page.getByLabel("Username").fill(person.handle);
      await page.getByLabel("Password").fill(person.password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();

      // Asset list: the role is known once the notice or the upload button is there.
      await page.goto("/p/space-crew");
      await expect(page.getByRole("heading", { name: LONG_NAME, level: 1 })).toBeVisible();
      await expect(page.getByRole("link", { name: "Briefing" })).toBeVisible();
      const uploadButton = page.getByRole("button", { name: "Upload files" });
      if (upload) await expect(uploadButton).toBeVisible();
      else await expect(page.getByText(NOTICE)).toBeVisible();
      await expect(uploadButton).toHaveCount(upload ? 1 : 0);
      await expect(page.getByText(NOTICE)).toHaveCount(notice ? 1 : 0);
      // Header, switches, strip, the “Not synced” note, type switch and search field are in place before measuring.
      await expect(page.getByRole("note", { name: "Not synced with the game yet" })).toBeVisible();
      await expect(page.getByRole("radiogroup", { name: "Type" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Show more" })).toBeVisible();
      await expectPhoneFit(page, `asset list as ${role}`);
    });
  }
});
