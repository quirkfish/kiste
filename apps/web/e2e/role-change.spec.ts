import { seed, setupAdmin } from "./data.ts";
import { apiAs, inviteMember, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { assetAction } from "./helpers.ts";

// The role in the web UI follows the server live: whoever is demoted while the page is open gets 403
// `insufficient_role` on the next action, and the UI reloads the project list with the new role. The network is
// checked, not the text in the page: since the buttons disappear by role, the message goes with them.

test("a demoted editor gets 403 insufficient_role on the next action and the project list reloads with the new role", async ({
  page: admin,
  openAs,
  baseURL,
}) => {
  await setupAdmin(admin);
  const data = seed(baseURL);
  await data.createProject("Space Crew");
  const note = await data.createNote("space-crew", "Briefing");
  const editor = ROLE_USERS.editor;
  const member = await inviteMember(baseURL, {
    ...editor,
    memberships: [{ project: "space-crew", role: "editor" }],
  });
  // The editor in a context of their own; `admin` keeps the admin's session for the demotion.
  const page = await openAs(editor);

  await page.goto(`/p/space-crew/a/${note.slug}`);
  await expect(page.getByRole("heading", { name: "Briefing", level: 1 })).toBeVisible();
  const before = await page.request.get("/api/v1/projects");
  expect((await before.json()).items).toEqual([expect.objectContaining({ role: "editor" })]);

  // If the project list reloads before the click (e.g. on focus), the page already knows the new role and the button
  // disappears. So such requests wait until the 403 is there: that way the stale button stays.
  let denied = () => {};
  const afterDenial = new Promise<void>((resolve) => {
    denied = resolve;
  });
  await page.route("**/api/v1/projects", async (route) => {
    if (route.request().method() === "GET") await afterDenial;
    await route.continue();
  });

  // The admin makes the person a viewer through the members API; the stale button is still there.
  const demoted = await apiAs(
    admin.context(),
    "PATCH",
    `/api/v1/projects/space-crew/members/${member.id}`,
    { role: "viewer" },
  );
  expect(demoted.status()).toBe(200);

  // Responses in the order they arrive: the project list must come again *after* the 403.
  // The slot in the list is taken when the response arrives, the text once the body has been read.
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
