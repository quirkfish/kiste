// Kommentare je Rolle (#190, F-72, ADR 0016): Schreiben, Antworten, Erledigen und Wieder öffnen ab Kommentator; eigene
// Kommentare ändern ab Kommentator, fremde nur der Projekt-Admin dieses Projekts (und globale Admins). Die Erwartung je
// Rolle steht als Tabelle von Hand hier.
import type { ProjectRole } from "@kiste/api";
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

const ME = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
const ANNA = { id: "u3", handle: "anna", name: "Anna", kind: "human" } as const;
const HULL = hit("space-boys", "Hull", { currentVersion: 1 });
const MOON = hit("moon-base", "Moon", { currentVersion: 1 });

/** Je Asset: ein eigener, ein fremder und ein erledigter Kommentar. */
const threads = (assetId: string) => [
  comment(assetId, `${assetId}-own`, { author: ME, body: "Mein Kommentar" }),
  comment(assetId, `${assetId}-foreign`, { author: ANNA, body: "Annas Kommentar" }),
  comment(assetId, `${assetId}-done`, {
    author: ANNA,
    body: "Erledigter Kommentar",
    state: "resolved",
    resolvedBy: ANNA,
    resolvedAt: "2026-01-02T00:00:00.000Z",
  }),
];

afterEach(cleanup);

const press = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });

/** Öffnet ein Asset als Person ohne Admin-Rechte mit `role` in Space Boys und `moon` in Moon Base. */
async function open(
  role: ProjectRole,
  {
    moon = "editor",
    path = "/p/space-boys/a/hull",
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
      project("space-boys", { name: "Space Boys", role }),
      project("moon-base", { name: "Moon Base", role: moon }),
    ],
    assets: [HULL, MOON],
    versions: { [HULL.id]: [version(HULL.id, 1)], [MOON.id]: [version(MOON.id, 1)] },
    comments: [...threads(HULL.id), ...threads(MOON.id)],
    ...extra,
  });
  renderApp(path);
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await comments.findByText("Mein Kommentar");
  await roleLoaded("Space Boys");
  // Die erledigten Threads sind eingeklappt; für Wieder öffnen klappt der Test sie auf.
  fireEvent.click(comments.getByRole("button", { name: /^1 resolved thread/ }));
  await comments.findByText("Erledigter Kommentar");
  return { calls, comments };
}

const threadOf = (text: string) => within(screen.getByText(text).closest("li") as HTMLElement);
const has = (scope: ReturnType<typeof within>, name: string) =>
  scope.queryAllByRole("button", { name }).length > 0;

/** Was jede Rolle im Panel und an den Threads sieht (von Hand). */
const PANEL: Record<
  ProjectRole,
  { write: boolean; reply: boolean; resolve: boolean; reopen: boolean }
> = {
  viewer: { write: false, reply: false, resolve: false, reopen: false },
  commenter: { write: true, reply: true, resolve: true, reopen: true },
  editor: { write: true, reply: true, resolve: true, reopen: true },
  project_admin: { write: true, reply: true, resolve: true, reopen: true },
};

/** Ändern und Löschen: [eigener, fremder] Kommentar je Rolle im Projekt des Assets (von Hand). */
const CHANGE: Record<ProjectRole, [boolean, boolean]> = {
  viewer: [false, false],
  commenter: [true, false],
  editor: [true, false],
  project_admin: [true, true],
};

test.each(Object.keys(PANEL) as ProjectRole[])("Panel und Threads als %s", async (role) => {
  const { comments } = await open(role);
  const expected = PANEL[role];
  await waitFor(() =>
    expect(comments.queryAllByRole("button", { name: /Write a comment/ }).length > 0).toBe(
      expected.write,
    ),
  );
  expect(has(threadOf("Annas Kommentar"), "Reply")).toBe(expected.reply);
  expect(has(threadOf("Annas Kommentar"), "Resolve")).toBe(expected.resolve);
  expect(has(threadOf("Erledigter Kommentar"), "Reopen")).toBe(expected.reopen);
});

test.each(Object.keys(CHANGE) as ProjectRole[])(
  "eigene und fremde Kommentare ändern als %s",
  async (role) => {
    await open(role);
    const [own, foreign] = CHANGE[role];
    expect([
      has(threadOf("Mein Kommentar"), "Edit"),
      has(threadOf("Mein Kommentar"), "Delete"),
    ]).toEqual([own, own]);
    expect([
      has(threadOf("Annas Kommentar"), "Edit"),
      has(threadOf("Annas Kommentar"), "Delete"),
    ]).toEqual([foreign, foreign]);
  },
);

test("Projekt-Admin in Space Boys, Bearbeiter in Moon Base: Moderation nur in Space Boys", async () => {
  await open("project_admin", { moon: "editor", path: "/p/moon-base/a/moon" });
  // In Moon Base ist er Bearbeiter: eigene ja, fremde nicht.
  expect(has(threadOf("Mein Kommentar"), "Edit")).toBe(true);
  expect(has(threadOf("Annas Kommentar"), "Edit")).toBe(false);
  expect(has(threadOf("Annas Kommentar"), "Delete")).toBe(false);
  cleanup();

  await open("project_admin", { moon: "editor" });
  expect(has(threadOf("Annas Kommentar"), "Edit")).toBe(true);
  expect(has(threadOf("Annas Kommentar"), "Delete")).toBe(true);
});

test("globale Admins ändern auch fremde Kommentare, ohne Projekt-Admin zu sein", async () => {
  fakeServer({
    loggedIn: true,
    projects: [project("space-boys", { name: "Space Boys" })],
    assets: [HULL],
    versions: { [HULL.id]: [version(HULL.id, 1)] },
    comments: threads(HULL.id),
  });
  renderApp("/p/space-boys/a/hull");
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await comments.findByText("Annas Kommentar");
  expect(has(threadOf("Annas Kommentar"), "Edit")).toBe(true);
  expect(has(threadOf("Annas Kommentar"), "Delete")).toBe(true);
});

test("Kürzel c: Als Betrachter öffnet es keinen Editor und steht nicht in der Hilfe", async () => {
  await open("viewer");
  expect(press(document.body, { key: "c" })).toBe(true);
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();

  press(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.queryByText("Write a comment")).toBeNull();
});

test("Kürzel c, Gegenprobe als Kommentator: öffnet den Editor und steht in der Hilfe", async () => {
  await open("commenter");
  press(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.getByText("Write a comment")).toBeTruthy();
  fireEvent.click(help.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  expect(press(document.body, { key: "c" })).toBe(false);
  expect(await screen.findByRole("combobox", { name: "New comment" })).toBeTruthy();
});
