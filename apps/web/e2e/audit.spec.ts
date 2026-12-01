import { ADMIN, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

// The audit log in the administration (F-75, ADR 0018): changes made in the UI appear with the handle of the signed-in
// admin, changes made with the admin token as “Admin token”; the project and action group filters narrow the list. The
// fixtures' CSP guard also checks that the page causes no violation.

test("changes via the UI and the admin token show up in the audit log; project and action group filters narrow it", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);

  // In the UI: create and archive a project.
  await page.goto("/");
  await page.getByRole("button", { name: "New project" }).click();
  const create = page.getByRole("dialog", { name: "New project" });
  await create.getByLabel("Name").fill("Moon Base");
  await create.getByRole("button", { name: "Save" }).click();
  await expect(create).toBeHidden();
  // Archiving lives in the project settings (ADR 0029).
  await page.goto("/p/moon-base/settings");
  await page.getByRole("button", { name: "Archive Moon Base" }).click();
  await page
    .getByRole("dialog", { name: "Archive “Moon Base”?" })
    .getByRole("button", { name: "Archive" })
    .click();
  await expect(page.getByRole("button", { name: "Restore Moon Base" })).toBeVisible();

  // Through the API with the admin token.
  await seed(baseURL).createProject("Space Crew");

  await page.goto("/admin/audit");
  await expect(page.getByRole("heading", { name: "Audit log", level: 1 })).toBeVisible();
  const grid = page.getByRole("table", { name: "Events" });
  const rows = grid.locator("[data-audit-id]");
  const row = (text: string) => rows.filter({ hasText: text });

  await expect(row("archived the project")).toHaveCount(1);
  await expect(row("archived the project")).toContainText(`@${ADMIN.handle}`);
  await expect(row("archived the project")).toContainText("moon-base");
  await expect(row("created the project").filter({ hasText: "moon-base" })).toContainText(
    `@${ADMIN.handle}`,
  );
  await expect(row("created the project").filter({ hasText: "space-crew" })).toContainText(
    "Admin token",
  );
  await expect(row("completed the setup")).toHaveCount(1);

  const filters = page.getByRole("search", { name: "Filter the audit log" });

  // By project: only the row of Space Crew.
  await filters.getByLabel("Project").selectOption({ label: "Space Crew" });
  await expect(page).toHaveURL(/project=space-crew/);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Admin token");

  // Back: all rows again; then by the action group “Projects”: without the setup.
  await page.goBack();
  await expect(row("completed the setup")).toHaveCount(1);
  await filters.getByLabel("Action", { exact: true }).selectOption({ label: "All: Projects" });
  await expect(page).toHaveURL(/action=project\./);
  await expect(rows).toHaveCount(3);
  await expect(row("completed the setup")).toHaveCount(0);

  // Clicking the target filters by it; the chip removes the filter again.
  await row("archived the project").getByRole("button", { name: "Filter by moon-base" }).click();
  await expect(rows).toHaveCount(2);
  await filters.getByRole("button", { name: /^Remove target filter project:/ }).click();
  await expect(rows).toHaveCount(3);
});
