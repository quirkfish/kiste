import { seed, setupAdmin } from "./data.ts";
import { apiAs, inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { assetAction } from "./helpers.ts";

// Die Rolle im Web folgt dem Server live (#189): Wer herabgestuft wird, während die Seite offen ist, bekommt bei der
// nächsten Aktion 403 `insufficient_role`, und die Oberfläche lädt die Projektliste mit der neuen Rolle nach. Geprüft
// wird das Netz, nicht der Text in der Seite: Seit die Knöpfe nach der Rolle verschwinden (#190), geht die Meldung mit.

test("a demoted editor gets 403 insufficient_role on the next action and the project list reloads with the new role", async ({
  page: admin,
  openAs,
  baseURL,
}) => {
  await setupAdmin(admin);
  const data = seed(baseURL);
  await data.createProject("Space Boys");
  const note = await data.createNote("space-boys", "Briefing");
  const editor = ROLE_USERS.editor;
  const member = await inviteMember(baseURL, {
    ...editor,
    memberships: [{ project: "space-boys", role: "editor" }],
  });
  // Der Bearbeiter in einem eigenen Kontext; `admin` behält die Session des Admins für die Herabstufung.
  const page = await openAs(editor);

  await page.goto(`/p/space-boys/a/${note.slug}`);
  await expect(page.getByRole("heading", { name: "Briefing", level: 1 })).toBeVisible();
  const before = await page.request.get("/api/v1/projects");
  expect((await before.json()).items).toEqual([expect.objectContaining({ role: "editor" })]);

  // Lädt die Projektliste vor dem Klick nach (etwa beim Fokus), kennt die Seite die neue Rolle schon, und der Knopf
  // verschwindet (#190). Darum warten solche Anfragen, bis das 403 da ist: So bleibt der Knopf veraltet stehen.
  let denied = () => {};
  const afterDenial = new Promise<void>((resolve) => {
    denied = resolve;
  });
  await page.route("**/api/v1/projects", async (route) => {
    if (route.request().method() === "GET") await afterDenial;
    await route.continue();
  });

  // Der Admin macht die Person über die Mitglieder-API (#186) zur Betrachterin; der Knopf ist veraltet noch da.
  const demoted = await apiAs(
    admin.context(),
    "PATCH",
    `/api/v1/projects/space-boys/members/${member.id}`,
    { role: "viewer" },
  );
  expect(demoted.status()).toBe(200);

  // Antworten in der Reihenfolge ihres Eintreffens: Die Projektliste muss *nach* dem 403 neu kommen.
  // Der Platz in der Liste entsteht beim Eintreffen der Antwort, der Text, sobald der Body gelesen ist.
  const events: string[] = [];
  page.on("response", async (r) => {
    const path = new URL(r.url()).pathname;
    const method = r.request().method();
    const archive = method === "POST" && path === `/api/v1/assets/${note.id}/archive`;
    const projects = method === "GET" && path === "/api/v1/projects";
    if (!archive && !projects) return;
    const at = events.push("pending") - 1;
    if (archive) denied();
    const body = await r.json();
    events[at] = archive
      ? `archive ${r.status()} ${body.error?.code}`
      : `projects ${body.items.map((p: { role: string }) => p.role).join(",")}`;
  });
  await assetAction(page, "Archive");

  await expect
    .poll(() => {
      const denied = events.indexOf("archive 403 insufficient_role");
      return denied >= 0 && events.slice(denied + 1).includes("projects viewer");
    })
    .toBe(true);
});
