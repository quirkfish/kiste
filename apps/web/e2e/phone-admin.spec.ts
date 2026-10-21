import type { Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { apiAs, inviteMember } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit } from "./helpers.ts";

// Die Verwaltungsseiten am Handy (F-110, ADR 0012, #203), hochkant und quer, jeweils mit `expectPhoneFit`: das geöffnete
// Benutzermenü, die Benutzer samt Rückfragen, die Konto-Seite, „Meine Tokens“ (Liste und Formular) und die Agenten mit den
// Reitern der Verwaltung. Die erste Messung (vor #203) fand nur die Einträge des Benutzermenüs mit 28 px Höhe.

const SIZES = [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
];

/** Öffnet die Schublade und darin das Benutzermenü. */
async function openUserMenu(page: Page) {
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "User menu" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
}

for (const size of SIZES) {
  const where = `${size.width} × ${size.height}`;
  test.describe(`phone, ${where}`, () => {
    test.use({ viewport: size, hasTouch: true, isMobile: true });

    test("user menu, users, account, tokens and agents fit the phone", async ({
      page,
      context,
      baseURL,
    }) => {
      await setupAdmin(page);
      await seed(baseURL).createProject("Moon Base");
      await seedAsAgent(baseURL, "comfy-bot", "Comfy Bot");
      await inviteMember(baseURL, {
        handle: "dora",
        name: "Dora Nagel",
        password: "dora-password-1234",
      });
      const created = await apiAs(context, "POST", "/api/v1/tokens", {
        name: "Laptop",
        scopes: ["read"],
      });
      expect(created.status()).toBe(201);
      const fits = (what: string) => expectPhoneFit(page, `${what}, ${where}`);

      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
      await openUserMenu(page);
      await expect(page.getByRole("menuitem", { name: "Administration" })).toBeVisible();
      await fits("user menu");
      await page.keyboard.press("Escape");

      await page.goto("/admin/users");
      await expect(page.getByRole("heading", { name: "Dora Nagel", level: 2 })).toBeVisible();
      await fits("users");
      await page.getByRole("button", { name: "Disable Dora Nagel" }).click();
      await expect(page.getByRole("dialog", { name: "Disable Dora Nagel?" })).toBeVisible();
      await fits("disable dialog");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden();
      await page.getByRole("button", { name: "Make Dora Nagel an admin" }).click();
      await expect(page.getByRole("dialog", { name: "Make Dora Nagel an admin?" })).toBeVisible();
      await fits("make admin dialog");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden();

      await page.goto("/account");
      await expect(page.getByRole("heading", { name: "Account", level: 1 })).toBeVisible();
      await fits("account");

      await page.goto("/tokens");
      await expect(page.getByText("Laptop")).toBeVisible();
      await fits("tokens");
      await page.getByRole("button", { name: "New token" }).click();
      await expect(page.getByRole("dialog", { name: "New token" })).toBeVisible();
      await fits("token form");
      await page.keyboard.press("Escape");

      await page.goto("/admin/agents");
      await expect(page.getByRole("heading", { name: "Agents", level: 1 })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Administration" })).toBeVisible();
      await expect(page.getByText("@comfy-bot")).toBeVisible();
      await fits("agents");
    });
  });
}
