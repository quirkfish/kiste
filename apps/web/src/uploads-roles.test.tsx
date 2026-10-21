// Hochladen je Rolle (#190, F-72, ADR 0016): Den Auswahl-Knopf gibt es ab Bearbeiter. Die Drop-Zone bleibt für alle
// eingehängt (sonst öffnete der Browser eine fallengelassene Datei und würfe die App weg); ohne Recht bricht sie den Drop
// nur ab und zeigt einen Hinweis. Dazu der Rollenhinweis an beiden Projektansichten.
import type { ProjectRole } from "@kiste/api";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { roleLoaded } from "./test-roles";
import { type Call, fakeServer, hit, project, renderApp, version } from "./test-utils";

const HULL = hit("moon-base", "Hull", { currentVersion: 1 });
const READ_ONLY = "Uploading needs at least the Editor role in this project.";

afterEach(cleanup);

const file = (name: string) => new File(["bytes"], name, { type: "image/png", lastModified: 1 });
/** Was der Browser bei einem Drop liefert (jsdom hat kein DataTransfer). */
const transfer = (...files: File[]) => ({
  types: ["Files"],
  items: files.map((entry) => ({
    kind: "file",
    getAsFile: () => entry,
    webkitGetAsEntry: () => null,
  })),
});
/** Zieht die Dateien auf die Seite und lässt sie fallen; `true`, wenn die Seite den Drop abgebrochen hat. */
function drop(...files: File[]) {
  fireEvent.dragEnter(document.body, { dataTransfer: transfer(...files) });
  // `fireEvent` gibt `false` zurück, wenn ein Handler `preventDefault()` rief.
  return !fireEvent.drop(document.body, { dataTransfer: transfer(...files) });
}
const uploads = (calls: Call[]) =>
  calls.filter(
    (c) =>
      c.route.startsWith("PUT /blobs") ||
      c.route.startsWith("POST /uploads") ||
      c.route === "POST /assets" ||
      c.route === `POST /assets/${HULL.id}/versions`,
  );

const server = (role: ProjectRole | "admin") =>
  fakeServer({
    loggedIn: true,
    me: { isAdmin: role === "admin" },
    projects: [
      project("moon-base", { name: "Moon Base", role: role === "admin" ? "viewer" : role }),
    ],
    assets: [HULL],
    versions: { [HULL.id]: [version(HULL.id, 1)] },
  });

/** Ob je Rolle hochgeladen werden darf (von Hand). */
const MAY_UPLOAD: Record<ProjectRole, boolean> = {
  viewer: false,
  commenter: false,
  editor: true,
  project_admin: true,
};
/** Der Rollenhinweis je Rolle (von Hand). */
const NOTICE: Record<ProjectRole, string | null> = {
  viewer: "In this project you can only view.",
  commenter: "In this project you can view and comment.",
  editor: null,
  project_admin: null,
};

async function projectPage(role: ProjectRole | "admin") {
  const calls = server(role);
  renderApp("/p/moon-base");
  const page = within(await screen.findByRole("main"));
  await page.findByRole("heading", { name: "Moon Base", level: 1 });
  await roleLoaded("Moon Base");
  return { calls, page };
}

test.each(Object.keys(MAY_UPLOAD) as ProjectRole[])(
  "Projektseite als %s: Upload-Knopf und Rollenhinweis",
  async (role) => {
    const { page } = await projectPage(role);
    expect(page.queryByRole("button", { name: "Upload files" }) !== null).toBe(MAY_UPLOAD[role]);
    const notice = NOTICE[role];
    if (notice) expect(page.getByText(notice)).toBeTruthy();
    else expect(page.queryByText(/In this project you can/)).toBeNull();
  },
);

test.each(Object.keys(NOTICE) as ProjectRole[])(
  "Set-Liste als %s: Rollenhinweis nur für Betrachter und Kommentatoren",
  async (role) => {
    server(role);
    renderApp("/p/moon-base/sets");
    const page = within(await screen.findByRole("main"));
    await page.findByRole("heading", { name: "Moon Base", level: 1 });
    await roleLoaded("Moon Base");
    const notice = NOTICE[role];
    if (notice) expect(page.getByText(notice)).toBeTruthy();
    else expect(page.queryByText(/In this project you can/)).toBeNull();
  },
);

test("globale Admins: Upload-Knopf, kein Hinweis, auch mit der Rolle Betrachter im Projekt", async () => {
  const { page } = await projectPage("admin");
  expect(page.getByRole("button", { name: "Upload files" })).toBeTruthy();
  expect(page.queryByText(/In this project you can/)).toBeNull();
});

test.each(["viewer", "commenter"] as const)(
  "Projektseite als %s: Ein Drop wird abgebrochen, zeigt den Hinweis und lädt nichts hoch",
  async (role) => {
    const { calls } = await projectPage(role);
    // Beim Ziehen keine Überlagerung „hier ablegen“: Es ginge ja nicht.
    fireEvent.dragEnter(document.body, { dataTransfer: transfer(file("a.png")) });
    expect(screen.queryByText("Drop files to add them to “Moon Base”")).toBeNull();
    // `dragover` bleibt abgebrochen: Nur so kommt der Drop bei der Seite an statt beim Browser.
    expect(fireEvent.dragOver(document.body, { dataTransfer: transfer(file("a.png")) })).toBe(
      false,
    );

    expect(drop(file("a.png"))).toBe(true);
    expect((await screen.findByRole("alert")).textContent).toContain(READ_ONLY);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(uploads(calls)).toEqual([]);
    expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
  },
);

test("Projektseite als Bearbeiter, Gegenprobe: Der Drop legt ein Asset an", async () => {
  const { calls } = await projectPage("editor");
  expect(drop(file("Anker.png"))).toBe(true);
  await within(await screen.findByRole("region", { name: "Uploads" })).findByText(
    "1 file uploaded",
  );
  expect(calls.filter((c) => c.route === "POST /assets").map((c) => c.body?.name)).toEqual([
    "Anker",
  ]);
  expect(screen.queryByText(READ_ONLY)).toBeNull();
});

async function assetPage(role: ProjectRole) {
  const calls = server(role);
  renderApp("/p/moon-base/a/hull");
  const page = within(await screen.findByRole("main"));
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await roleLoaded("Moon Base");
  return { calls, page };
}

test.each(["viewer", "commenter"] as const)(
  "Asset-Seite als %s: kein Upload-Knopf; ein Drop wird abgebrochen und öffnet keinen Dialog",
  async (role) => {
    const { calls, page } = await assetPage(role);
    expect(page.queryByRole("button", { name: "Upload new version" })).toBeNull();
    expect(page.getByText(NOTICE[role] ?? "")).toBeTruthy();

    expect(drop(file("hull-v2.png"))).toBe(true);
    expect((await screen.findByRole("alert")).textContent).toContain(READ_ONLY);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(uploads(calls)).toEqual([]);
  },
);

test("Asset-Seite als Bearbeiter, Gegenprobe: Upload-Knopf da, ein Drop fragt nach der Notiz der neuen Version", async () => {
  const { page } = await assetPage("editor");
  expect(page.getByRole("button", { name: "Upload new version" })).toBeTruthy();
  expect(drop(file("hull-v2.png"))).toBe(true);
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(screen.queryByText(READ_ONLY)).toBeNull();
});
