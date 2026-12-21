// The asset page per role (F-72, ADR 0016): what the role may never do is missing, shortcut included; viewers and
// commenters see the role notice. The expectation per role is a hand-written table here, not computed from `can`.
import type { ProjectRole } from "@quirkfish/kiste-api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { roleLoaded } from "./test-roles";
import {
  type Call,
  chooseAssetAction,
  comment,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  version,
} from "./test-utils";

const ANNA = { id: "u3", handle: "anna", name: "Anna", kind: "human" } as const;
const HULL = hit("moonbase", "Hull", { tags: ["ship"], currentVersion: 2 });
const OPEN = comment(HULL.id, "c1", { version: 2, author: ANNA, body: "Hull too short" });
const STATUS = `POST /assets/${HULL.id}/versions/2/status`;

/**
 * The person without admin rights: `role` in the asset's project (A), editor in B, viewer in C; D is archived
 * (editor there). So the only move target is B.
 */
const projectsAs = (role: ProjectRole) => [
  project("moonbase", { name: "Moonbase", role }),
  project("mars-base", { name: "Mars Base", role: "editor" }),
  project("dark-side", { name: "Dark Side", role: "viewer" }),
  project("old-stuff", {
    name: "Old Stuff",
    role: "editor",
    archivedAt: "2026-01-02T00:00:00.000Z",
  }),
];

afterEach(cleanup);

const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
const count = (calls: Call[], route: string) => calls.filter((c) => c.route === route).length;
const gate = () => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

/** Opens the asset page (version 2 is current, version 1 can be made current again). */
async function open(state: Partial<FakeState>) {
  const calls = fakeServer({
    loggedIn: true,
    assets: [HULL],
    versions: { [HULL.id]: [version(HULL.id, 1), version(HULL.id, 2)] },
    comments: [OPEN],
    ...state,
  });
  renderApp("/p/moonbase/a/hull");
  const page = within(await screen.findByRole("main"));
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });
  await page.findByText("Hull too short");
  return { calls, page };
}

/** The buttons and fields of the role table, each with the query that finds it. */
const CONTROLS = {
  editName: () => screen.queryByRole("button", { name: "Edit name" }),
  editDescription: () => screen.queryByRole("button", { name: "Edit description" }),
  addTag: () => screen.queryByLabelText("Add tag"),
  removeTag: () => screen.queryByRole("button", { name: "Remove tag ship" }),
  upload: () => screen.queryByRole("button", { name: "Upload new version" }),
  // In the “…” menu (ADR 0029); `visible` opens it for that.
  move: () => screen.queryByRole("menuitem", { name: "Move" }),
  archive: () => screen.queryByRole("menuitem", { name: "Archive" }),
  makeCurrent: () => screen.queryByRole("button", { name: "Make version 1 current" }),
  review: () => screen.queryByRole("button", { name: "To review" }),
  approve: () => screen.queryByRole("button", { name: /^Approve/ }),
  reject: () => screen.queryByRole("button", { name: /^Reject/ }),
  write: () => screen.queryByRole("button", { name: /Write a comment/ }),
  reply: () => screen.queryByRole("button", { name: "Reply" }),
  resolve: () => screen.queryByRole("button", { name: "Resolve" }),
} as const;
type Control = keyof typeof CONTROLS;
const ALL = Object.keys(CONTROLS) as Control[];

/** What each role sees on the asset page (hand-written table). */
const VISIBLE: Record<ProjectRole, readonly Control[]> = {
  viewer: [],
  commenter: ["write", "reply", "resolve"],
  editor: [
    "editName",
    "editDescription",
    "addTag",
    "removeTag",
    "upload",
    "archive",
    "makeCurrent",
    "review",
    "approve",
    "reject",
    "write",
    "reply",
    "resolve",
  ],
  project_admin: ALL,
};
/** The role notice: only viewers and commenters. */
const NOTICE: Record<ProjectRole, string | null> = {
  viewer: "In this project you can only view.",
  commenter: "In this project you can view and comment.",
  editor: null,
  project_admin: null,
};

const MENU: readonly Control[] = ["move", "archive"];
/**
 * The visible buttons and fields: first those on the page, then those in the “…” menu (while it is open, the others
 * are hidden from screen readers). The menu closes again afterwards.
 */
async function visible() {
  const outside = ALL.filter((control) => !MENU.includes(control) && CONTROLS[control]() !== null);
  const more = screen.queryByRole("button", { name: "More actions" });
  const inside: Control[] = [];
  if (more) {
    fireEvent.keyDown(more, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    inside.push(...MENU.filter((control) => CONTROLS[control]() !== null));
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  }
  return ALL.filter((control) => outside.includes(control) || inside.includes(control));
}

test.each(Object.keys(VISIBLE) as ProjectRole[])("asset page as %s", async (role) => {
  const { page } = await open({ me: { isAdmin: false }, projects: projectsAs(role) });
  await roleLoaded("Moonbase");

  await waitFor(async () => expect(await visible()).toEqual(VISIBLE[role]));
  const notice = NOTICE[role];
  if (notice) expect(page.getByText(notice)).toBeTruthy();
  else expect(page.queryByText(/In this project you can/)).toBeNull();
  // The tags themselves are reading: the list is there for every role.
  expect(page.getByRole("list", { name: "Tags" }).textContent).toBe("ship");
});

test("project admin: move offers exactly the active projects where they are editor or more", async () => {
  await open({ me: { isAdmin: false }, projects: projectsAs("project_admin") });
  await roleLoaded("Moonbase");
  await chooseAssetAction("Move");
  const dialog = within(await screen.findByRole("dialog", { name: "Move asset" }));
  const options = within(dialog.getByLabelText("Target project")).getAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual(["Mars Base"]);
});

test("project admin without a target project with write access: the notice that there is none", async () => {
  await open({
    me: { isAdmin: false },
    projects: [
      project("moonbase", { name: "Moonbase", role: "project_admin" }),
      project("dark-side", { name: "Dark Side", role: "commenter" }),
    ],
  });
  await roleLoaded("Moonbase");
  await chooseAssetAction("Move");
  const dialog = within(await screen.findByRole("dialog", { name: "Move asset" }));
  expect(dialog.getByText("There is no other active project to move to.")).toBeTruthy();
  expect(dialog.queryByLabelText("Target project")).toBeNull();
});

test("global admins see everything at once, without the project list being answered, and no notice", async () => {
  const { page } = await open({
    projects: projectsAs("viewer"),
    projectsBlocked: new Promise(() => {}),
  });
  expect(await visible()).toEqual(ALL);
  expect(page.queryByText(/In this project you can/)).toBeNull();
});

test.each(["viewer", "commenter"] as const)(
  "fail closed: while the project list loads, a %s sees no locked button",
  async (role) => {
    const projects = gate();
    const { page } = await open({
      me: { isAdmin: false },
      projects: projectsAs(role),
      projectsBlocked: projects.promise,
    });
    // The page is there, the role still unknown: no button, not even briefly, and no notice yet.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(await visible()).toEqual([]);
    expect(page.queryByText(/In this project you can/)).toBeNull();

    projects.release();
    await roleLoaded("Moonbase");
    await waitFor(async () => expect(await visible()).toEqual(VISIBLE[role]));
    expect(page.getByText(NOTICE[role] ?? "")).toBeTruthy();
  },
);

test.each(["viewer", "commenter"] as const)(
  "shortcuts: as %s, a and r do nothing and are not listed in the help",
  async (role) => {
    const { calls } = await open({ me: { isAdmin: false }, projects: projectsAs(role) });
    await roleLoaded("Moonbase");

    // Not consumed (`fireEvent` then returns `true`), no request, no dialog.
    expect(press(document.body, { key: "a" })).toBe(true);
    expect(press(document.body, { key: "r" })).toBe(true);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(count(calls, STATUS)).toBe(0);
    expect(screen.queryByRole("dialog")).toBeNull();

    press(document.body, { key: "?", shiftKey: true });
    const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
    expect(help.queryByText("Approve the shown version")).toBeNull();
    expect(help.queryByText("Reject the shown version (asks for a reason)")).toBeNull();
  },
);

test("shortcuts, counter-check as editor: a approves, both are listed in the help", async () => {
  const { calls } = await open({ me: { isAdmin: false }, projects: projectsAs("editor") });
  await roleLoaded("Moonbase");

  press(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.getByText("Approve the shown version")).toBeTruthy();
  expect(help.getByText("Reject the shown version (asks for a reason)")).toBeTruthy();
  fireEvent.click(help.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  expect(press(document.body, { key: "a" })).toBe(false);
  await waitFor(() => expect(count(calls, STATUS)).toBe(1));
});
