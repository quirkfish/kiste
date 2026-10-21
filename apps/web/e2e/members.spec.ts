import type { APIRequestContext } from "@playwright/test";
import { createMember, MEMBER, seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

// Mitgliederverwaltung in den Projekteinstellungen (#193) gegen den echten Server (#186): Ein globaler Admin fügt einen
// Menschen hinzu, ändert seine Rolle und entfernt ihn; der Mensch sieht das Projekt nur dazwischen. Die Seite sperrt nichts
// ab: Ein Bearbeiter, der die Adresse kennt, bekommt die 404-Seite, und der Server lehnt jede Änderung mit 403 ab.

/** Die Slugs der Projekte, die die Session dieses Kontexts sieht. */
const visibleProjects = async (request: APIRequestContext) => {
  const res = await request.get("/api/v1/projects");
  expect(res.status()).toBe(200);
  return ((await res.json()).items as { slug: string; role: string }[]).map(
    (p) => `${p.slug} ${p.role}`,
  );
};

test("a global admin adds, changes and removes a member; the member sees the project only in between; an editor gets 404 and 403", async ({
  page,
  browser,
  dataDir,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Boys");
  createMember(dataDir);

  // Der Mensch meldet sich in einem zweiten Kontext an.
  const other = await browser.newContext({ baseURL });
  const memberPage = await other.newPage();
  await memberPage.goto("/login");
  await memberPage.getByLabel("Handle").fill(MEMBER.handle);
  await memberPage.getByLabel("Password").fill(MEMBER.password);
  await memberPage.getByRole("button", { name: "Sign in" }).click();
  await expect(memberPage.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  const memberId = (
    (await (await other.request.get("/api/v1/auth/me")).json()) as {
      user: { id: string };
    }
  ).user.id;
  expect(await visibleProjects(other.request)).toEqual([]);
  expect((await other.request.get("/api/v1/projects/space-boys")).status()).toBe(404);

  // Hinzufügen als Betrachter (Vorbelegung).
  await page.goto("/p/space-boys/settings");
  await expect(page.getByRole("heading", { name: "Members", level: 2 })).toBeVisible();
  await expect(page.getByText("No members yet")).toBeVisible();
  await page.getByRole("button", { name: "Add member" }).click();
  const dialog = page.getByRole("dialog", { name: "Add member" });
  await dialog.getByLabel("Person").selectOption({ label: `${MEMBER.name} (@${MEMBER.handle})` });
  await expect(dialog.getByLabel("Role")).toHaveValue("viewer");
  await dialog.getByRole("button", { name: "Add member" }).click();
  await expect(dialog).toBeHidden();
  const role = page.getByRole("combobox", { name: `Role of ${MEMBER.name}` });
  await expect(role).toHaveValue("viewer");
  expect(await visibleProjects(other.request)).toEqual(["space-boys viewer"]);

  // Rolle ändern: speichert sofort.
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().endsWith(`/members/${memberId}`),
  );
  await role.selectOption("editor");
  expect((await saved).status()).toBe(200);
  await expect(role).toHaveValue("editor");
  expect(await visibleProjects(other.request)).toEqual(["space-boys editor"]);

  // Der Bearbeiter kennt die Adresse: die 404-Seite, kein Reiter; der Server lehnt jede Änderung ab.
  await memberPage.goto("/p/space-boys/settings");
  await expect(memberPage.getByRole("heading", { name: "Page not found", level: 1 })).toBeVisible();
  await expect(memberPage.getByRole("list", { name: "Members" })).toHaveCount(0);
  await memberPage.goto("/p/space-boys");
  await expect(memberPage.getByRole("link", { name: "Candidate sets" })).toBeVisible();
  await expect(memberPage.getByRole("link", { name: "Settings" })).toHaveCount(0);
  const headers = { Origin: new URL(baseURL).origin };
  const members = "/api/v1/projects/space-boys/members";
  for (const res of [
    await other.request.post(members, { headers, data: { userId: memberId, role: "viewer" } }),
    await other.request.patch(`${members}/${memberId}`, {
      headers,
      data: { role: "project_admin" },
    }),
    await other.request.delete(`${members}/${memberId}`, { headers }),
  ]) {
    expect(res.status(), res.url()).toBe(403);
    expect((await res.json()).error.code).toBe("insufficient_role");
  }
  expect((await other.request.get(members)).status()).toBe(403);

  // Entfernen nach der Rückfrage.
  await page.getByRole("button", { name: `Remove ${MEMBER.name}` }).click();
  const confirm = page.getByRole("dialog", { name: `Remove ${MEMBER.name}?` });
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("No members yet")).toBeVisible();
  expect(await visibleProjects(other.request)).toEqual([]);
  expect((await other.request.get("/api/v1/projects/space-boys")).status()).toBe(404);

  await other.close();
});
