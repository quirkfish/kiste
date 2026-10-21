import type { Page } from "@playwright/test";
import { createMember, MEMBER, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";
import { projectNav } from "./helpers.ts";

// Die Projektliste nach Rolle (#194, F-72, ADR 0016): Projekte anlegen nur globale Admins, bearbeiten und archivieren
// nur der Projekt-Admin; wer in keinem Projekt ist, sieht einen Leerzustand. Der Server bleibt maßgeblich.

/** Meldet den Menschen aus `createMember` an; danach steht der Eingang da. */
async function signIn(page: Page) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Handle").fill(MEMBER.handle);
  await page.getByLabel("Password").fill(MEMBER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
}

const main = (page: Page) => page.getByRole("main");

test("an editor sees neither “New project” nor “Edit” and “Archive”; the server refuses POST /projects", async ({
  page,
  dataDir,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Boys");
  createMember(dataDir, [{ project: "space-boys", role: "editor" }]);
  await signIn(page);

  await page.goto("/projekte");
  await expect(main(page).getByRole("link", { name: "Space Boys" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "New project" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Edit Space Boys" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Archive Space Boys" })).toHaveCount(0);

  const res = await page.request.post("/api/v1/projects", {
    headers: { Origin: new URL(baseURL).origin },
    data: { name: "Eigenes Projekt" },
  });
  expect(res.status()).toBe(403);
  expect((await res.json()).error.code).toBe("admin_required");
});

test("a project admin sees “Edit” and “Archive” on their project, but no “New project”", async ({
  page,
  dataDir,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  await data.createProject("Moon Base");
  createMember(dataDir, [
    { project: "space-boys", role: "project_admin" },
    { project: "moon-base", role: "editor" },
  ]);
  await signIn(page);

  await page.goto("/projekte");
  await expect(main(page).getByRole("button", { name: "Edit Space Boys" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "Archive Space Boys" })).toBeVisible();
  await expect(main(page).getByRole("link", { name: "Moon Base" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "Edit Moon Base" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Archive Moon Base" })).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "New project" })).toHaveCount(0);
});

test("a person without a project sees the empty state on the project list, in the sidebar and in the inbox", async ({
  page,
  dataDir,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Boys");
  createMember(dataDir, []);
  await signIn(page);

  await expect(
    page.getByRole("heading", { name: "You are not a member of any project yet", level: 2 }),
  ).toBeVisible();
  await expect(page.getByText("All done")).toHaveCount(0);
  await expect(
    projectNav(page).getByText("Not a member of any project", { exact: true }),
  ).toBeVisible();

  await page.goto("/projekte");
  await expect(main(page).getByText("You are not a member of any project yet")).toBeVisible();
  await expect(main(page).getByText("Ask an admin to add you to a project.")).toBeVisible();
  await expect(main(page).getByRole("button", { name: "New project" })).toHaveCount(0);
});

test("a global admin sees “New project”, “Edit” and “Archive”", async ({ page, baseURL }) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Boys");

  await page.goto("/projekte");
  await expect(main(page).getByRole("button", { name: "New project" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "Edit Space Boys" })).toBeVisible();
  await expect(main(page).getByRole("button", { name: "Archive Space Boys" })).toBeVisible();
});
