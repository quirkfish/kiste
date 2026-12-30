import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { inviteMember, OUTSIDER, type Person, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit, projectNav } from "./helpers.ts";

// Projects by role (F-72, ADR 0016): only global admins create on the start page; only the project admin edits and
// archives in the settings and restores under "Archived" on the start page (ADR 0029); whoever is in no project sees an
// empty state. The server stays authoritative.

/** Signs `person` (from `inviteMember`) in through the form; afterwards the start page is shown. */
async function signIn(page: Page, person: Person) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Username").fill(person.handle);
  await page.getByLabel("Password").fill(person.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
}

const main = (page: Page) => page.getByRole("main");

test("an editor sees neither “New project” on the start nor the “Project” settings; the server refuses POST /projects", async ({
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

  await page.goto("/");
  await expect(main(page).getByRole("link", { name: "Space Crew" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "New project" })).toHaveCount(0);
  await page.goto("/p/space-crew/settings");
  await expect(main(page).getByRole("region", { name: "Consumers" })).toBeVisible();
  await expect(main(page).getByRole("region", { name: "Project" })).toHaveCount(0);

  const res = await page.request.post("/api/v1/projects", {
    headers: { Origin: new URL(baseURL).origin },
    data: { name: "Eigenes Projekt" },
  });
  expect(res.status()).toBe(403);
  expect((await res.json()).error.code).toBe("admin_required");
});

test("a project admin restores their archived project on the start, not another one, and sees no “New project”", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  const space = await data.createProject("Space Crew");
  const moon = await data.createProject("Moon Base");
  for (const project of [space, moon]) {
    const archived = await page.request.post(`/api/v1/projects/${project.id}/archive`, {
      headers: { Origin: new URL(baseURL).origin },
    });
    expect(archived.status()).toBe(200);
  }
  const projectAdmin = ROLE_USERS.project_admin;
  await inviteMember(baseURL, {
    ...projectAdmin,
    memberships: [
      { project: "space-crew", role: "project_admin" },
      { project: "moon-base", role: "editor" },
    ],
  });
  await signIn(page, projectAdmin);

  await main(page).getByText("Archived (2)").click();
  await expect(main(page).getByRole("button", { name: "Restore Moon Base" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "New project" })).toHaveCount(0);
  await main(page).getByRole("button", { name: "Restore Space Crew" }).click();
  // Without assets the sidebar counts it among the empty ones (ADR 0029).
  await expect(projectNav(page).getByRole("link", { name: "1 empty project" })).toBeVisible();
  await expect(main(page).getByText("Archived (1)")).toBeVisible();
});

test("a person without a project sees the empty state on the start and in the sidebar", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Crew");
  await inviteMember(baseURL, OUTSIDER);
  await signIn(page, OUTSIDER);

  await expect(
    projectNav(page).getByText("Not a member of any project", { exact: true }),
  ).toBeVisible();
  await expect(main(page).getByText("You are not a member of any project yet")).toBeVisible();
  await expect(main(page).getByText("Ask an admin to add you to a project.")).toBeVisible();
  await expect(main(page).getByRole("button", { name: "New project" })).toHaveCount(0);
});

test("a global admin sees “New project” on the start and the “Project” settings", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Crew");

  await page.goto("/");
  await expect(main(page).getByRole("button", { name: "New project" })).toBeVisible();
  await page.goto("/p/space-crew/settings");
  const section = main(page).getByRole("region", { name: "Project" });
  await expect(section.getByRole("button", { name: "Archive Space Crew" })).toBeVisible();
});

// The "Project" section of the settings (ADR 0029): edit, color, archive and restore for the project admin; the
// commenter does not see it; the description is in the project header as rendered Markdown.
test("a project admin edits name, description and color in the settings, archives and restores", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Crew");
  const projectAdmin = ROLE_USERS.project_admin;
  await inviteMember(baseURL, {
    ...projectAdmin,
    memberships: [{ project: "space-crew", role: "project_admin" }],
  });
  await signIn(page, projectAdmin);

  await page.goto("/p/space-crew/settings");
  const section = main(page).getByRole("region", { name: "Project" });
  await expect(section.getByLabel("Name")).toHaveValue("Space Crew");
  // The address is only shown as information; the web UI never changes the slug (ADR 0016).
  await expect(section.getByText("/p/space-crew", { exact: true })).toBeVisible();
  await expect(section.getByLabel("Slug")).toHaveCount(0);
  const colors = section.getByRole("radiogroup", { name: "Color" });
  // The first project gets the palette's first color.
  await expect(colors.getByRole("radio", { name: "Amber" })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  await section.getByLabel("Name").fill("Star Crew");
  await section.getByLabel("Description").fill("A game about **Drone Mine** and *stars*");
  // By keyboard: the right arrow selects the next crate color.
  await colors.getByRole("radio", { name: "Amber" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(colors.getByRole("radio", { name: "Violet" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("Saved");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Star Crew", level: 1 })).toBeVisible();
  const description = page.locator("[data-slot=project-description]");
  await expect(description.locator("strong")).toHaveText("Drone Mine");
  await expect(description.locator("em")).toHaveText("stars");
  await expect(description).not.toContainText("**");
  await expect(colors.getByRole("radio", { name: "Violet" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(section.getByLabel("Description")).toHaveValue(
    "A game about **Drone Mine** and *stars*",
  );

  await section.getByRole("button", { name: "Archive Star Crew" }).click();
  const confirm = page.getByRole("dialog", { name: "Archive “Star Crew”?" });
  await confirm.getByRole("button", { name: "Archive" }).click();
  await expect(confirm).toBeHidden();
  await expect(main(page).getByText("Archived", { exact: true })).toBeVisible();
  await expect(projectNav(page).getByRole("link", { name: /^Star Crew/ })).toHaveCount(0);

  await section.getByRole("button", { name: "Restore Star Crew" }).click();
  await expect(section.getByRole("button", { name: "Archive Star Crew" })).toBeVisible();
  await expect(projectNav(page).getByRole("link", { name: /^Star Crew/ })).toBeVisible();
});

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the settings with the “Project” section and the archive confirmation fit the phone", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    await seed(baseURL).createProject("Space Crew");
    const patched = await page.request.patch("/api/v1/projects/space-crew", {
      headers: { Origin: new URL(baseURL).origin },
      data: { description: "A game about **Drone Mine**, with [a wiki](https://example.com)" },
    });
    expect(patched.status()).toBe(200);

    await page.goto("/p/space-crew/settings");
    const section = main(page).getByRole("region", { name: "Project" });
    await expect(section.getByRole("radio")).toHaveCount(10);
    await expect(page.locator("[data-slot=project-description] strong")).toBeVisible();
    await expect(main(page).getByRole("region", { name: "Consumers" })).toBeVisible();
    // The link in the description's running text falls under the "inline" exception in `smallTargets`.
    await expectPhoneFit(page, "project settings");

    await section.getByRole("button", { name: "Archive Space Crew" }).click();
    await expect(page.getByRole("dialog", { name: "Archive “Space Crew”?" })).toBeVisible();
    await expectPhoneFit(page, "archive confirmation");
  });
});

test("a global admin sees the address only as information; saving never changes the slug", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Crew");

  await page.goto("/p/space-crew/settings");
  const section = main(page).getByRole("region", { name: "Project" });
  await expect(section.locator("[data-slot=project-address] dd").first()).toHaveText(
    "/p/space-crew",
  );
  await expect(section.getByLabel("Slug")).toHaveCount(0);
  await section.getByLabel("Name").fill("Star Crew");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("Saved");
  await expect(page).toHaveURL(/\/p\/space-crew\/settings$/);
  await expect(section.locator("[data-slot=project-address] dd").first()).toHaveText(
    "/p/space-crew",
  );
});

test("a commenter sees no “Project” section in the settings, and the server refuses the change", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Crew");
  const commenter = ROLE_USERS.commenter;
  await inviteMember(baseURL, {
    ...commenter,
    memberships: [{ project: "space-crew", role: "commenter" }],
  });
  await signIn(page, commenter);

  await page.goto("/p/space-crew/settings");
  await expect(main(page).getByRole("region", { name: "Consumers" })).toBeVisible();
  await expect(main(page).getByRole("region", { name: "Project" })).toHaveCount(0);
  await expect(main(page).getByLabel("Name")).toHaveCount(0);
  await expect(main(page).getByRole("radiogroup", { name: "Color" })).toHaveCount(0);

  const res = await page.request.patch("/api/v1/projects/space-crew", {
    headers: { Origin: new URL(baseURL).origin },
    data: { color: "teal" },
  });
  expect(res.status()).toBe(403);
});
