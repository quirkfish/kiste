import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { assetAction } from "./helpers.ts";

// Guest links on the asset page against the real server (F-76, ADR 0019): create, the link visible and copyable once,
// afterwards nowhere in the page; the list; fetching without sign-in (Playwright's `request`, without a cookie) answers
// 200, after revoking 404. The fixtures' CSP guard runs alongside.

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

test("create a guest link, see it once, list it, the guest fetch works; revoke it and the fetch is 404", async ({
  page,
  baseURL,
  request,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  await data.createImage("space-crew", "Hull");

  await page.goto("/p/space-crew/a/hull");
  const panel = page.getByRole("region", { name: "Guest links" });
  await expect(panel.getByText("No guest link yet")).toBeVisible();
  await assetAction(page, "Guest link");
  const dialog = page.getByRole("dialog", { name: "Create guest link" });
  await expect(dialog.getByRole("combobox", { name: "Version" })).toHaveValue("1");
  await expect(dialog.getByRole("combobox", { name: "Valid for" })).toHaveValue("7");
  await dialog.getByRole("combobox", { name: "Valid for" }).selectOption({ label: "30 days" });
  await dialog.getByLabel("Label").fill("For client X");
  await dialog.getByRole("button", { name: "Create link" }).click();

  const created = page.getByRole("dialog", { name: "Guest link created" });
  await expect(created).toBeVisible();
  const url = (await created.locator("code").textContent()) ?? "";
  expect(url.startsWith(`${baseURL}/s/`)).toBe(true);
  const token = url.slice(`${baseURL}/s/`.length);
  expect(token.length).toBeGreaterThanOrEqual(40);
  // The test server runs on http://localhost: both warnings, no error.
  await expect(created.getByRole("note")).toHaveCount(2);
  await created.getByRole("button", { name: "Copy guest link" }).click();
  await expect(created.getByRole("status")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await created.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  // The link is nowhere any more: not in the page, not in the browser's storage.
  const card = panel.getByRole("listitem").filter({ hasText: "For client X" });
  await expect(card).toBeVisible();
  expect(await page.content()).not.toContain(token);
  expect(
    await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }])),
  ).not.toContain(token);
  await expect(card.getByText("Version 1")).toBeVisible();
  await expect(card.getByText("Active", { exact: true })).toBeVisible();
  await expect(card.getByText("Valid until")).toBeVisible();
  await expect(card.getByText("never opened")).toBeVisible();

  // The guest without sign-in.
  const shared = await request.get(`${baseURL}/api/v1/shared/${token}`);
  expect(shared.status()).toBe(200);
  expect((await shared.json()).name).toBe("Hull");

  // A new dialog shows the form, not the old link.
  await assetAction(page, "Guest link");
  await expect(dialog.getByRole("button", { name: "Create link" })).toBeVisible();
  expect(await page.content()).not.toContain(token);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  await card.getByRole("button", { name: "Revoke guest link “For client X” (version 1)" }).click();
  const confirm = page.getByRole("dialog", { name: "Revoke guest link “For client X”?" });
  await expect(confirm.getByText(/stops working immediately/)).toBeVisible();
  await confirm.getByRole("button", { name: "Revoke guest link" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(card.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(card.getByText(/revoked by E2E Admin/)).toBeVisible();
  await expect(card).toBeFocused();

  const gone = await request.get(`${baseURL}/api/v1/shared/${token}`);
  expect(gone.status()).toBe(404);
  expect((await gone.json()).error.code).toBe("not_found");
});
