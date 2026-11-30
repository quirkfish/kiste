import type { Page } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { inviteMember, OUTSIDER, type Person, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { expectPhoneFit, projectNav } from "./helpers.ts";

// Projekte nach Rolle (#194, F-72, ADR 0016): anlegen auf dem Start nur globale Admins, bearbeiten und archivieren in den
// Einstellungen und wiederherstellen unter „Archiviert“ auf dem Start nur der Projekt-Admin (ADR 0029); wer in keinem
// Projekt ist, sieht einen Leerzustand. Der Server bleibt maßgeblich.

/** Meldet `person` (aus `inviteMember`) über das Formular an; danach steht der Start da. */
async function signIn(page: Page, person: Person) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Handle").fill(person.handle);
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
  await seed(baseURL).createProject("Space Boys");
  const editor = ROLE_USERS.editor;
  await inviteMember(baseURL, {
    ...editor,
    memberships: [{ project: "space-boys", role: "editor" }],
  });
  await signIn(page, editor);

  await page.goto("/");
  await expect(main(page).getByRole("link", { name: "Space Boys" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "New project" })).toHaveCount(0);
  await page.goto("/p/space-boys/settings");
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
  const space = await data.createProject("Space Boys");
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
      { project: "space-boys", role: "project_admin" },
      { project: "moon-base", role: "editor" },
    ],
  });
  await signIn(page, projectAdmin);

  await main(page).getByText("Archived (2)").click();
  await expect(main(page).getByRole("button", { name: "Restore Moon Base" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "New project" })).toHaveCount(0);
  await main(page).getByRole("button", { name: "Restore Space Boys" }).click();
  // Ohne Assets zählt die Seitenleiste es unter den leeren (ADR 0029).
  await expect(projectNav(page).getByRole("link", { name: "1 empty project" })).toBeVisible();
  await expect(main(page).getByText("Archived (1)")).toBeVisible();
});

test("a person without a project sees the empty state on the start and in the sidebar", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Boys");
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
  await seed(baseURL).createProject("Space Boys");

  await page.goto("/");
  await expect(main(page).getByRole("button", { name: "New project" })).toBeVisible();
  await page.goto("/p/space-boys/settings");
  const section = main(page).getByRole("region", { name: "Project" });
  await expect(section.getByRole("button", { name: "Archive Space Boys" })).toBeVisible();
});

// Der Abschnitt „Projekt“ der Einstellungen (#392, ADR 0029): Bearbeiten, Farbe, Archivieren und Wiederherstellen für den
// Projekt-Admin; der Kommentator sieht ihn nicht; die Beschreibung steht im Projektkopf als gerendertes Markdown.
test("a project admin edits name, description and color in the settings, archives and restores", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Boys");
  const projectAdmin = ROLE_USERS.project_admin;
  await inviteMember(baseURL, {
    ...projectAdmin,
    memberships: [{ project: "space-boys", role: "project_admin" }],
  });
  await signIn(page, projectAdmin);

  await page.goto("/p/space-boys/settings");
  const section = main(page).getByRole("region", { name: "Project" });
  await expect(section.getByLabel("Name")).toHaveValue("Space Boys");
  // Die Adresse steht nur als Information da; die Web-UI ändert den Slug nie (ADR 0016).
  await expect(section.getByText("/p/space-boys", { exact: true })).toBeVisible();
  await expect(section.getByLabel("Slug")).toHaveCount(0);
  const colors = section.getByRole("radiogroup", { name: "Color" });
  // Das erste Projekt bekommt die erste Farbe der Palette.
  await expect(colors.getByRole("radio", { name: "Amber" })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  await section.getByLabel("Name").fill("Star Boys");
  await section.getByLabel("Description").fill("A game about **Drohnenmine** and *stars*");
  // Per Tastatur: Pfeil nach rechts wählt die nächste Kiste.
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
  await expect(page.getByRole("heading", { name: "Star Boys", level: 1 })).toBeVisible();
  const description = page.locator("[data-slot=project-description]");
  await expect(description.locator("strong")).toHaveText("Drohnenmine");
  await expect(description.locator("em")).toHaveText("stars");
  await expect(description).not.toContainText("**");
  await expect(colors.getByRole("radio", { name: "Violet" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(section.getByLabel("Description")).toHaveValue(
    "A game about **Drohnenmine** and *stars*",
  );

  await section.getByRole("button", { name: "Archive Star Boys" }).click();
  const confirm = page.getByRole("dialog", { name: "Archive “Star Boys”?" });
  await confirm.getByRole("button", { name: "Archive" }).click();
  await expect(confirm).toBeHidden();
  await expect(main(page).getByText("Archived", { exact: true })).toBeVisible();
  await expect(projectNav(page).getByRole("link", { name: /^Star Boys/ })).toHaveCount(0);

  await section.getByRole("button", { name: "Restore Star Boys" }).click();
  await expect(section.getByRole("button", { name: "Archive Star Boys" })).toBeVisible();
  await expect(projectNav(page).getByRole("link", { name: /^Star Boys/ })).toBeVisible();
});

test.describe("phone, 390 × 844", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the settings with the “Project” section and the archive confirmation fit the phone", async ({
    page,
    baseURL,
  }) => {
    await setupAdmin(page);
    await seed(baseURL).createProject("Space Boys");
    const patched = await page.request.patch("/api/v1/projects/space-boys", {
      headers: { Origin: new URL(baseURL).origin },
      data: { description: "A game about **Drohnenmine**, with [a wiki](https://example.com)" },
    });
    expect(patched.status()).toBe(200);

    await page.goto("/p/space-boys/settings");
    const section = main(page).getByRole("region", { name: "Project" });
    await expect(section.getByRole("radio")).toHaveCount(10);
    await expect(page.locator("[data-slot=project-description] strong")).toBeVisible();
    await expect(main(page).getByRole("region", { name: "Consumers" })).toBeVisible();
    // Der Link im Fließtext der Beschreibung fällt unter die Ausnahme „inline“ in `smallTargets`.
    await expectPhoneFit(page, "project settings");

    await section.getByRole("button", { name: "Archive Space Boys" }).click();
    await expect(page.getByRole("dialog", { name: "Archive “Space Boys”?" })).toBeVisible();
    await expectPhoneFit(page, "archive confirmation");
  });
});

test("a global admin sees the address only as information; saving never changes the slug", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Boys");

  await page.goto("/p/space-boys/settings");
  const section = main(page).getByRole("region", { name: "Project" });
  await expect(section.locator("[data-slot=project-address] dd").first()).toHaveText(
    "/p/space-boys",
  );
  await expect(section.getByLabel("Slug")).toHaveCount(0);
  await section.getByLabel("Name").fill("Star Boys");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status")).toHaveText("Saved");
  await expect(page).toHaveURL(/\/p\/space-boys\/settings$/);
  await expect(section.locator("[data-slot=project-address] dd").first()).toHaveText(
    "/p/space-boys",
  );
});

test("a commenter sees no “Project” section in the settings, and the server refuses the change", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Boys");
  const commenter = ROLE_USERS.commenter;
  await inviteMember(baseURL, {
    ...commenter,
    memberships: [{ project: "space-boys", role: "commenter" }],
  });
  await signIn(page, commenter);

  await page.goto("/p/space-boys/settings");
  await expect(main(page).getByRole("region", { name: "Consumers" })).toBeVisible();
  await expect(main(page).getByRole("region", { name: "Project" })).toHaveCount(0);
  await expect(main(page).getByLabel("Name")).toHaveCount(0);
  await expect(main(page).getByRole("radiogroup", { name: "Color" })).toHaveCount(0);

  const res = await page.request.patch("/api/v1/projects/space-boys", {
    headers: { Origin: new URL(baseURL).origin },
    data: { color: "teal" },
  });
  expect(res.status()).toBe(403);
});
