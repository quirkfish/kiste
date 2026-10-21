import { ADMIN, seed, setupAdmin } from "./data.ts";
import { inviteMember, type Person, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { box, expectPhoneFit } from "./helpers.ts";

// Die Projekteinstellungen am Handy (F-110, ADR 0015, #193): die Seite mit drei Mitgliedern, der Dialog „Mitglied
// hinzufügen“ und die Rückfrage zum Entfernen passen ohne seitliches Scrollen; Tippflächen mindestens 44 px, Felder
// mindestens 16 px, die Rollen sind native Auswahlen (Systemdialog).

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
    await seed(baseURL).createProject("Space Boys");
    await inviteMember(baseURL, {
      ...VIEWER,
      memberships: [{ project: "space-boys", role: "viewer" }],
    });
    await inviteMember(baseURL, {
      ...ANNA,
      memberships: [{ project: "space-boys", role: "editor" }],
    });
    // Dora ist noch kein Mitglied: Der Dialog hat jemanden zur Auswahl.
    await inviteMember(baseURL, DORA);
    // Der Admin wird selbst Mitglied, als dritte Zeile (Projekt-Admin).
    const me = (await (await page.request.get("/api/v1/auth/me")).json()) as {
      user: { id: string };
    };
    const added = await page.request.post("/api/v1/projects/space-boys/members", {
      headers: { Origin: new URL(baseURL).origin },
      data: { userId: me.user.id, role: "project_admin" },
    });
    expect(added.status()).toBe(201);

    await page.goto("/p/space-boys/settings");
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
    // Die Rollen sind native Auswahlen: Am Handy öffnet der Systemdialog.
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
