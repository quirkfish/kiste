import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Das Audit-Log am Handy (ADR 0015, #210) bei 390 × 844: die Seite mit Zeilen, mit aufgeklapptem Detail und mit offener
// Aktionsauswahl, jeweils mit `expectPhoneFit`.

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("the audit log fits the phone with rows, an open detail and the action picker", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const api = seed(baseURL);
  await api.createProject("Moon Base");
  await api.createImage("moon-base", "Hull");

  await page.goto("/admin/audit");
  await expect(page.getByRole("heading", { name: "Audit log", level: 1 })).toBeVisible();
  const rows = page.getByRole("table", { name: "Events" }).locator("[data-audit-id]");
  await expect(rows.filter({ hasText: "created the asset" })).toHaveCount(1);
  await expectPhoneFit(page, "audit log");

  const details = rows.filter({ hasText: "created the asset" }).locator("details");
  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  await expectPhoneFit(page, "audit log, open detail");

  const action = page.getByLabel("Action", { exact: true });
  await action.click();
  await expect(action).toBeFocused();
  await expectPhoneFit(page, "audit log, action picker");
});
