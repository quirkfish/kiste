// Die Asset-Seite je Rolle (#190, F-72, ADR 0016): Was die Rolle nie darf, fehlt samt Kürzel; Betrachter und
// Kommentatoren sehen den Rollenhinweis. Die Erwartung je Rolle steht als Tabelle von Hand hier, nicht aus `can` berechnet.
import type { ProjectRole } from "@kiste/api";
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
const HULL = hit("space-boys", "Hull", { tags: ["schiff"], currentVersion: 2 });
const OPEN = comment(HULL.id, "c1", { version: 2, author: ANNA, body: "Rumpf zu kurz" });
const STATUS = `POST /assets/${HULL.id}/versions/2/status`;

/**
 * Die Person ohne Admin-Rechte: `role` im Projekt des Assets (A), Bearbeiter in B, Betrachter in C; D ist archiviert
 * (dort Bearbeiter). Ziele zum Verschieben sind darum nur B.
 */
const projectsAs = (role: ProjectRole) => [
  project("space-boys", { name: "Space Boys", role }),
  project("moon-base", { name: "Moon Base", role: "editor" }),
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

/** Öffnet die Asset-Seite (Version 2 ist aktuell, Version 1 lässt sich wieder zur aktuellen machen). */
async function open(state: Partial<FakeState>) {
  const calls = fakeServer({
    loggedIn: true,
    assets: [HULL],
    versions: { [HULL.id]: [version(HULL.id, 1), version(HULL.id, 2)] },
    comments: [OPEN],
    ...state,
  });
  renderApp("/p/space-boys/a/hull");
  const page = within(await screen.findByRole("main"));
  await page.findByRole("heading", { name: "Hull", level: 1 });
  await page.findByRole("region", { name: "Versions" });
  await page.findByText("Rumpf zu kurz");
  return { calls, page };
}

/** Die Knöpfe und Felder der Tabelle im Issue, je mit der Abfrage, die sie findet. */
const CONTROLS = {
  editName: () => screen.queryByRole("button", { name: "Edit name" }),
  editDescription: () => screen.queryByRole("button", { name: "Edit description" }),
  addTag: () => screen.queryByLabelText("Add tag"),
  removeTag: () => screen.queryByRole("button", { name: "Remove tag schiff" }),
  upload: () => screen.queryByRole("button", { name: "Upload new version" }),
  // Im Menü „…“ (ADR 0029); `visible` öffnet es dafür.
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

/** Was jede Rolle an der Asset-Seite sieht (Tabelle im Issue #190, von Hand). */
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
/** Der Rollenhinweis: nur Betrachter und Kommentatoren. */
const NOTICE: Record<ProjectRole, string | null> = {
  viewer: "In this project you can only view.",
  commenter: "In this project you can view and comment.",
  editor: null,
  project_admin: null,
};

const MENU: readonly Control[] = ["move", "archive"];
/**
 * Die sichtbaren Knöpfe und Felder: erst die auf der Seite, dann die im Menü „…“ (solange es offen ist, sind die übrigen
 * für Screenreader verborgen). Das Menü geht danach wieder zu.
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

test.each(Object.keys(VISIBLE) as ProjectRole[])("Asset-Seite als %s", async (role) => {
  const { page } = await open({ me: { isAdmin: false }, projects: projectsAs(role) });
  await roleLoaded("Space Boys");

  await waitFor(async () => expect(await visible()).toEqual(VISIBLE[role]));
  const notice = NOTICE[role];
  if (notice) expect(page.getByText(notice)).toBeTruthy();
  else expect(page.queryByText(/In this project you can/)).toBeNull();
  // Die Tags selbst sind Lesen: Die Liste steht für jede Rolle da.
  expect(page.getByRole("list", { name: "Tags" }).textContent).toBe("schiff");
});

test("Projekt-Admin: Verschieben bietet genau die aktiven Projekte, in denen er Bearbeiter oder mehr ist", async () => {
  await open({ me: { isAdmin: false }, projects: projectsAs("project_admin") });
  await roleLoaded("Space Boys");
  await chooseAssetAction("Move");
  const dialog = within(await screen.findByRole("dialog", { name: "Move asset" }));
  const options = within(dialog.getByLabelText("Target project")).getAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual(["Moon Base"]);
});

test("Projekt-Admin ohne ein Zielprojekt mit Schreibrecht: der Hinweis, dass es keines gibt", async () => {
  await open({
    me: { isAdmin: false },
    projects: [
      project("space-boys", { name: "Space Boys", role: "project_admin" }),
      project("dark-side", { name: "Dark Side", role: "commenter" }),
    ],
  });
  await roleLoaded("Space Boys");
  await chooseAssetAction("Move");
  const dialog = within(await screen.findByRole("dialog", { name: "Move asset" }));
  expect(dialog.getByText("There is no other active project to move to.")).toBeTruthy();
  expect(dialog.queryByLabelText("Target project")).toBeNull();
});

test("globale Admins sehen alles sofort, ohne dass die Projektliste beantwortet ist, und keinen Hinweis", async () => {
  const { page } = await open({
    projects: projectsAs("viewer"),
    projectsBlocked: new Promise(() => {}),
  });
  expect(await visible()).toEqual(ALL);
  expect(page.queryByText(/In this project you can/)).toBeNull();
});

test.each(["viewer", "commenter"] as const)(
  "fail closed: Solange die Projektliste lädt, sieht ein %s keinen gesperrten Knopf",
  async (role) => {
    const projects = gate();
    const { page } = await open({
      me: { isAdmin: false },
      projects: projectsAs(role),
      projectsBlocked: projects.promise,
    });
    // Die Seite steht, die Rolle ist noch unbekannt: kein Knopf, auch nicht kurz, und noch kein Hinweis.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(await visible()).toEqual([]);
    expect(page.queryByText(/In this project you can/)).toBeNull();

    projects.release();
    await roleLoaded("Space Boys");
    await waitFor(async () => expect(await visible()).toEqual(VISIBLE[role]));
    expect(page.getByText(NOTICE[role] ?? "")).toBeTruthy();
  },
);

test.each(["viewer", "commenter"] as const)(
  "Kürzel: Als %s lösen a und r nichts aus und stehen nicht in der Hilfe",
  async (role) => {
    const { calls } = await open({ me: { isAdmin: false }, projects: projectsAs(role) });
    await roleLoaded("Space Boys");

    // Nicht verbraucht (`fireEvent` gibt dann `true`), kein Request, kein Dialog.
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

test("Kürzel, Gegenprobe als Bearbeiter: a gibt frei, beide stehen in der Hilfe", async () => {
  const { calls } = await open({ me: { isAdmin: false }, projects: projectsAs("editor") });
  await roleLoaded("Space Boys");

  press(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  expect(help.getByText("Approve the shown version")).toBeTruthy();
  expect(help.getByText("Reject the shown version (asks for a reason)")).toBeTruthy();
  fireEvent.click(help.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  expect(press(document.body, { key: "a" })).toBe(false);
  await waitFor(() => expect(count(calls, STATUS)).toBe(1));
});
