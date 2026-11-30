import type { ProjectRole } from "@kiste/core";
import type { Locator, Page } from "@playwright/test";
import { seed, seedAsAgent, setupAdmin } from "./data.ts";
import { apiAs, inviteMember, OUTSIDER, type Person, ROLE_USERS } from "./data-team.ts";
import { expect, test } from "./fixtures.ts";
import { assetTab, projectNav } from "./helpers.ts";

// Die Rollenmatrix gegen den echten Server (#198, F-72, ADR 0016): Je Rolle sperrt die Oberfläche genau, was der Server
// sperrt. Die Erwartung je Rolle steht als Tabelle von Hand hier (nach F-72), nicht aus `can.ts` oder `roleAllows`
// berechnet, sonst prüfte der Test die Tabelle gegen sich selbst. Je Test ein eingeladener Mensch in einem Kontext aus
// `openAs`, daneben `page` als Admin; jeder Kontext läuft unter der CSP-Wache der Fixtures.

const A = { name: "Space Boys", slug: "space-boys" };
const B = { name: "Moon Base", slug: "moon-base" };
const THREAD = "Rumpf zu kurz";

/**
 * Projekt A mit dem Bild „Hull“ (zwei Versionen, die zweite in Prüfung), einem offenen Thread des Admins, der `person`
 * erwähnt (die Frage „Erwähnt dich“ auf dem Start), und einem Kandidaten-Set von ComfyUI mit drei Kandidaten, #1 ist sein
 * Favorit und damit die Wahl (ADR 0020); Projekt B mit einer Notiz, ohne Mitgliedschaft. `person` wird vor der Erwähnung eingeladen (erwähnt werden
 * nur Mitglieder), mit `role` in A oder ohne Mitgliedschaft.
 */
async function seedMatrix(page: Page, baseURL: string, person: Person, role?: ProjectRole) {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject(A.name);
  await data.createProject(B.name);
  const hull = await data.createImage(A.slug, "Hull");
  await data.addImageVersion(hull.id, "hull-v2.png", "länger");
  await data.setStatus(hull.id, 2, "review");
  const note = await data.createNote(B.slug, "Briefing");
  const comfy = await seedAsAgent(baseURL, "comfy-bot", "ComfyUI");
  const { set } = await comfy.createCandidateSet(A.slug, "Anchor Run", 3);
  await comfy.setFavorite(set.id, 1);
  const user = await inviteMember(baseURL, {
    ...person,
    memberships: role ? [{ project: A.slug, role }] : [],
  });
  // Der Thread hat den Admin als Autor (Session, nicht Admin-Token).
  const res = await apiAs(page.context(), "POST", `/api/v1/assets/${hull.id}/comments`, {
    body: `@${person.handle} ${THREAD}`,
  });
  expect(res.status()).toBe(201);
  const thread = (await res.json()) as { id: string };
  return { hull, note, set, thread, user };
}

/** Die Knöpfe der Tabelle im Issue, je mit dem Ort, an dem sie stehen. */
type Control =
  | "upload"
  | "move"
  | "archive"
  | "guestLink"
  | "guestLinks"
  | "editName"
  | "addTag"
  | "makeCurrent"
  | "review"
  | "approve"
  | "reject"
  | "write"
  | "reply"
  | "resolve"
  | "take"
  | "keep"
  | "pass"
  | "none";

/**
 * Was an der Asset-Seite (aktuelle Version 2, in Prüfung) zu finden ist, nach ADR 0029 in vier Teilen: Kopf, Leiste
 * und Reiter „Details“; das Menü „…“; die Reiter „Versionen“ und „Kommentare“.
 */
const ASSET_PAGE: Partial<Record<Control, (page: Page) => Locator>> = {
  upload: (page) => page.getByRole("button", { name: "Upload new version" }),
  guestLinks: (page) => page.getByRole("region", { name: "Guest links" }),
  editName: (page) => page.getByRole("button", { name: "Edit name" }),
  addTag: (page) => page.getByLabel("Add tag"),
  approve: (page) => status(page, 2).getByRole("button", { name: /^Approve/ }),
  reject: (page) => status(page, 2).getByRole("button", { name: /^Reject/ }),
};
const ASSET_MENU: Partial<Record<Control, (page: Page) => Locator>> = {
  move: (page) => page.getByRole("menuitem", { name: "Move", exact: true }),
  archive: (page) => page.getByRole("menuitem", { name: "Archive", exact: true }),
  guestLink: (page) => page.getByRole("menuitem", { name: "Guest link", exact: true }),
};
const ASSET_VERSIONS: Partial<Record<Control, (page: Page) => Locator>> = {
  makeCurrent: (page) => page.getByRole("button", { name: "Make version 1 current" }),
};
const ASSET_COMMENTS: Partial<Record<Control, (page: Page) => Locator>> = {
  write: (page) => comments(page).getByRole("button", { name: /Write a comment/ }),
  reply: (page) => comments(page).getByRole("button", { name: "Reply", exact: true }),
  resolve: (page) => comments(page).getByRole("button", { name: "Resolve" }),
};
/** Version 1 ist ein Entwurf: Nur dort gibt es „To review“ (Version 2 ist schon in Prüfung). */
const OLD_VERSION_PAGE: Partial<Record<Control, (page: Page) => Locator>> = {
  review: (page) => status(page, 1).getByRole("button", { name: "To review" }),
};
/** Die Seite des Sets (ADR 0020): #1 ist die Wahl, Nehmen und Behalten stehen also an #2. */
const takeButton = (page: Page) => page.getByRole("button", { name: "Take candidate 2" });
const SHEET: Partial<Record<Control, (page: Page) => Locator>> = {
  take: takeButton,
  keep: (page) => page.getByRole("button", { name: "Keep candidate 2" }),
  pass: (page) => sheetBar(page).getByRole("button", { name: /^Looks good/ }),
  none: (page) => sheetBar(page).getByRole("button", { name: /^None fits/ }),
};

/** Das Menü „…“ im Kopf des Sets (#422): dieselben Rechte wie vorher die Knöpfe; Papierkorb wie Archivieren ab Bearbeiter. */
const SET_MENU: Partial<Record<Control, (page: Page) => Locator>> = {
  move: (page) => page.getByRole("menuitem", { name: "Move", exact: true }),
  archive: (page) => page.getByRole("menuitem", { name: "Archive", exact: true }),
};

const status = (page: Page, version: number) =>
  page.getByRole("group", { name: `Status of version ${version}` });
const comments = (page: Page) => page.getByRole("region", { name: "Comments", exact: true });
const sheetBar = (page: Page) => page.getByRole("region", { name: "Decision" });

/** Was jede Rolle sieht (von Hand nach F-72): Bearbeiter ändert und entscheidet, nur der Projekt-Admin verschiebt. */
const VISIBLE: Record<ProjectRole, readonly Control[]> = {
  viewer: [],
  commenter: ["write", "reply", "resolve"],
  editor: [
    "upload",
    "archive",
    "guestLink",
    "guestLinks",
    "editName",
    "addTag",
    "makeCurrent",
    "review",
    "approve",
    "reject",
    "write",
    "reply",
    "resolve",
    "take",
    "keep",
    "pass",
    "none",
  ],
  project_admin: [
    "upload",
    "move",
    "archive",
    "guestLink",
    "guestLinks",
    "editName",
    "addTag",
    "makeCurrent",
    "review",
    "approve",
    "reject",
    "write",
    "reply",
    "resolve",
    "take",
    "keep",
    "pass",
    "none",
  ],
};
/** Der Rollenhinweis: nur für Betrachter und Kommentatoren. */
const NOTICE: Record<ProjectRole, string | null> = {
  viewer: "In this project you can only view.",
  commenter: "In this project you can view and comment.",
  editor: null,
  project_admin: null,
};

type Ids = Awaited<ReturnType<typeof seedMatrix>>;
type Probe = { method: "GET" | "POST" | "PUT" | "PATCH"; path: string; body?: unknown };

/**
 * Die Probe am Server je Knopf: dieselbe Aktion mit der Session des Menschen. Wo es geht, mit einem Körper, den der
 * Server ablehnt (`{}`, 400), damit nichts geschieht; die Rolle prüft er vorher. Das Panel der Gast-Links prüft das Lesen der
 * Liste (`GET`, ab Bearbeiter). `archive` steht zuletzt: Danach ist das Asset archiviert.
 */
const PROBES: Record<Control, (ids: Ids) => Probe> = {
  upload: ({ hull }) => ({ method: "POST", path: `/assets/${hull.id}/versions`, body: {} }),
  move: ({ hull }) => ({ method: "POST", path: `/assets/${hull.id}/move`, body: {} }),
  editName: ({ hull }) => ({ method: "PATCH", path: `/assets/${hull.id}`, body: {} }),
  addTag: ({ hull }) => ({ method: "PUT", path: `/assets/${hull.id}/tags`, body: {} }),
  makeCurrent: ({ hull }) => ({
    method: "POST",
    path: `/assets/${hull.id}/versions/1/make-current`,
  }),
  review: ({ hull }) => ({
    method: "POST",
    path: `/assets/${hull.id}/versions/1/status`,
    body: {},
  }),
  approve: ({ hull }) => ({
    method: "POST",
    path: `/assets/${hull.id}/versions/2/status`,
    body: {},
  }),
  reject: ({ hull }) => ({
    method: "POST",
    path: `/assets/${hull.id}/versions/2/status`,
    body: {},
  }),
  write: ({ hull }) => ({ method: "POST", path: `/assets/${hull.id}/comments`, body: {} }),
  reply: ({ hull, thread }) => ({
    method: "POST",
    path: `/assets/${hull.id}/comments`,
    body: { parentId: thread.id },
  }),
  resolve: ({ thread }) => ({ method: "POST", path: `/comments/${thread.id}/resolve`, body: {} }),
  // Eine Nummer, die es nicht gibt, und ein Grund, den es nicht gibt: Die Rolle prüft der Server vorher, mit Rolle
  // antwortet er 422, und das Set bleibt unentschieden. Nehmen und Passt schicken, was die Ansicht schickt (ADR 0021).
  take: ({ set }) => ({
    method: "PUT",
    path: `/candidate-sets/${set.id}/decision`,
    body: { kind: "picked", number: 99, makeCurrent: true },
  }),
  keep: ({ set }) => ({ method: "POST", path: `/candidate-sets/${set.id}/promote`, body: {} }),
  pass: ({ set }) => ({
    method: "PUT",
    path: `/candidate-sets/${set.id}/decision`,
    body: { kind: "picked", number: 99, makeCurrent: false },
  }),
  none: ({ set }) => ({
    method: "PUT",
    path: `/candidate-sets/${set.id}/decision`,
    body: { kind: "none", reasons: ["bogus"] },
  }),
  // Version 99 gibt es nicht: Die Rolle prüft der Server vorher, mit Rolle antwortet er 404, und es entsteht kein Link.
  guestLink: ({ hull }) => ({
    method: "POST",
    path: "/share-links",
    body: { assetId: hull.id, version: 99 },
  }),
  guestLinks: ({ hull }) => ({ method: "GET", path: `/assets/${hull.id}/share-links` }),
  archive: ({ hull }) => ({ method: "POST", path: `/assets/${hull.id}/archive` }),
};

/** Prüft je Knopf aus `where`, ob er da ist (vorher mit `roleLoaded` warten, bis die Seite die Rolle kennt). */
async function expectControls(
  page: Page,
  where: Partial<Record<Control, (page: Page) => Locator>>,
  visible: readonly Control[],
) {
  for (const [control, find] of Object.entries(where) as [Control, (page: Page) => Locator][]) {
    const locator = find(page);
    if (visible.includes(control)) await expect(locator, control).toBeVisible();
    else await expect(locator, control).toHaveCount(0);
  }
}

/** Wartet, bis die Seite die Rolle kennt: Rollenhinweis oder ein Knopf, den nur Bearbeiter haben. */
async function roleLoaded(page: Page, role: ProjectRole, writeControl: Locator) {
  const notice = NOTICE[role];
  if (notice) await expect(page.getByText(notice).first()).toBeVisible();
  else await expect(writeControl).toBeVisible();
}

/** Ändernde Requests an die API, die `page` von jetzt an stellt. */
function watchWrites(page: Page) {
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && path.startsWith("/api/")) {
      writes.push(`${request.method()} ${path}`);
    }
  });
  return writes;
}

const ROLES = Object.keys(VISIBLE) as ProjectRole[];

for (const role of ROLES) {
  test(`role matrix as ${role}: the UI shows exactly what the server allows`, async ({
    page,
    baseURL,
    openAs,
  }) => {
    const person = ROLE_USERS[role];
    const ids = await seedMatrix(page, baseURL, person, role);
    const member = await openAs(person);
    const visible = VISIBLE[role];
    const notice = NOTICE[role];
    const writes = role === "viewer" ? watchWrites(member) : [];

    // Asset-Seite.
    await member.goto(`/p/${A.slug}/a/${ids.hull.slug}`);
    await expect(member.getByRole("heading", { name: "Hull", level: 1 })).toBeVisible();
    await roleLoaded(member, role, member.getByRole("button", { name: "Upload new version" }));
    await expectControls(member, ASSET_PAGE, visible);
    // Das Menü „…“ gibt es nur, wenn darin etwas steht.
    const more = member.getByRole("button", { name: "More actions" });
    if (Object.keys(ASSET_MENU).some((control) => visible.includes(control as Control))) {
      await more.click();
      await expectControls(member, ASSET_MENU, visible);
      await member.keyboard.press("Escape");
    } else await expect(more).toHaveCount(0);
    await assetTab(member, "Versions");
    await expectControls(member, ASSET_VERSIONS, visible);
    await assetTab(member, "Comments");
    await expect(comments(member).getByText(THREAD)).toBeVisible();
    await expectControls(member, ASSET_COMMENTS, visible);
    if (notice) await expect(member.getByText(notice)).toBeVisible();
    else await expect(member.getByText(/In this project you can/)).toHaveCount(0);
    if (role === "viewer") await member.keyboard.press("a");

    await member.goto(`/p/${A.slug}/a/${ids.hull.slug}?v=1`);
    // Der Kopf zeigt den Status der angezeigten Version: Version 1 ist ein Entwurf.
    await expect(
      member.locator("main header").first().getByText("Draft", { exact: true }),
    ).toBeVisible();
    await roleLoaded(member, role, member.getByRole("button", { name: "Upload new version" }));
    await expectControls(member, OLD_VERSION_PAGE, visible);

    // Seite des Sets: Ohne `write` nur die Marken, keine Aktionen und keine Kürzel.
    await member.goto(`/p/${A.slug}/sets/anchor-run`);
    await expect(
      member.getByRole("list", { name: "Candidates" }).getByRole("listitem"),
    ).toHaveCount(3);
    await expect(member.locator('li[data-number="1"]').getByText("Agent's favorite")).toBeVisible();
    await roleLoaded(member, role, takeButton(member));
    await expectControls(member, SHEET, visible);
    // Kopf des Sets: das Menü „…“ wie auf der Asset-Seite; ohne einen Eintrag fehlt es.
    const setMore = member.getByRole("button", { name: "More actions" });
    if (Object.keys(SET_MENU).some((control) => visible.includes(control as Control))) {
      await setMore.click();
      await expectControls(member, SET_MENU, visible);
      await expect(member.getByRole("menuitem", { name: "Move to trash" })).toBeVisible();
      await member.keyboard.press("Escape");
      await expect(member.getByRole("menu")).toHaveCount(0);
    } else await expect(setMore).toHaveCount(0);
    if (role === "viewer") {
      for (const key of ["n", "b", "p", "x"]) await member.keyboard.press(key);
      await expect(member.locator("[data-slot=held-notice]")).toHaveCount(0);
      await expect(member.getByRole("dialog")).toHaveCount(0);
    }

    // Start: die Frage „Erwähnt dich“ (der Server zeigt sie jeder Rolle) führt auf die Seite des Assets, wo die Knöpfe
    // der Rolle stehen (oben geprüft).
    await member.goto("/");
    await member
      .getByRole("region", { name: /^Questions for you/ })
      .getByRole("link", { name: /^Hull/ })
      .click();
    // Eine Erwähnung öffnet den Reiter „Kommentare“ (ADR 0029).
    await expect(member).toHaveURL(new RegExp(`/p/${A.slug}/a/hull\\?tab=comments$`));
    await expect(member.getByRole("heading", { name: "Hull", level: 1 })).toBeVisible();
    await expect(member.getByText(THREAD)).toBeVisible();
    if (role === "viewer") {
      await member.keyboard.press("c");
      await member.keyboard.press("a");
      await expect(member.getByRole("combobox", { name: "New comment" })).toHaveCount(0);
      // Kürzel ohne Recht lösen nichts aus: kein Request an die API, auch nicht verspätet.
      await member.goto("/bibliothek");
      await expect(member.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
      expect(writes).toEqual([]);
    }

    // Server: Jede versteckte Aktion antwortet 403 `insufficient_role`, keine sichtbare 403.
    const results: string[] = [];
    const expected: string[] = [];
    for (const [control, probe] of Object.entries(PROBES) as [Control, (ids: Ids) => Probe][]) {
      const { method, path, body } = probe(ids);
      const res = await apiAs(member.context(), method, `/api/v1${path}`, body);
      const code = res.status() === 403 ? (await res.json()).error?.code : null;
      results.push(`${control} ${res.status() === 403 ? `403 ${code}` : "allowed"}`);
      expected.push(
        `${control} ${visible.includes(control) ? "allowed" : "403 insufficient_role"}`,
      );
    }
    expect(results).toEqual(expected);

    // Projekt B: wie ein unbekanntes Projekt (404, gleicher Fehler), auch über sein Asset.
    const unknownProject = await apiAs(member.context(), "GET", "/api/v1/projects/no-such-project");
    const otherProject = await apiAs(member.context(), "GET", `/api/v1/projects/${B.slug}`);
    expect(otherProject.status()).toBe(404);
    expect((await otherProject.json()).error.code).toBe((await unknownProject.json()).error.code);
    const unknownAsset = await apiAs(
      member.context(),
      "GET",
      "/api/v1/assets/00000000000000000000000000",
    );
    const otherAsset = await apiAs(member.context(), "GET", `/api/v1/assets/${ids.note.id}`);
    expect(otherAsset.status()).toBe(404);
    expect((await otherAsset.json()).error.code).toBe((await unknownAsset.json()).error.code);
    // Projekte anlegen nur globale Admins.
    const created = await apiAs(member.context(), "POST", "/api/v1/projects", { name: "Eigenes" });
    expect(created.status()).toBe(403);
    expect((await created.json()).error.code).toBe("admin_required");
  });
}

test("without any membership: empty sidebar, GET /projects is empty, an asset address of A shows the 404 page", async ({
  page,
  baseURL,
  openAs,
}) => {
  const ids = await seedMatrix(page, baseURL, OUTSIDER);
  const outsider = await openAs(OUTSIDER);

  await outsider.goto("/");
  await expect(
    projectNav(outsider).getByText("Not a member of any project", { exact: true }),
  ).toBeVisible();
  for (const project of [A, B]) {
    await expect(projectNav(outsider).getByRole("link", { name: project.name })).toHaveCount(0);
  }
  const projects = await apiAs(outsider.context(), "GET", "/api/v1/projects");
  expect(projects.status()).toBe(200);
  expect((await projects.json()).items).toEqual([]);

  await outsider.goto(`/p/${A.slug}/a/${ids.hull.slug}`);
  await expect(outsider.getByRole("heading", { name: "Page not found", level: 1 })).toBeVisible();
  await expect(outsider.getByRole("heading", { name: "Hull" })).toHaveCount(0);
  const asset = await apiAs(outsider.context(), "GET", `/api/v1/assets/${ids.hull.id}`);
  expect(asset.status()).toBe(404);
});

test("a role change applies at once: the demoted editor's next action fails and after a reload the editor buttons are gone", async ({
  page,
  baseURL,
  openAs,
}) => {
  const editor = ROLE_USERS.editor;
  const ids = await seedMatrix(page, baseURL, editor, "editor");
  const member = await openAs(editor);

  await member.goto(`/p/${A.slug}/a/${ids.hull.slug}`);
  const upload = member.getByRole("button", { name: "Upload new version" });
  await expect(upload).toBeVisible();
  await expect(member.getByRole("button", { name: "Edit name" })).toBeVisible();

  // Der Admin stuft per API (#186) auf Betrachter herab.
  const demoted = await apiAs(
    page.context(),
    "PATCH",
    `/api/v1/projects/${A.slug}/members/${ids.user.id}`,
    { role: "viewer" },
  );
  expect(demoted.status()).toBe(200);

  // Die nächste Aktion scheitert am Server, die Seite ist noch die alte.
  const edit = await apiAs(member.context(), "PATCH", `/api/v1/assets/${ids.hull.id}`, {
    name: "Hull (neu)",
  });
  expect(edit.status()).toBe(403);
  expect((await edit.json()).error.code).toBe("insufficient_role");

  await member.reload();
  await expect(member.getByRole("heading", { name: "Hull", level: 1 })).toBeVisible();
  await expect(member.getByText("In this project you can only view.")).toBeVisible();
  await expectControls(member, ASSET_PAGE, VISIBLE.viewer);
});
