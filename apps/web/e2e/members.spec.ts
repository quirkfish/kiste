import type { APIRequestContext } from "@playwright/test";
import { seed, setupAdmin } from "./data.ts";
import { apiAs, inviteMember, OUTSIDER } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";

// Member management in the project settings against the real server: a global admin adds a human, changes their role
// and removes them; the human sees the project only in between. An editor who knows the address sees no members, and
// the server rejects every change with 403.

/** The slugs of the projects this context's session sees. */
const visibleProjects = async (request: APIRequestContext) => {
  const res = await request.get("/api/v1/projects");
  expect(res.status()).toBe(200);
  return ((await res.json()).items as { slug: string; role: string }[]).map(
    (p) => `${p.slug} ${p.role}`,
  );
};

test("a global admin adds, changes and removes a member; the member sees the project only in between; an editor sees no members and gets 403", async ({
  page,
  openAs,
  baseURL,
}) => {
  await setupAdmin(page);
  await seed(baseURL).createProject("Space Crew");
  const person = OUTSIDER;
  const memberId = (await inviteMember(baseURL, person)).id;

  // The human signs in in a second context.
  const memberPage = await openAs(person);
  const other = memberPage.context();
  await memberPage.goto("/");
  await expect(memberPage.getByRole("heading", { name: "Start", level: 1 })).toBeVisible();
  expect(await visibleProjects(other.request)).toEqual([]);
  expect((await other.request.get("/api/v1/projects/space-crew")).status()).toBe(404);

  // Add as viewer (the default).
  await page.goto("/p/space-crew/settings");
  await expect(page.getByRole("heading", { name: "Members", level: 2 })).toBeVisible();
  await expect(page.getByText("No members yet")).toBeVisible();
  await page.getByRole("button", { name: "Add member" }).click();
  const dialog = page.getByRole("dialog", { name: "Add member" });
  await dialog.getByLabel("Person").selectOption({ label: `${person.name} (@${person.handle})` });
  await expect(dialog.getByLabel("Role")).toHaveValue("viewer");
  await dialog.getByRole("button", { name: "Add member" }).click();
  await expect(dialog).toBeHidden();
  const role = page.getByRole("combobox", { name: `Role of ${person.name}` });
  await expect(role).toHaveValue("viewer");
  expect(await visibleProjects(other.request)).toEqual(["space-crew viewer"]);

  // Change role: saves at once.
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().endsWith(`/members/${memberId}`),
  );
  await role.selectOption("editor");
  expect((await saved).status()).toBe(200);
  await expect(role).toHaveValue("editor");
  expect(await visibleProjects(other.request)).toEqual(["space-crew editor"]);

  // In the settings the editor sees only the consumers (ADR 0026), no members; the server rejects every change.
  await memberPage.goto("/p/space-crew/settings");
  await expect(memberPage.getByRole("heading", { name: "Consumers", level: 2 })).toBeVisible();
  await expect(memberPage.getByRole("list", { name: "Members" })).toHaveCount(0);
  await expect(memberPage.getByRole("heading", { name: "Members", level: 2 })).toHaveCount(0);
  const members = "/api/v1/projects/space-crew/members";
  for (const res of [
    await apiAs(other, "POST", members, { userId: memberId, role: "viewer" }),
    await apiAs(other, "PATCH", `${members}/${memberId}`, { role: "project_admin" }),
    await apiAs(other, "DELETE", `${members}/${memberId}`),
  ]) {
    expect(res.status(), res.url()).toBe(403);
    expect((await res.json()).error.code).toBe("insufficient_role");
  }
  expect((await other.request.get(members)).status()).toBe(403);

  // Remove after the confirmation.
  await page.getByRole("button", { name: `Remove ${person.name}` }).click();
  const confirm = page.getByRole("dialog", { name: `Remove ${person.name}?` });
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("No members yet")).toBeVisible();
  expect(await visibleProjects(other.request)).toEqual([]);
  expect((await other.request.get("/api/v1/projects/space-crew")).status()).toBe(404);
});
