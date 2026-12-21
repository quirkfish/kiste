// Project settings with member management: list, add, change role, remove, last project admin and who sees the
// members (since ADR 0026 everyone in the project sees the page itself, because of the consumers). The fake server
// (`test-members.ts`) enforces the real server's rules.
import type { Member, ProjectRole, UserRef } from "@quirkfish/kiste-api";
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

const PATH = "/p/moonbase/settings";
const MEMBERS = "/projects/id-moonbase/members";
const SELF: UserRef = { id: ME.id, handle: ME.handle, name: ME.name, kind: "human" };
const ANNA = human("anna");
const BEN = human("ben");
const CARL = human("carl");
const DORA = human("dora");
const BOT: UserRef = { id: "agent-comfy", handle: "comfy-bot", name: "Comfy Bot", kind: "agent" };
const LAST_ADMIN = "Last project admin: make someone else one first.";

/** Opens the settings of “Moonbase” with these members; without `me` as a global admin. */
async function open(members: Member[], extra: Partial<FakeState> = {}) {
  const state: FakeState = {
    loggedIn: true,
    projects: [project("moonbase", { name: "Moonbase" })],
    members: { moonbase: members },
    ...extra,
  };
  const calls = fakeServer(state);
  const router = renderApp(PATH);
  await screen.findByRole("list", { name: "Members" });
  return { state, calls, router };
}

/** As a project admin without global rights, with their own row. */
const asProjectAdmin = (): Partial<FakeState> => ({
  me: { isAdmin: false },
  projects: [project("moonbase", { name: "Moonbase", role: "project_admin" })],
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

test("list sorted by role descending, then name, with roles and the notes on global admins and agents", async () => {
  await open([
    member(DORA, "viewer"),
    member(BEN, "project_admin"),
    member(ANNA, "viewer"),
    member(CARL, "editor"),
  ]);
  expect(screen.getByRole("heading", { name: "Moonbase", level: 1 })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Members", level: 2 })).toBeTruthy();
  expect(names()).toEqual(["Ben", "Carl", "Anna", "Dora"]);
  expect(roleOf("Ben").value).toBe("project_admin");
  expect(roleOf("Carl").value).toBe("editor");
  expect(roleOf("Anna").value).toBe("viewer");
  // Each role with a sentence on what it may do.
  expect(cardOf("Carl").getByText("Can also upload, change and decide on assets.")).toBeTruthy();
  expect(
    screen.getByText(
      "Global admins act as project admins in every project; they are only listed here if they are members themselves.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(/Agents are not members: what they may do depends on their token\./),
  ).toBeTruthy();
  // The “Settings” tab is the active one.
  const tabs = within(screen.getByRole("navigation", { name: "Project views" }));
  expect(tabs.getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
});

test("add: only humans who are not yet members, preset to viewer; in the list afterwards", async () => {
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
  // A global admin sees everyone: no note about the restricted choice.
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

test("add as project admin: note on whom the choice shows; nobody left", async () => {
  await open([member(SELF, "project_admin"), member(ANNA, "viewer")], {
    ...asProjectAdmin(),
    users: [SELF, ANNA, BOT],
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

test("add: a rejection by the server shows its own text in the dialog", async () => {
  const { state } = await open([member(BEN, "project_admin")], { users: [BEN, CARL] });
  fireEvent.click(screen.getByRole("button", { name: "Add member" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Add member" }));
  fireEvent.change(await dialog.findByLabelText("Person"), { target: { value: CARL.id } });
  // Another admin was faster.
  state.members = { moonbase: [member(BEN, "project_admin"), member(CARL, "editor")] };
  fireEvent.click(dialog.getByRole("button", { name: "Add member" }));
  expect(
    await dialog.findByText("This person is already a member; change their role instead."),
  ).toBeTruthy();
});

test("changing a role saves at once, shows the loading state meanwhile and the new role afterwards", async () => {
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
  // No dialog: someone else's role changes without confirmation.
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("changing a role fails: message and the old value again", async () => {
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

test("demoting yourself as project admin: confirmation first, then away from the page", async () => {
  const { calls, router } = await open(
    [member(SELF, "project_admin"), member(BEN, "project_admin")],
    asProjectAdmin(),
  );
  await roleLoaded("Moonbase");
  fireEvent.change(roleOf(ME.name), { target: { value: "editor" } });
  let dialog = within(await screen.findByRole("dialog", { name: "Change your own role?" }));
  expect(
    dialog.getByText("As Editor you can no longer manage this project or its members."),
  ).toBeTruthy();
  // Cancel: nothing sent, the role stays.
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(routes(calls, "PATCH")).toEqual([]);
  expect(roleOf(ME.name).value).toBe("project_admin");

  fireEvent.change(roleOf(ME.name), { target: { value: "editor" } });
  dialog = within(await screen.findByRole("dialog", { name: "Change your own role?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Change my role" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/p/moonbase"));
  expect(routes(calls, "PATCH")).toEqual([expect.objectContaining({ body: { role: "editor" } })]);
  // The project list knows the new role: the settings only show the consumers (ADR 0026).
  await router.navigate({ to: "/p/$project/settings", params: { project: "moonbase" } });
  await screen.findByRole("region", { name: "Consumers" });
  expect(screen.queryByRole("region", { name: "Members" })).toBeNull();
});

test("global admin with own membership: self-demotion without confirmation, stays on the page", async () => {
  const { calls, router } = await open([
    member(SELF, "project_admin"),
    member(BEN, "project_admin"),
  ]);
  fireEvent.change(roleOf(ME.name), { target: { value: "viewer" } });
  await waitFor(() => expect(routes(calls, "PATCH")).toHaveLength(1));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(roleOf(ME.name).value).toBe("viewer"));
  expect(router.state.location.pathname).toBe(PATH);
  expect(screen.getByRole("list", { name: "Members" })).toBeTruthy();
});

test("remove asks first; afterwards the member is gone", async () => {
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

test("removing yourself as project admin: confirmation with a note, then to the start page", async () => {
  const { router } = await open(
    [member(SELF, "project_admin"), member(BEN, "project_admin")],
    asProjectAdmin(),
  );
  await roleLoaded("Moonbase");
  fireEvent.click(screen.getByRole("button", { name: `Remove ${ME.name}` }));
  const dialog = within(await screen.findByRole("dialog", { name: "Remove yourself?" }));
  expect(
    dialog.getByText("You lose access to this project, and this page disappears for you."),
  ).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Remove myself" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  // The project is gone for the person, in the sidebar too.
  const nav = await screen.findByRole("navigation", { name: "Projects" });
  await waitFor(() => expect(within(nav).queryByRole("link", { name: "Moonbase" })).toBeNull());
});

test("last project admin: role and remove locked and explained; disabled ones do not count", async () => {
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
  // The disabled project admin and the editor stay changeable.
  expect(cardOf("Carl").getByText("Disabled")).toBeTruthy();
  expect(roleOf("Carl").disabled).toBe(false);
  expect(roleOf("Anna").disabled).toBe(false);
  expect(screen.getAllByText(LAST_ADMIN)).toHaveLength(1);
});

test("last project admin on the server (two admins at once): the text instead of “Unknown error”", async () => {
  const { state } = await open([member(BEN, "project_admin"), member(CARL, "project_admin")]);
  expect(roleOf("Ben").disabled).toBe(false);
  // Another admin has demoted Carl in the meantime; the page does not know yet.
  state.members = { moonbase: [member(BEN, "project_admin"), member(CARL, "editor")] };
  fireEvent.change(roleOf("Ben"), { target: { value: "viewer" } });
  expect(await cardOf("Ben").findByRole("alert")).toHaveProperty(
    "textContent",
    "A project needs at least one project admin. Make someone else one first.",
  );
  expect(roleOf("Ben").value).toBe("project_admin");
});

test.each(ROLES.filter((r) => r !== "project_admin"))(
  "%s: the settings only show the consumers (ADR 0026), no members and no request for them",
  async (role: ProjectRole) => {
    const calls = fakeServer({
      loggedIn: true,
      ...asRole(role, "moonbase"),
      members: { moonbase: [member(BEN, "project_admin")] },
    });
    renderApp(PATH);
    await screen.findByRole("region", { name: "Consumers" });
    expect(screen.queryByRole("list", { name: "Members" })).toBeNull();
    expect(calls.some((c) => c.route.startsWith(`GET ${MEMBERS}`))).toBe(false);
  },
);

test("project admin and global admin see the tab and the page", async () => {
  fakeServer({
    loggedIn: true,
    ...asRole("project_admin", "moonbase"),
    members: { moonbase: [member(SELF, "project_admin")] },
  });
  const router = renderApp("/p/moonbase");
  const tabs = within(await screen.findByRole("navigation", { name: "Project views" }));
  fireEvent.click(await tabs.findByRole("link", { name: "Settings" }));
  await screen.findByRole("list", { name: "Members" });
  expect(router.state.location.pathname).toBe(PATH);
  cleanup();

  // Global admin without membership: page and tab, even while the project list is still loading.
  fakeServer({
    loggedIn: true,
    projects: [project("moonbase", { name: "Moonbase" })],
    members: { moonbase: [member(BEN, "project_admin")] },
    projectsBlocked: new Promise(() => {}),
  });
  renderApp(PATH);
  await screen.findByRole("list", { name: "Members" });
  expect(names()).toEqual(["Ben"]);
  const adminTabs = within(screen.getByRole("navigation", { name: "Project views" }));
  expect(adminTabs.getByRole("link", { name: "Settings" })).toBeTruthy();
});

test("loading state: while the role is unknown, neither the page nor a false “not found”", async () => {
  let release = () => {};
  const projectsBlocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  fakeServer({
    loggedIn: true,
    ...asRole("project_admin", "moonbase"),
    members: { moonbase: [member(SELF, "project_admin")] },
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

test("loading state of an editor: the page only after the project list, without members", async () => {
  let release = () => {};
  const projectsBlocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  fakeServer({ loggedIn: true, ...asRole("editor", "moonbase"), projectsBlocked });
  renderApp(PATH);
  await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Consumers" })).toBeNull();

  await act(async () => release());
  await screen.findByRole("region", { name: "Consumers" });
  expect(screen.queryByRole("region", { name: "Members" })).toBeNull();
});
