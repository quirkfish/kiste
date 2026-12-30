// Administration area, users page and account page (F-70, F-71, ADR 0017): the gate for non-admins, the tabs, the list
// of humans with disable, enable and admin rights (each after confirmation, errors in the dialog) and the own page for
// name and password.
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import {
  account,
  agent,
  type Call,
  type FakeState,
  fakeServer,
  ME,
  renderApp,
  type,
} from "./test-utils";

afterEach(cleanup);

const HOUR = 60 * 60 * 1000;
const SELF = account(ME.handle, { id: ME.id, name: ME.name, isAdmin: true });
const ANNA = account("anna", {
  name: "Anna Berg",
  lastActiveAt: new Date(Date.now() - 2 * HOUR).toISOString(),
});
const BEN = account("ben", { name: "Ben Holt", isAdmin: true });
const OLD = account("olga", { name: "Olga Oldfield", disabledAt: "2026-01-02T00:00:00.000Z" });
const COMFY = agent("comfy-bot", { name: "Comfy Bot" });

const count = (calls: Call[], route: string) => calls.filter((c) => c.route === route).length;
const openUserMenu = async () =>
  fireEvent.keyDown(await screen.findByRole("button", { name: "User menu" }), { key: "Enter" });
const closeUserMenu = async () => {
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
};
const card = async (name: string) => {
  const heading = await screen.findByRole("heading", { name, level: 2 });
  return within(heading.closest("li") as HTMLElement);
};
const dialog = () => within(screen.getByRole("dialog"));
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const tabs = () => within(screen.getByRole("navigation", { name: "Administration" }));

/** Opens the users page as an admin with these accounts. */
async function openUsers(extra: Partial<FakeState> = {}) {
  const state: FakeState = {
    loggedIn: true,
    accounts: [SELF, ANNA, BEN, OLD],
    agents: [COMFY],
    ...extra,
  };
  const calls = fakeServer(state);
  const router = renderApp("/admin/users");
  await screen.findByRole("heading", { name: "Users", level: 1 });
  return { calls, router, state };
}

test.each(["/admin", "/admin/users", "/admin/agents"])(
  "non-admin: %s shows the 404 page and queries neither accounts nor agents",
  async (path) => {
    const calls = fakeServer({
      loggedIn: true,
      me: { isAdmin: false },
      accounts: [SELF, ANNA],
      agents: [COMFY],
    });
    renderApp(path);

    await screen.findByRole("heading", { name: "Page not found", level: 1 });
    expect(screen.queryByRole("navigation", { name: "Administration" })).toBeNull();
    expect(screen.queryByText("Anna Berg")).toBeNull();
    // The page sits inside the app frame: the menu is there and knows no administration.
    await openUserMenu();
    expect(await screen.findByRole("menuitem", { name: "Account" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Administration" })).toBeNull();
    expect(calls.some((c) => c.route.startsWith("GET /accounts"))).toBe(false);
    expect(calls.some((c) => c.route.startsWith("GET /agents"))).toBe(false);
  },
);

test("admin: menu with “Account”, “My tokens” and exactly one “Administration” entry; /admin leads to the users", async () => {
  fakeServer({ loggedIn: true, accounts: [SELF, ANNA], agents: [COMFY] });
  const router = renderApp("/");
  await openUserMenu();

  expect(await screen.findByRole("menuitem", { name: "Account" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "My tokens" })).toBeTruthy();
  expect(screen.getAllByRole("menuitem", { name: "Administration" })).toHaveLength(1);
  // No more group with single administration pages.
  expect(screen.queryByRole("menuitem", { name: "Agents" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Change password" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Administration" }));

  await screen.findByRole("heading", { name: "Users", level: 1 });
  await waitFor(() => expect(router.state.location.pathname).toBe("/admin/users"));
  await card("Anna Berg");
});

test("tabs: the active one has aria-current, “Agents” shows the agents page unchanged", async () => {
  const { router } = await openUsers();

  expect(tabs().getByRole("link", { name: "Users" }).getAttribute("aria-current")).toBe("page");
  expect(tabs().getByRole("link", { name: "Agents" }).getAttribute("aria-current")).toBeNull();
  // The tabs are in a list: users, agents, audit log, storage.
  expect(tabs().getAllByRole("listitem")).toHaveLength(4);

  fireEvent.click(tabs().getByRole("link", { name: "Agents" }));
  await screen.findByRole("heading", { name: "Agents", level: 1 });
  expect(router.state.location.pathname).toBe("/admin/agents");
  await card("Comfy Bot");
  expect(tabs().getByRole("link", { name: "Agents" }).getAttribute("aria-current")).toBe("page");
  expect(tabs().getByRole("link", { name: "Users" }).getAttribute("aria-current")).toBeNull();
  // No extra h1 for the area: the page has its own heading.
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
});

test("list: humans by handle with name, handle, badges and “last active”; agents are missing", async () => {
  await openUsers();

  const list = within(await screen.findByRole("list", { name: "Users" }));
  // Sorted by handle.
  const byHandle = [ANNA, BEN, OLD, SELF].sort((a, b) => a.handle.localeCompare(b.handle));
  expect(list.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(
    byHandle.map((a) => a.name),
  );
  expect(screen.queryByText("Comfy Bot")).toBeNull();

  const anna = await card("Anna Berg");
  expect(anna.getByText("@anna")).toBeTruthy();
  expect(anna.getByText("last active 2 hours ago")).toBeTruthy();
  expect(anna.queryByText("Admin")).toBeNull();
  expect(anna.queryByText("Disabled")).toBeNull();
  expect(anna.queryByText("You")).toBeNull();

  const ben = await card("Ben Holt");
  expect(ben.getByText("Admin")).toBeTruthy();
  expect(ben.getByText("never active")).toBeTruthy();

  const olga = await card("Olga Oldfield");
  expect(olga.getByText("Disabled")).toBeTruthy();
  expect(olga.getByRole("button", { name: "Enable Olga Oldfield" })).toBeTruthy();
  expect(olga.queryByRole("button", { name: "Disable Olga Oldfield" })).toBeNull();

  const self = await card(ME.name);
  expect(self.getByText("You")).toBeTruthy();
  expect(self.getByText("Admin")).toBeTruthy();
});

test("the own card offers neither disabling nor revoking", async () => {
  await openUsers();
  const self = await card(ME.name);
  expect(self.queryByRole("button", { name: `Disable ${ME.name}` })).toBeNull();
  expect(self.queryByRole("button", { name: `Revoke admin rights of ${ME.name}` })).toBeNull();
  expect(self.queryAllByRole("button")).toEqual([]);
  // Others have both.
  const ben = await card("Ben Holt");
  expect(ben.getByRole("button", { name: "Disable Ben Holt" })).toBeTruthy();
  expect(ben.getByRole("button", { name: "Revoke admin rights of Ben Holt" })).toBeTruthy();
});

test("loading state, then the list", async () => {
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  fakeServer({ loggedIn: true, accounts: [SELF], blocked: { "GET /accounts": blocked } });
  renderApp("/admin/users");
  expect(await screen.findByRole("status", { name: "Loading …" })).toBeTruthy();
  release();
  await card(ME.name);
  expect(screen.queryByRole("status", { name: "Loading …" })).toBeNull();
});

test("list fails to load: message with “Try again”", async () => {
  const state: FakeState = { loggedIn: true, accounts: [SELF], failing: ["GET /accounts"] };
  fakeServer(state);
  renderApp("/admin/users");

  // The query gives up only after retrying (1 s pause).
  const alert = await screen.findByRole("alert", {}, { timeout: 5000 });
  expect(alert.textContent).toBe("Internal server errorTry again");
  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await card(ME.name);
}, 15_000);

test("no accounts: a note instead of the list", async () => {
  await openUsers({ accounts: [] });
  expect(await screen.findByText("No users yet")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Users" })).toBeNull();
});

test("disable and enable ask first and reload the list", async () => {
  const { calls, state } = await openUsers();
  const anna = await card("Anna Berg");

  fireEvent.click(anna.getByRole("button", { name: "Disable Anna Berg" }));
  expect(dialog().getByRole("heading", { name: "Disable Anna Berg?" })).toBeTruthy();
  expect(dialog().getByText(/All sessions end immediately/)).toBeTruthy();
  expect(dialog().getByText(/The username stays taken/)).toBeTruthy();
  // Cancel does nothing.
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
  expect(count(calls, `POST /accounts/${ANNA.id}/disable`)).toBe(0);

  const listed = count(calls, "GET /accounts");
  fireEvent.click(anna.getByRole("button", { name: "Disable Anna Berg" }));
  fireEvent.click(dialog().getByRole("button", { name: "Disable account" }));
  await closed();
  expect(count(calls, `POST /accounts/${ANNA.id}/disable`)).toBe(1);
  await waitFor(() => expect(count(calls, "GET /accounts")).toBe(listed + 1));
  expect(await anna.findByText("Disabled")).toBeTruthy();
  expect(state.accounts?.find((a) => a.id === ANNA.id)?.disabledAt).not.toBeNull();

  fireEvent.click(anna.getByRole("button", { name: "Enable Anna Berg" }));
  expect(dialog().getByRole("heading", { name: "Enable Anna Berg?" })).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Enable account" }));
  await closed();
  expect(count(calls, `POST /accounts/${ANNA.id}/enable`)).toBe(1);
  await waitFor(() => expect(count(calls, "GET /accounts")).toBe(listed + 2));
  await waitFor(() => expect(anna.queryByText("Disabled")).toBeNull());
  expect(anna.getByRole("button", { name: "Disable Anna Berg" })).toBeTruthy();
});

test("make admin and revoke admin rights ask first and reload the list", async () => {
  const { calls } = await openUsers();
  const anna = await card("Anna Berg");

  fireEvent.click(anna.getByRole("button", { name: "Make Anna Berg an admin" }));
  expect(dialog().getByRole("heading", { name: "Make Anna Berg an admin?" })).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Make admin" }));
  await closed();
  expect(calls.filter((c) => c.route === `PATCH /accounts/${ANNA.id}`).map((c) => c.body)).toEqual([
    { isAdmin: true },
  ]);
  expect(await anna.findByText("Admin")).toBeTruthy();

  fireEvent.click(anna.getByRole("button", { name: "Revoke admin rights of Anna Berg" }));
  expect(dialog().getByRole("heading", { name: "Revoke admin rights of Anna Berg?" })).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Revoke admin" }));
  await closed();
  expect(calls.filter((c) => c.route === `PATCH /accounts/${ANNA.id}`).map((c) => c.body)).toEqual([
    { isAdmin: true },
    { isAdmin: false },
  ]);
  await waitFor(() => expect(anna.queryByText("Admin")).toBeNull());
  expect(count(calls, "GET /accounts")).toBe(3);
});

test("last_admin: the dialog stays open and shows the text, nothing changes", async () => {
  // The signed-in person has no password (say, before a reset): Ben is the last admin that counts.
  const { calls } = await openUsers({
    accounts: [{ ...SELF, hasPassword: false }, ANNA, BEN],
  });
  const ben = await card("Ben Holt");

  fireEvent.click(ben.getByRole("button", { name: "Revoke admin rights of Ben Holt" }));
  fireEvent.click(dialog().getByRole("button", { name: "Revoke admin" }));
  expect((await dialog().findByRole("alert")).textContent).toBe(
    "This would remove the last active admin. Make another account an admin first.",
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(ben.getByText("Admin")).toBeTruthy();

  // Disabling hits the count too; a new attempt starts without the old message.
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
  fireEvent.click(ben.getByRole("button", { name: "Disable Ben Holt" }));
  expect(dialog().queryByRole("alert")).toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "Disable account" }));
  expect((await dialog().findByRole("alert")).textContent).toMatch(/last active admin/);
  expect(count(calls, `POST /accounts/${BEN.id}/disable`)).toBe(1);
});

test("self_change: the server's text is shown in the dialog", async () => {
  // The server knows the person behind this card as the signed-in one (say, after switching accounts in another tab).
  await openUsers({ conflicts: { [`POST /accounts/${ANNA.id}/disable`]: "self_change" } });
  const anna = await card("Anna Berg");

  fireEvent.click(anna.getByRole("button", { name: "Disable Anna Berg" }));
  fireEvent.click(dialog().getByRole("button", { name: "Disable account" }));
  expect((await dialog().findByRole("alert")).textContent).toBe(
    "You cannot disable or demote your own account. Ask another admin to do it.",
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("403 admin_required: the list and the dialog show the text instead of an empty page", async () => {
  const { state } = await openUsers({ denied: { "GET /accounts": "admin_required" } });
  expect((await screen.findByRole("alert")).textContent).toBe("Only admins can do this.Try again");

  // The list works again, but the server rejects the action.
  state.denied = { [`POST /accounts/${ANNA.id}/disable`]: "admin_required" };
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const anna = await card("Anna Berg");
  fireEvent.click(anna.getByRole("button", { name: "Disable Anna Berg" }));
  fireEvent.click(dialog().getByRole("button", { name: "Disable account" }));
  expect((await dialog().findByRole("alert")).textContent).toBe("Only admins can do this.");
});

test("403 admin_required after demotion: the 404 page in the app frame, no menu entry anymore", async () => {
  const { calls, state } = await openUsers();
  const anna = await card("Anna Berg");

  // Another admin takes away the admin rights; the page knows nothing of it until the server rejects.
  state.me = { isAdmin: false };
  fireEvent.click(anna.getByRole("button", { name: "Disable Anna Berg" }));
  fireEvent.click(dialog().getByRole("button", { name: "Disable account" }));

  await screen.findByRole("heading", { name: "Page not found", level: 1 });
  expect(count(calls, `POST /accounts/${ANNA.id}/disable`)).toBe(1);
  await openUserMenu();
  expect(await screen.findByRole("menuitem", { name: "My tokens" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Administration" })).toBeNull();
});

test("account page: saving the name updates the user menu without reloading and refetches the other queries", async () => {
  const calls = fakeServer({ loggedIn: true, accounts: [SELF, ANNA] });
  renderApp("/account");
  await screen.findByRole("heading", { name: "Account", level: 1 });
  expect(screen.getByRole("heading", { name: "Change password", level: 2 })).toBeTruthy();
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(ME.name);
  expect(screen.getByText(new RegExp(`Your username @${ME.handle} stays`))).toBeTruthy();
  const projectsBefore = count(calls, "GET /projects");

  type("Name", "  Sam Taylor ");
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));

  expect(await screen.findByText("Name saved.")).toBeTruthy();
  expect(calls.filter((c) => c.route === "PATCH /auth/me").map((c) => c.body)).toEqual([
    { name: "Sam Taylor" },
  ]);
  const trigger = screen.getByRole("button", { name: "User menu" });
  await waitFor(() => expect(within(trigger).getByText("Sam Taylor")).toBeTruthy());
  await waitFor(() => expect(count(calls, "GET /projects")).toBeGreaterThan(projectsBefore));
  await openUserMenu();
  expect(await within(screen.getByRole("menu")).findByText("Sam Taylor")).toBeTruthy();
  await closeUserMenu();
});

test("account page: an empty name is rejected", async () => {
  const calls = fakeServer({ loggedIn: true });
  renderApp("/account");
  await screen.findByRole("heading", { name: "Account", level: 1 });
  type("Name", "   ");
  fireEvent.submit(screen.getByLabelText("Name").closest("form") as HTMLFormElement);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Enter a name of at most 200 characters.",
  );
  expect(count(calls, "PATCH /auth/me")).toBe(1);
  expect(within(screen.getByRole("button", { name: "User menu" })).getByText(ME.name)).toBeTruthy();
});

test("/password redirects to /account", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/password");
  await screen.findByRole("heading", { name: "Account", level: 1 });
  expect(router.state.location.pathname).toBe("/account");
});

test("“Account” in the menu leads to the account page", async () => {
  fakeServer({ loggedIn: true, me: { isAdmin: false } });
  const router = renderApp("/");
  await openUserMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Account" }));
  await screen.findByRole("heading", { name: "Account", level: 1 });
  expect(router.state.location.pathname).toBe("/account");
});
