import { ADMIN, seed, setupAdmin } from "./data.ts";
import { inviteMember, type Person, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { box, expectPhoneFit } from "./helpers.ts";

// The project settings on the phone (F-110, ADR 0015): the page with three members, the "Add member" dialog and the
// remove confirmation fit without horizontal scrolling; touch targets at least 44 px, fields at least 16 px, the roles
// are native selects (system picker).

const ANNA: Person = { handle: "e2e-anna", name: "Anna", password: "e2e-anna-pass-1234" };
const DORA: Person = { handle: "e2e-dora", name: "Dora", password: "e2e-dora-pass-1234" };
const VIEWER = ROLE_USERS.viewer;

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("project settings: member list, add dialog and remove confirmation fit the phone", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    await seed(baseURL).createProject("Space Crew");
    await inviteMember(baseURL, {
      ...VIEWER,
      memberships: [{ project: "space-crew", role: "viewer" }],
    });
    await inviteMember(baseURL, {
      ...ANNA,
      memberships: [{ project: "space-crew", role: "editor" }],
    });
    // Dora is not a member yet, so the dialog has someone to pick.
    await inviteMember(baseURL, DORA);
    // The admin becomes a member too, as the third row (project admin).
    const me = (await (await page.request.get("/api/v1/auth/me")).json()) as {
      user: { id: string };
    };
    const added = await page.request.post("/api/v1/projects/space-crew/members", {
      headers: { Origin: new URL(baseURL).origin },
      data: { userId: me.user.id, role: "project_admin" },
    });
    expect(added.status()).toBe(201);

    await page.goto("/p/space-crew/settings");
    const list = page.getByRole("list", { name: "Members" });
    await expect(list.getByRole("heading", { level: 3 })).toHaveText([
      ADMIN.name,
      ANNA.name,
      VIEWER.name,
    ]);
    await expect(page.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // The roles are native selects: on the phone they open the system picker.
    const roles = list.getByRole("combobox");
    await expect(roles).toHaveCount(3);
    for (const select of await roles.all()) {
      expect(await select.evaluate((el) => el.tagName)).toBe("SELECT");
      expect((await box(select)).height).toBeGreaterThanOrEqual(44);
    }
    await expectPhoneFit(page, "member list");

    await page.getByRole("button", { name: "Add member" }).click();
    const dialog = page.getByRole("dialog", { name: "Add member" });
    await expect(dialog.getByLabel("Person")).toBeVisible();
    expect(await dialog.getByLabel("Person").evaluate((el) => el.tagName)).toBe("SELECT");
    await expectPhoneFit(page, "add member dialog");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole("button", { name: `Remove ${ANNA.name}` }).click();
    const confirm = page.getByRole("dialog", { name: `Remove ${ANNA.name}?` });
    await expect(confirm).toBeVisible();
    await expectPhoneFit(page, "remove confirmation");
  });
});
