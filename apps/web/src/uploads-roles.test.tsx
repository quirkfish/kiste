// Uploading per role (F-72, ADR 0016): the file picker button exists from editor up. The drop zone stays mounted for
// everyone (otherwise the browser would open a dropped file and discard the app); without the right it only cancels the
// drop and shows a notice. Plus the role notice on both project views.
import type { ProjectRole } from "@quirkfish/kiste-api";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { roleLoaded } from "./test-roles";
import { type Call, fakeServer, hit, project, renderApp, version } from "./test-utils";

const HULL = hit("moon-base", "Hull", { currentVersion: 1 });
const READ_ONLY = "Uploading needs at least the Editor role in this project.";

afterEach(cleanup);

const file = (name: string) => new File(["bytes"], name, { type: "image/png", lastModified: 1 });
/** What the browser delivers on a drop (jsdom has no DataTransfer). */
const transfer = (...files: File[]) => ({
  types: ["Files"],
  items: files.map((entry) => ({
    kind: "file",
    getAsFile: () => entry,
    webkitGetAsEntry: () => null,
  })),
});
/** Drags the files onto the page and drops them; `true` if the page cancelled the drop. */
function drop(...files: File[]) {
  fireEvent.dragEnter(document.body, { dataTransfer: transfer(...files) });
  // `fireEvent` returns `false` when a handler called `preventDefault()`.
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

/** Whether each role may upload (written by hand). */
const MAY_UPLOAD: Record<ProjectRole, boolean> = {
  viewer: false,
  commenter: false,
  editor: true,
  project_admin: true,
};
/** The role notice per role (written by hand). */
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
  "project page as %s: upload button and role notice",
  async (role) => {
    const { page } = await projectPage(role);
    expect(page.queryByRole("button", { name: "Upload files" }) !== null).toBe(MAY_UPLOAD[role]);
    const notice = NOTICE[role];
    if (notice) expect(page.getByText(notice)).toBeTruthy();
    else expect(page.queryByText(/In this project you can/)).toBeNull();
  },
);

test.each(Object.keys(NOTICE) as ProjectRole[])(
  "set list as %s: role notice only for viewers and commenters",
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

test("global admins: upload button, no notice, even with the viewer role in the project", async () => {
  const { page } = await projectPage("admin");
  expect(page.getByRole("button", { name: "Upload files" })).toBeTruthy();
  expect(page.queryByText(/In this project you can/)).toBeNull();
});

test.each(["viewer", "commenter"] as const)(
  "project page as %s: a drop is cancelled, shows the notice and uploads nothing",
  async (role) => {
    const { calls } = await projectPage(role);
    // No “drop here” overlay while dragging: it would not work anyway.
    fireEvent.dragEnter(document.body, { dataTransfer: transfer(file("a.png")) });
    expect(screen.queryByText("Drop files to add them to “Moon Base”")).toBeNull();
    // `dragover` stays cancelled: only then does the drop reach the page instead of the browser.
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

test("project page as editor, counter-check: the drop creates an asset", async () => {
  const { calls } = await projectPage("editor");
  expect(drop(file("Anchor.png"))).toBe(true);
  await within(await screen.findByRole("region", { name: "Uploads" })).findByText(
    "1 file uploaded",
  );
  expect(calls.filter((c) => c.route === "POST /assets").map((c) => c.body?.name)).toEqual([
    "Anchor",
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
  "asset page as %s: no upload button; a drop is cancelled and opens no dialog",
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

test("asset page as editor, counter-check: upload button present, a drop asks for the new version's note", async () => {
  const { page } = await assetPage("editor");
  expect(page.getByRole("button", { name: "Upload new version" })).toBeTruthy();
  expect(drop(file("hull-v2.png"))).toBe(true);
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(screen.queryByText(READ_ONLY)).toBeNull();
});
