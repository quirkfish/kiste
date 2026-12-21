// Comments per role (F-72, ADR 0016): writing, replying, resolving and reopening from commenter up; changing own
// comments from commenter up, other people's only by the project admin of this project (and global admins). The
// expectation per role is written here by hand as a table.
import type { ProjectRole } from "@quirkfish/kiste-api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { roleLoaded } from "./test-roles";
import {
  comment,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  version,
} from "./test-utils";

const ME = { id: "u1", handle: "alex", name: "Alex", kind: "human" } as const;
const ANNA = { id: "u3", handle: "anna", name: "Anna", kind: "human" } as const;
const HULL = hit("moonbase", "Hull", { currentVersion: 1 });
const MOON = hit("mars-base", "Rover", { currentVersion: 1 });

/** Per asset: an own comment, someone else's and a resolved one. */
const threads = (assetId: string) => [
  comment(assetId, `${assetId}-own`, { author: ME, body: "My comment" }),
  comment(assetId, `${assetId}-foreign`, { author: ANNA, body: "Anna's comment" }),
  comment(assetId, `${assetId}-done`, {
    author: ANNA,
    body: "Resolved comment",
    state: "resolved",
    resolvedBy: ANNA,
    resolvedAt: "2026-01-02T00:00:00.000Z",
  }),
];

afterEach(cleanup);

const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });

/** Opens an asset as a person without admin rights with `role` in Moonbase and `moon` in Mars Base. */
async function open(
  role: ProjectRole,
  {
    moon = "editor",
    path = "/p/moonbase/a/hull",
    ...extra
  }: Partial<FakeState> & {
    moon?: ProjectRole;
    path?: string;
  } = {},
) {
  const calls = fakeServer({
    loggedIn: true,
    me: { isAdmin: false },
    projects: [
      project("moonbase", { name: "Moonbase", role }),
      project("mars-base", { name: "Mars Base", role: moon }),
    ],
    assets: [HULL, MOON],
    versions: { [HULL.id]: [version(HULL.id, 1)], [MOON.id]: [version(MOON.id, 1)] },
    comments: [...threads(HULL.id), ...threads(MOON.id)],
    ...extra,
  });
  renderApp(path);
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await comments.findByText("My comment");
  await roleLoaded("Moonbase");
  // The resolved threads are collapsed; the test expands them for reopening.
  fireEvent.click(comments.getByRole("button", { name: /^1 resolved thread/ }));
  await comments.findByText("Resolved comment");
  return { calls, comments };
}

const threadOf = (text: string) => within(screen.getByText(text).closest("li") as HTMLElement);
const has = (scope: ReturnType<typeof within>, name: string) =>
  scope.queryAllByRole("button", { name }).length > 0;

/** What each role sees in the panel and on the threads (by hand). */
const PANEL: Record<
  ProjectRole,
  { write: boolean; reply: boolean; resolve: boolean; reopen: boolean }
> = {
  viewer: { write: false, reply: false, resolve: false, reopen: false },
  commenter: { write: true, reply: true, resolve: true, reopen: true },
  editor: { write: true, reply: true, resolve: true, reopen: true },
  project_admin: { write: true, reply: true, resolve: true, reopen: true },
};

/** Edit and delete: [own, other's] comment per role in the asset's project (by hand). */
const CHANGE: Record<ProjectRole, [boolean, boolean]> = {
  viewer: [false, false],
  commenter: [true, false],
  editor: [true, false],
  project_admin: [true, true],
};

test.each(Object.keys(PANEL) as ProjectRole[])("panel and threads as %s", async (role) => {
  const { comments } = await open(role);
  const expected = PANEL[role];
  await waitFor(() =>
    expect(comments.queryAllByRole("button", { name: /Write a comment/ }).length > 0).toBe(
      expected.write,
    ),
  );
  expect(has(threadOf("Anna's comment"), "Reply")).toBe(expected.reply);
  expect(has(threadOf("Anna's comment"), "Resolve")).toBe(expected.resolve);
  expect(has(threadOf("Resolved comment"), "Reopen")).toBe(expected.reopen);
});

test.each(Object.keys(CHANGE) as ProjectRole[])(
  "changing own and other people's comments as %s",
  async (role) => {
    await open(role);
    const [own, foreign] = CHANGE[role];
    expect([has(threadOf("My comment"), "Edit"), has(threadOf("My comment"), "Delete")]).toEqual([
      own,
      own,
    ]);
    expect([
      has(threadOf("Anna's comment"), "Edit"),
      has(threadOf("Anna's comment"), "Delete"),
    ]).toEqual([foreign, foreign]);
  },
);

test("project admin in Moonbase, editor in Mars Base: moderation only in Moonbase", async () => {
  await open("project_admin", { moon: "editor", path: "/p/mars-base/a/rover" });
  // In Mars Base they are an editor: own comments yes, other people's no.
  expect(has(threadOf("My comment"), "Edit")).toBe(true);
  expect(has(threadOf("Anna's comment"), "Edit")).toBe(false);
  expect(has(threadOf("Anna's comment"), "Delete")).toBe(false);
  cleanup();

  await open("project_admin", { moon: "editor" });
  expect(has(threadOf("Anna's comment"), "Edit")).toBe(true);
  expect(has(threadOf("Anna's comment"), "Delete")).toBe(true);
});

test("global admins change other people's comments too, without being project admin", async () => {
  fakeServer({
    loggedIn: true,
    projects: [project("moonbase", { name: "Moonbase" })],
    assets: [HULL],
    versions: { [HULL.id]: [version(HULL.id, 1)] },
    comments: threads(HULL.id),
  });
  renderApp("/p/moonbase/a/hull");
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await comments.findByText("Anna's comment");
  expect(has(threadOf("Anna's comment"), "Edit")).toBe(true);
  expect(has(threadOf("Anna's comment"), "Delete")).toBe(true);
});

test("shortcut c: as a viewer it opens no editor and is not in the help", async () => {
  await open("viewer");
  expect(press(document.body, { key: "c" })).toBe(true);
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();

  press(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.queryByText("Write a comment")).toBeNull();
});

test("shortcut c, counter-check as commenter: opens the editor and is in the help", async () => {
  await open("commenter");
  press(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.getByText("Write a comment")).toBeTruthy();
  fireEvent.click(help.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  expect(press(document.body, { key: "c" })).toBe(false);
  expect(await screen.findByRole("combobox", { name: "New comment" })).toBeTruthy();
});
