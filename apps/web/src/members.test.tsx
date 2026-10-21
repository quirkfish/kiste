// Projekteinstellungen mit Mitgliederverwaltung (#193): Liste, Hinzufügen, Rolle ändern, Entfernen, letzter Projekt-Admin
// und wer Seite und Reiter sieht. Der Fake-Server (`test-members.ts`) hält die Regeln des echten Servers (#186).
import type { Member, ProjectRole, UserRef } from "@kiste/api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { asRole, ROLES, roleLoaded } from "./test-roles";
import {
  type Call,
  type FakeState,
  fakeServer,
  human,
  ME,
  member,
  project,
  renderApp,
} from "./test-utils";

afterEach(cleanup);

const PATH = "/p/space-boys/settings";
const MEMBERS = "/projects/id-space-boys/members";
const RAINER: UserRef = { id: ME.id, handle: ME.handle, name: ME.name, kind: "human" };
const ANNA = human("anna");
const BEN = human("ben");
const CARL = human("carl");
const DORA = human("dora");
const BOT: UserRef = { id: "agent-comfy", handle: "comfy-bot", name: "Comfy Bot", kind: "agent" };
const LAST_ADMIN = "Last project admin: make someone else one first.";

/** Öffnet die Einstellungen von „Space Boys“ mit diesen Mitgliedern; ohne `me` als globaler Admin. */
async function open(members: Member[], extra: Partial<FakeState> = {}) {
  const state: FakeState = {
    loggedIn: true,
    projects: [project("space-boys", { name: "Space Boys" })],
    members: { "space-boys": members },
    ...extra,
  };
  const calls = fakeServer(state);
  const router = renderApp(PATH);
  await screen.findByRole("list", { name: "Members" });
  return { state, calls, router };
}

/** Als Projekt-Admin ohne globale Rechte, mit eigener Zeile. */
const asProjectAdmin = (): Partial<FakeState> => ({
  me: { isAdmin: false },
  projects: [project("space-boys", { name: "Space Boys", role: "project_admin" })],
});

const cardOf = (name: string) => {
  const heading = screen.getByRole("heading", { name, level: 3 });
  return within(heading.closest("li") as HTMLElement);
};
const roleOf = (name: string) =>
  screen.getByRole("combobox", { name: `Role of ${name}` }) as HTMLSelectElement;
const names = () =>
  within(screen.getByRole("list", { name: "Members" }))
    .getAllByRole("heading", { level: 3 })
    .map((h) => h.textContent);
const routes = (calls: Call[], method: string) =>
  calls.filter((c) => c.route.startsWith(`${method} ${MEMBERS}`));

test("Liste nach Rolle absteigend, dann Name, mit Rollen und den Hinweisen zu globalen Admins und Agenten", async () => {
  await open([
    member(DORA, "viewer"),
    member(BEN, "project_admin"),
    member(ANNA, "viewer"),
    member(CARL, "editor"),
  ]);
  expect(screen.getByRole("heading", { name: "Space Boys", level: 1 })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Members", level: 2 })).toBeTruthy();
  expect(names()).toEqual(["Ben", "Carl", "Anna", "Dora"]);
  expect(roleOf("Ben").value).toBe("project_admin");
  expect(roleOf("Carl").value).toBe("editor");
  expect(roleOf("Anna").value).toBe("viewer");
  // Jede Rolle mit einem Satz, was sie darf.
  expect(cardOf("Carl").getByText("Can also upload, change and decide on assets.")).toBeTruthy();
  expect(
    screen.getByText(
      "Global admins act as project admins in every project; they are only listed here if they are members themselves.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(/Agents are not members: what they may do depends on their token\./),
  ).toBeTruthy();
  // Der Reiter „Settings“ ist der aktive.
  const tabs = within(screen.getByRole("navigation", { name: "Project views" }));
  expect(tabs.getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
});

test("Hinzufügen: nur Menschen, die noch nicht Mitglied sind, vorbelegt mit Betrachter; danach in der Liste", async () => {
  const { calls } = await open([member(BEN, "project_admin"), member(ANNA, "editor")], {
    users: [ANNA, BEN, BOT, CARL, DORA],
  });
  fireEvent.click(screen.getByRole("button", { name: "Add member" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Add member" }));
  const person = (await dialog.findByLabelText("Person")) as HTMLSelectElement;
  expect([...person.options].filter((o) => o.value).map((o) => o.text)).toEqual([
    "Carl (@carl)",
    "Dora (@dora)",
  ]);
  const role = dialog.getByLabelText("Role") as HTMLSelectElement;
  expect(role.value).toBe("viewer");
  // Ein globaler Admin sieht jeden: kein Hinweis auf die eingeschränkte Auswahl.
  expect(dialog.queryByText(/You only see people from your other projects/)).toBeNull();

  fireEvent.change(person, { target: { value: CARL.id } });
  fireEvent.click(dialog.getByRole("button", { name: "Add member" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(names()).toEqual(["Ben", "Anna", "Carl"]));
  expect(roleOf("Carl").value).toBe("viewer");
  expect(routes(calls, "POST")).toEqual([
    expect.objectContaining({ body: { userId: CARL.id, role: "viewer" } }),
  ]);
});

test("Hinzufügen als Projekt-Admin: Hinweis, wen die Auswahl zeigt; niemand mehr übrig", async () => {
  await open([member(RAINER, "project_admin"), member(ANNA, "viewer")], {
    ...asProjectAdmin(),
    users: [RAINER, ANNA, BOT],
  });
  fireEvent.click(screen.getByRole("button", { name: "Add member" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Add member" }));
  expect(await dialog.findByText("There is no one left you could add.")).toBeTruthy();
  expect(
    dialog.getByText(
      "You only see people from your other projects; a global admin can add anyone.",
    ),
  ).toBeTruthy();
  expect((dialog.getByRole("button", { name: "Add member" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("Hinzufügen: eine Ablehnung des Servers steht mit eigenem Text im Dialog", async () => {
  const { state } = await open([member(BEN, "project_admin")], { users: [BEN, CARL] });
  fireEvent.click(screen.getByRole("button", { name: "Add member" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Add member" }));
  fireEvent.change(await dialog.findByLabelText("Person"), { target: { value: CARL.id } });
  // Ein anderer Admin war schneller.
  state.members = { "space-boys": [member(BEN, "project_admin"), member(CARL, "editor")] };
  fireEvent.click(dialog.getByRole("button", { name: "Add member" }));
  expect(
    await dialog.findByText("This person is already a member; change their role instead."),
  ).toBeTruthy();
});

test("Rolle ändern speichert sofort, zeigt währenddessen den Ladezustand und danach die neue Rolle", async () => {
  let release = () => {};
  const { calls, state } = await open([member(BEN, "project_admin"), member(ANNA, "viewer")]);
  state.blocked = {
    [`PATCH ${MEMBERS}/${ANNA.id}`]: new Promise((resolve) => {
      release = resolve;
    }),
  };
  fireEvent.change(roleOf("Anna"), { target: { value: "editor" } });
  expect(await cardOf("Anna").findByText("Saving …")).toBeTruthy();
  expect(roleOf("Anna").value).toBe("editor");
  expect(roleOf("Anna").disabled).toBe(true);

  await act(async () => release());
  await waitFor(() => expect(cardOf("Anna").queryByText("Saving …")).toBeNull());
  expect(roleOf("Anna").value).toBe("editor");
  expect(roleOf("Anna").disabled).toBe(false);
  expect(routes(calls, "PATCH")).toEqual([
    expect.objectContaining({ route: `PATCH ${MEMBERS}/${ANNA.id}`, body: { role: "editor" } }),
  ]);
  // Kein Dialog: Eine fremde Rolle ändert sich ohne Rückfrage.
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Rolle ändern scheitert: Meldung und wieder der alte Wert", async () => {
  await open([member(BEN, "project_admin"), member(ANNA, "viewer")], {
    failing: [`PATCH ${MEMBERS}/${ANNA.id}`],
  });
  fireEvent.change(roleOf("Anna"), { target: { value: "editor" } });
  expect(await cardOf("Anna").findByRole("alert")).toHaveProperty(
    "textContent",
    "Internal server error",
  );
  expect(roleOf("Anna").value).toBe("viewer");
});

test("eigene Herabstufung als Projekt-Admin: erst die Rückfrage, danach weg von der Seite", async () => {
  const { calls, router } = await open(
    [member(RAINER, "project_admin"), member(BEN, "project_admin")],
    asProjectAdmin(),
  );
  await roleLoaded("Space Boys");
  fireEvent.change(roleOf("Rainer"), { target: { value: "editor" } });
  let dialog = within(await screen.findByRole("dialog", { name: "Change your own role?" }));
  expect(
    dialog.getByText(
      "As Editor you can no longer manage this project, and this page disappears for you.",
    ),
  ).toBeTruthy();
  // Abbrechen: nichts gesendet, die Rolle bleibt.
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(routes(calls, "PATCH")).toEqual([]);
  expect(roleOf("Rainer").value).toBe("project_admin");

  fireEvent.change(roleOf("Rainer"), { target: { value: "editor" } });
  dialog = within(await screen.findByRole("dialog", { name: "Change your own role?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Change my role" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/space-boys"));
  expect(routes(calls, "PATCH")).toEqual([expect.objectContaining({ body: { role: "editor" } })]);
  // Die Projektliste kennt die neue Rolle: kein Reiter „Settings“ mehr.
  const tabs = within(await screen.findByRole("navigation", { name: "Project views" }));
  await waitFor(() => expect(tabs.queryByRole("link", { name: "Settings" })).toBeNull());
});

test("globaler Admin mit eigener Mitgliedschaft: Selbstherabstufung ohne Rückfrage, er bleibt auf der Seite", async () => {
  const { calls, router } = await open([
    member(RAINER, "project_admin"),
    member(BEN, "project_admin"),
  ]);
  fireEvent.change(roleOf("Rainer"), { target: { value: "viewer" } });
  await waitFor(() => expect(routes(calls, "PATCH")).toHaveLength(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(roleOf("Rainer").value).toBe("viewer"));
  expect(router.state.location.pathname).toBe(PATH);
  expect(screen.getByRole("list", { name: "Members" })).toBeTruthy();
});

test("Entfernen fragt zuerst; danach ist das Mitglied weg", async () => {
  const { calls } = await open([member(BEN, "project_admin"), member(ANNA, "viewer")]);
  fireEvent.click(screen.getByRole("button", { name: "Remove Anna" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Remove Anna?" }));
  expect(routes(calls, "DELETE")).toEqual([]);
  fireEvent.click(dialog.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(names()).toEqual(["Ben"]));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(routes(calls, "DELETE")).toEqual([
    expect.objectContaining({ route: `DELETE ${MEMBERS}/${ANNA.id}` }),
  ]);
});

test("sich selbst entfernen als Projekt-Admin: Rückfrage mit Hinweis, danach zu /projekte", async () => {
  const { router } = await open(
    [member(RAINER, "project_admin"), member(BEN, "project_admin")],
    asProjectAdmin(),
  );
  await roleLoaded("Space Boys");
  fireEvent.click(screen.getByRole("button", { name: "Remove Rainer" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Remove yourself?" }));
  expect(
    dialog.getByText("You lose access to this project, and this page disappears for you."),
  ).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Remove myself" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/projekte"));
  // Das Projekt ist für die Person weg, auch in der Seitenleiste.
  const nav = await screen.findByRole("navigation", { name: "Projects" });
  await waitFor(() => expect(within(nav).queryByRole("link", { name: "Space Boys" })).toBeNull());
});

test("letzter Projekt-Admin: Rolle und Entfernen gesperrt und erklärt; Deaktivierte zählen nicht", async () => {
  await open([
    member(BEN, "project_admin"),
    member(CARL, "project_admin", { disabledAt: "2026-01-02T00:00:00.000Z" }),
    member(ANNA, "editor"),
  ]);
  expect(roleOf("Ben").disabled).toBe(true);
  expect(
    (cardOf("Ben").getByRole("button", { name: "Remove Ben" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(cardOf("Ben").getByText(LAST_ADMIN)).toBeTruthy();
  // Der deaktivierte Projekt-Admin und die Bearbeiterin bleiben änderbar.
  expect(cardOf("Carl").getByText("Disabled")).toBeTruthy();
  expect(roleOf("Carl").disabled).toBe(false);
  expect(roleOf("Anna").disabled).toBe(false);
  expect(screen.getAllByText(LAST_ADMIN)).toHaveLength(1);
});

test("letzter Projekt-Admin am Server (zwei Admins gleichzeitig): der Text statt „Unknown error“", async () => {
  const { state } = await open([member(BEN, "project_admin"), member(CARL, "project_admin")]);
  expect(roleOf("Ben").disabled).toBe(false);
  // Ein anderer Admin hat Carl inzwischen herabgestuft; die Seite weiß es noch nicht.
  state.members = { "space-boys": [member(BEN, "project_admin"), member(CARL, "editor")] };
  fireEvent.change(roleOf("Ben"), { target: { value: "viewer" } });
  expect(await cardOf("Ben").findByRole("alert")).toHaveProperty(
    "textContent",
    "A project needs at least one project admin. Make someone else one first.",
  );
  expect(roleOf("Ben").value).toBe("project_admin");
});

test.each(ROLES.filter((r) => r !== "project_admin"))(
  "%s: unter der Adresse die 404-Seite, kein Reiter, keine Anfrage an die Mitglieder",
  async (role: ProjectRole) => {
    const calls = fakeServer({
      loggedIn: true,
      ...asRole(role),
      members: { "space-boys": [member(BEN, "project_admin")] },
    });
    const router = renderApp(PATH);
    await screen.findByRole("heading", { name: "Page not found", level: 1 });
    expect(screen.queryByRole("list", { name: "Members" })).toBeNull();
    expect(calls.some((c) => c.route.startsWith(`GET ${MEMBERS}`))).toBe(false);

    await router.navigate({ to: "/p/$project", params: { project: "space-boys" } });
    await roleLoaded("space-boys");
    const tabs = within(await screen.findByRole("navigation", { name: "Project views" }));
    expect(tabs.getByRole("link", { name: "Assets" })).toBeTruthy();
    expect(tabs.queryByRole("link", { name: "Settings" })).toBeNull();
  },
);

test("Projekt-Admin und globaler Admin sehen Reiter und Seite", async () => {
  fakeServer({
    loggedIn: true,
    ...asRole("project_admin"),
    members: { "space-boys": [member(RAINER, "project_admin")] },
  });
  const router = renderApp("/p/space-boys");
  const tabs = within(await screen.findByRole("navigation", { name: "Project views" }));
  fireEvent.click(await tabs.findByRole("link", { name: "Settings" }));
  await screen.findByRole("list", { name: "Members" });
  expect(router.state.location.pathname).toBe(PATH);
  cleanup();

  // Globaler Admin ohne Mitgliedschaft: Seite und Reiter, auch wenn die Projektliste noch lädt.
  fakeServer({
    loggedIn: true,
    projects: [project("space-boys", { name: "Space Boys" })],
    members: { "space-boys": [member(BEN, "project_admin")] },
    projectsBlocked: new Promise(() => {}),
  });
  renderApp(PATH);
  await screen.findByRole("list", { name: "Members" });
  expect(names()).toEqual(["Ben"]);
  const adminTabs = within(screen.getByRole("navigation", { name: "Project views" }));
  expect(adminTabs.getByRole("link", { name: "Settings" })).toBeTruthy();
});

test("Ladezustand: solange die Rolle unbekannt ist, weder die Seite noch ein falsches „nicht gefunden“", async () => {
  let release = () => {};
  const projectsBlocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  fakeServer({
    loggedIn: true,
    ...asRole("project_admin"),
    members: { "space-boys": [member(RAINER, "project_admin")] },
    projectsBlocked,
  });
  renderApp(PATH);
  await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
  expect(screen.queryByRole("list", { name: "Members" })).toBeNull();
  expect(screen.getAllByRole("status", { name: "Loading …" }).length).toBeGreaterThan(0);

  await act(async () => release());
  await screen.findByRole("list", { name: "Members" });
});

test("Ladezustand eines Bearbeiters: erst nach der Projektliste die 404-Seite", async () => {
  let release = () => {};
  const projectsBlocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  fakeServer({ loggedIn: true, ...asRole("editor"), projectsBlocked });
  renderApp(PATH);
  await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();

  await act(async () => release());
  await screen.findByRole("heading", { name: "Page not found", level: 1 });
});
