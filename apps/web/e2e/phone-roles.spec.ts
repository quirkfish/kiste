import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { inviteMember, type Person, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { box, expectPhoneFit } from "./helpers.ts";

// Handy-Prüfungen zu #191 (F-72, ADR 0016, ADR 0015): der Dialog „New token“ und die Entscheidungsleiste des Eingangs mit
// weniger Knöpfen, je Rolle. In einer eigenen Datei, damit mehrere Web-Issues nicht dieselbe Stelle in `phone.spec.ts` ändern.

/** Meldet `person` (aus `inviteMember`) über das Formular an; danach steht der Eingang da. */
async function signIn(page: Page, person: Person) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Handle").fill(person.handle);
  await page.getByLabel("Password").fill(person.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
}

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the “New token” dialog fits the phone: every choice is a 44 px target", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    await seed(baseURL).createProject("Space Boys");
    const editor = ROLE_USERS.editor;
    await inviteMember(baseURL, {
      ...editor,
      memberships: [{ project: "space-boys", role: "editor" }],
    });
    await signIn(page, editor);

    await page.goto("/tokens");
    await page.getByRole("button", { name: "New token" }).tap();
    const dialog = page.getByRole("dialog", { name: "New token" });
    await expect(dialog.getByRole("checkbox", { name: "Space Boys" })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /^Write/ })).toBeChecked();
    await expectPhoneFit(page, "new token dialog");
  });

  /** Was die Rolle bei einem Eintrag „Erwähnt dich“ unten sieht: einen Knopf über die ganze Breite oder keine Leiste. */
  for (const { role, bar } of [
    { role: "commenter", bar: true },
    { role: "viewer", bar: false },
  ] as const) {
    test(`inbox, an entry that only mentions a ${role}: ${bar ? "one full-width button of 56 px" : "no decision bar"}`, async ({
      page,
      baseURL,
    }) => {
      await setupAdmin(page);
      const data = seed(baseURL);
      await data.createProject("Space Boys");
      const anchor = await data.createImage("space-boys", "Anchor");
      // Erst die Mitgliedschaft, dann die Erwähnung: Erwähnt werden nur Mitglieder.
      const person = ROLE_USERS[role];
      await inviteMember(baseURL, { ...person, memberships: [{ project: "space-boys", role }] });
      await data.createComment(anchor.id, `@${person.handle} schau dir das an`);
      await signIn(page, person);

      const entries = page.getByRole("region", { name: "Entries" });
      await entries.getByRole("link", { name: /^Anchor/ }).tap();
      await expect(page.getByRole("heading", { name: "Anchor", level: 2 })).toBeVisible();
      await expect(page.getByText("schau dir das an")).toBeVisible();
      const decisions = page.getByRole("group", { name: "Decision" });

      if (bar) {
        const buttons = decisions.getByRole("button");
        await expect(buttons).toHaveText([/^Comment/]);
        await expect(decisions.getByText("Comment on version 1")).toBeVisible();
        const button = await box(buttons.first());
        const group = await box(decisions);
        expect(Math.round(button.height)).toBe(56);
        // Über die ganze Breite: links und rechts nur die Polsterung der Leiste (16 px).
        expect(Math.round(button.x - group.x)).toBe(16);
        expect(Math.round(group.x + group.width - (button.x + button.width))).toBe(16);
      } else {
        // Die Karte mit der Erwähnung steht erst mit Asset und Versionen da, wie die Leiste: Diese kommt also nicht mehr.
        await expect(decisions).toHaveCount(0);
      }
      await expectPhoneFit(page, `inbox detail as ${role}`);
    });
  }
});
