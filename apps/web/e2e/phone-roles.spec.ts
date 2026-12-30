import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { inviteMember, type Person, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { box, expectPhoneFit } from "./helpers.ts";

// Phone checks for roles (F-72, ADR 0016, ADR 0015): the "New token" dialog and the way of a question from the start
// page to the asset page, per role (ADR 0029).

/** Signs `person` (from `inviteMember`) in through the form; afterwards the start page is shown. */
async function signIn(page: Page, person: Person) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Username").fill(person.handle);
  await page.getByLabel("Password").fill(person.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
}

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the “New token” dialog fits the phone: every choice is a 44 px target", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    await seed(baseURL).createProject("Space Crew");
    const editor = ROLE_USERS.editor;
    await inviteMember(baseURL, {
      ...editor,
      memberships: [{ project: "space-crew", role: "editor" }],
    });
    await signIn(page, editor);

    await page.goto("/tokens");
    await page.getByRole("button", { name: "New token" }).tap();
    const dialog = page.getByRole("dialog", { name: "New token" });
    await expect(dialog.getByRole("checkbox", { name: "Space Crew" })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /^Write/ })).toBeChecked();
    await expectPhoneFit(page, "new token dialog");
  });

  /** What the role sees for a mention: the question on the start page, and on the asset page “Reply” or nothing. */
  for (const { role, reply } of [
    { role: "commenter", reply: true },
    { role: "viewer", reply: false },
  ] as const) {
    test(`start, a mention of a ${role}: the question leads to the asset page${reply ? ", where a reply is a 44 px target" : " without “Reply”"}`, async ({
      page,
      baseURL,
    }) => {
      await setupAdmin(page);
      const data = seed(baseURL);
      await data.createProject("Space Crew");
      const anchor = await data.createImage("space-crew", "Anchor");
      // Membership first, then the mention: only members can be mentioned.
      const person = ROLE_USERS[role];
      await inviteMember(baseURL, { ...person, memberships: [{ project: "space-crew", role }] });
      await data.createComment(anchor.id, `@${person.handle} take a look at this`);
      await signIn(page, person);

      const questions = page.getByRole("region", { name: /^Questions for you/ });
      await expect(questions.getByRole("link", { name: /^Anchor/ })).toHaveText(
        "AnchorMentions you",
      );
      await expectPhoneFit(page, `start as ${role}`);
      await questions.getByRole("link", { name: /^Anchor/ }).tap();
      await expect(page.getByRole("heading", { name: "Anchor", level: 1 })).toBeVisible();
      const thread = page
        .getByRole("region", { name: "Comments" })
        .getByRole("listitem")
        .filter({ hasText: "take a look at this" });
      await expect(thread).toBeVisible();
      const replyButton = thread.getByRole("button", { name: "Reply", exact: true });
      if (reply) {
        expect(Math.round((await box(replyButton)).height)).toBeGreaterThanOrEqual(44);
      } else {
        await expect(replyButton).toHaveCount(0);
      }
      await expectPhoneFit(page, `asset page from the start as ${role}`);
    });
  }
});
