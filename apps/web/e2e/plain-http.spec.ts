import type { Page } from "@playwright/test";
import { ADMIN_TOKEN, expect, PLAIN_HTTP, test } from "./fixtures.ts";

test.use(PLAIN_HTTP);

// Credentials only for this test's throwaway server.
const PASSWORD = "e2e-password-1234";

/** What Ctrl+V inserts. `navigator.clipboard` does not exist here, so the test pastes into a field like a human. */
async function pasted(page: Page): Promise<string> {
  const sink = await page.context().newPage();
  await sink.setContent('<textarea aria-label="Paste"></textarea>');
  await sink.getByLabel("Paste").press("ControlOrMeta+v");
  const text = await sink.getByLabel("Paste").inputValue();
  await sink.close();
  return text;
}

test("over plain http: setup suggests the username, and a token is copied out of the dialog", async ({
  page,
}) => {
  await page.goto("/");
  expect(await page.evaluate(() => isSecureContext)).toBe(false);
  await page.getByLabel("Admin token").fill(ADMIN_TOKEN);
  await page.getByLabel("Name", { exact: true }).fill("Robin Müller");
  await expect(page.getByLabel("Username")).toHaveValue("robin-mueller");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Repeat password").fill(PASSWORD);
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(page.getByText("@robin-mueller")).toBeVisible();

  await page.goto("/tokens");
  await page.getByRole("button", { name: "New token" }).click();
  await page.getByRole("button", { name: "Create token" }).click();
  const dialog = page.getByRole("dialog", { name: "Token created" });
  const token = await dialog.locator("code").first().innerText();
  expect(token).toMatch(/^kiste_/);
  await dialog.getByRole("button", { name: "Copy token" }).click();
  await expect(dialog.getByText("Copied").first()).toBeVisible();
  expect(await pasted(page)).toBe(token);
  await dialog.getByRole("button", { name: "Copy the MCP command" }).click();
  expect(await pasted(page)).toContain(`/mcp --header "Authorization: Bearer ${token}"`);
});
