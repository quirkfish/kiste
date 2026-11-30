import { ADMIN, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

// Das Audit-Log im Verwaltungsbereich (#210, F-75, ADR 0018): Änderungen über die Oberfläche stehen mit dem Handle des
// angemeldeten Admins im Raster, Änderungen mit dem Admin-Token als „Admin token“; die Filter nach Projekt und nach
// Aktionsgruppe grenzen ein. Die CSP-Wache der Fixtures prüft nebenbei, dass die Seite ohne Verletzung auskommt.

test("changes via the UI and the admin token show up in the audit log; project and action group filters narrow it", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);

  // Über die Oberfläche: Projekt anlegen und archivieren.
  await page.goto("/");
  await page.getByRole("button", { name: "New project" }).click();
  const create = page.getByRole("dialog", { name: "New project" });
  await create.getByLabel("Name").fill("Moon Base");
  await create.getByRole("button", { name: "Save" }).click();
  await expect(create).toBeHidden();
  // Archivieren steht in den Einstellungen des Projekts (ADR 0029).
  await page.goto("/p/moon-base/settings");
  await page.getByRole("button", { name: "Archive Moon Base" }).click();
  await page
    .getByRole("dialog", { name: "Archive “Moon Base”?" })
    .getByRole("button", { name: "Archive" })
    .click();
  await expect(page.getByRole("button", { name: "Restore Moon Base" })).toBeVisible();

  // Über die API mit dem Admin-Token.
  await seed(baseURL).createProject("Space Boys");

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
  await expect(row("created the project").filter({ hasText: "space-boys" })).toContainText(
    "Admin token",
  );
  await expect(row("completed the setup")).toHaveCount(1);

  const filters = page.getByRole("search", { name: "Filter the audit log" });

  // Nach Projekt: nur die Zeile von Space Boys.
  await filters.getByLabel("Project").selectOption({ label: "Space Boys" });
  await expect(page).toHaveURL(/project=space-boys/);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Admin token");

  // Zurück: wieder alle; dann nach der Aktionsgruppe „Projects“: ohne die Einrichtung.
  await page.goBack();
  await expect(row("completed the setup")).toHaveCount(1);
  await filters.getByLabel("Action", { exact: true }).selectOption({ label: "All: Projects" });
  await expect(page).toHaveURL(/action=project\./);
  await expect(rows).toHaveCount(3);
  await expect(row("completed the setup")).toHaveCount(0);

  // Ein Klick auf das Ziel filtert danach; der Chip nimmt den Filter wieder weg.
  await row("archived the project").getByRole("button", { name: "Filter by moon-base" }).click();
  await expect(rows).toHaveCount(2);
  await filters.getByRole("button", { name: /^Remove target filter project:/ }).click();
  await expect(rows).toHaveCount(3);
});
