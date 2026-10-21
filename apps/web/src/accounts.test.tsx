// Verwaltungsbereich, Benutzerseite und Konto-Seite (#203, F-70, F-71, ADR 0017): das Tor für Nicht-Admins, die Reiter,
// die Liste der Menschen mit Deaktivieren, Aktivieren und Admin-Recht (jeweils nach Rückfrage, Fehler im Dialog) und die
// eigene Seite für Name und Passwort.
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
const BEN = account("ben", { name: "Ben Ohm", isAdmin: true });
const OLD = account("olga", { name: "Olga Alt", disabledAt: "2026-01-02T00:00:00.000Z" });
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

/** Öffnet die Benutzerseite als Admin mit diesen Konten. */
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
  "Nicht-Admin: %s zeigt die 404-Seite und fragt weder Konten noch Agenten ab",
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
    // Die Seite steckt im App-Rahmen: Das Menü ist da und kennt keine Verwaltung.
    await openUserMenu();
    expect(await screen.findByRole("menuitem", { name: "Account" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Administration" })).toBeNull();
    expect(calls.some((c) => c.route.startsWith("GET /accounts"))).toBe(false);
    expect(calls.some((c) => c.route.startsWith("GET /agents"))).toBe(false);
  },
);

test("Admin: Menü mit „Account“, „My tokens“ und genau einem Eintrag „Administration“; /admin führt zu den Benutzern", async () => {
  fakeServer({ loggedIn: true, accounts: [SELF, ANNA], agents: [COMFY] });
  const router = renderApp("/");
  await openUserMenu();

  expect(await screen.findByRole("menuitem", { name: "Account" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "My tokens" })).toBeTruthy();
  expect(screen.getAllByRole("menuitem", { name: "Administration" })).toHaveLength(1);
  // Keine Gruppe mehr mit einzelnen Seiten der Verwaltung.
  expect(screen.queryByRole("menuitem", { name: "Agents" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Change password" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Administration" }));

  await screen.findByRole("heading", { name: "Users", level: 1 });
  await waitFor(() => expect(router.state.location.pathname).toBe("/admin/users"));
  await card("Anna Berg");
});

test("Reiter: der aktive trägt aria-current, „Agents“ zeigt die Agenten-Seite unverändert", async () => {
  const { router } = await openUsers();

  expect(tabs().getByRole("link", { name: "Users" }).getAttribute("aria-current")).toBe("page");
  expect(tabs().getByRole("link", { name: "Agents" }).getAttribute("aria-current")).toBeNull();
  // Die Reiter stehen in einer Liste: Benutzer, Agenten, Audit-Log (#210).
  expect(tabs().getAllByRole("listitem")).toHaveLength(3);

  fireEvent.click(tabs().getByRole("link", { name: "Agents" }));
  await screen.findByRole("heading", { name: "Agents", level: 1 });
  expect(router.state.location.pathname).toBe("/admin/agents");
  await card("Comfy Bot");
  expect(tabs().getByRole("link", { name: "Agents" }).getAttribute("aria-current")).toBe("page");
  expect(tabs().getByRole("link", { name: "Users" }).getAttribute("aria-current")).toBeNull();
  // Kein zusätzliches h1 des Bereichs: Die Seite hat ihre eigene Überschrift.
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
});

test("Liste: Menschen nach Handle mit Name, Handle, Marken und „zuletzt aktiv“; Agenten fehlen", async () => {
  await openUsers();

  const list = within(await screen.findByRole("list", { name: "Users" }));
  expect(list.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
    "Anna Berg",
    "Ben Ohm",
    "Olga Alt",
    "Rainer",
  ]);
  expect(screen.queryByText("Comfy Bot")).toBeNull();

  const anna = await card("Anna Berg");
  expect(anna.getByText("@anna")).toBeTruthy();
  expect(anna.getByText("last active 2 hours ago")).toBeTruthy();
  expect(anna.queryByText("Admin")).toBeNull();
  expect(anna.queryByText("Disabled")).toBeNull();
  expect(anna.queryByText("You")).toBeNull();

  const ben = await card("Ben Ohm");
  expect(ben.getByText("Admin")).toBeTruthy();
  expect(ben.getByText("never active")).toBeTruthy();

  const olga = await card("Olga Alt");
  expect(olga.getByText("Disabled")).toBeTruthy();
  expect(olga.getByRole("button", { name: "Enable Olga Alt" })).toBeTruthy();
  expect(olga.queryByRole("button", { name: "Disable Olga Alt" })).toBeNull();

  const self = await card("Rainer");
  expect(self.getByText("You")).toBeTruthy();
  expect(self.getByText("Admin")).toBeTruthy();
});

test("die eigene Karte bietet weder Deaktivieren noch Entziehen an", async () => {
  await openUsers();
  const self = await card("Rainer");
  expect(self.queryByRole("button", { name: "Disable Rainer" })).toBeNull();
  expect(self.queryByRole("button", { name: "Revoke admin rights of Rainer" })).toBeNull();
  expect(self.queryAllByRole("button")).toEqual([]);
  // Bei anderen gibt es beides.
  const ben = await card("Ben Ohm");
  expect(ben.getByRole("button", { name: "Disable Ben Ohm" })).toBeTruthy();
  expect(ben.getByRole("button", { name: "Revoke admin rights of Ben Ohm" })).toBeTruthy();
});

test("Ladezustand, dann die Liste", async () => {
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  fakeServer({ loggedIn: true, accounts: [SELF], blocked: { "GET /accounts": blocked } });
  renderApp("/admin/users");
  expect(await screen.findByRole("status", { name: "Loading …" })).toBeTruthy();
  release();
  await card("Rainer");
  expect(screen.queryByRole("status", { name: "Loading …" })).toBeNull();
});

test("Liste lässt sich nicht laden: Meldung mit „Try again“", async () => {
  const state: FakeState = { loggedIn: true, accounts: [SELF], failing: ["GET /accounts"] };
  fakeServer(state);
  renderApp("/admin/users");

  // Erst nach dem Wiederholen der Abfrage (1 s Pause) gibt sie auf.
  const alert = await screen.findByRole("alert", {}, { timeout: 5000 });
  expect(alert.textContent).toBe("Internal server errorTry again");
  state.failing = [];
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await card("Rainer");
}, 15_000);

test("keine Konten: Hinweis statt Liste", async () => {
  await openUsers({ accounts: [] });
  expect(await screen.findByText("No users yet")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Users" })).toBeNull();
});

test("Deaktivieren und Aktivieren fragen nach und laden die Liste neu", async () => {
  const { calls, state } = await openUsers();
  const anna = await card("Anna Berg");

  fireEvent.click(anna.getByRole("button", { name: "Disable Anna Berg" }));
  expect(dialog().getByRole("heading", { name: "Disable Anna Berg?" })).toBeTruthy();
  expect(dialog().getByText(/All sessions end immediately/)).toBeTruthy();
  expect(dialog().getByText(/The handle stays taken/)).toBeTruthy();
  // Abbrechen tut nichts.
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

test("Admin machen und Admin-Recht entziehen fragen nach und laden die Liste neu", async () => {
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

test("last_admin: der Dialog bleibt offen und zeigt den Text, nichts ändert sich", async () => {
  // Die angemeldete Person hat kein Passwort (etwa vor einem Reset): Ben ist der letzte Admin, der zählt.
  const { calls } = await openUsers({
    accounts: [{ ...SELF, hasPassword: false }, ANNA, BEN],
  });
  const ben = await card("Ben Ohm");

  fireEvent.click(ben.getByRole("button", { name: "Revoke admin rights of Ben Ohm" }));
  fireEvent.click(dialog().getByRole("button", { name: "Revoke admin" }));
  expect((await dialog().findByRole("alert")).textContent).toBe(
    "This would remove the last active admin. Make another account an admin first.",
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(ben.getByText("Admin")).toBeTruthy();

  // Auch Deaktivieren trifft die Zählung; ein neuer Versuch beginnt ohne die alte Meldung.
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await closed();
  fireEvent.click(ben.getByRole("button", { name: "Disable Ben Ohm" }));
  expect(dialog().queryByRole("alert")).toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "Disable account" }));
  expect((await dialog().findByRole("alert")).textContent).toMatch(/last active admin/);
  expect(count(calls, `POST /accounts/${BEN.id}/disable`)).toBe(1);
});

test("self_change: der Text des Servers steht im Dialog", async () => {
  // Der Server kennt die Person unter dieser Karte als die angemeldete (etwa nach einem Wechsel des Kontos im anderen Tab).
  await openUsers({ conflicts: { [`POST /accounts/${ANNA.id}/disable`]: "self_change" } });
  const anna = await card("Anna Berg");

  fireEvent.click(anna.getByRole("button", { name: "Disable Anna Berg" }));
  fireEvent.click(dialog().getByRole("button", { name: "Disable account" }));
  expect((await dialog().findByRole("alert")).textContent).toBe(
    "You cannot disable or demote your own account. Ask another admin to do it.",
  );
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("403 admin_required: die Liste und der Dialog zeigen den Text statt einer leeren Seite", async () => {
  const { state } = await openUsers({ denied: { "GET /accounts": "admin_required" } });
  expect((await screen.findByRole("alert")).textContent).toBe("Only admins can do this.Try again");

  // Die Liste geht wieder, aber die Aktion lehnt der Server ab.
  state.denied = { [`POST /accounts/${ANNA.id}/disable`]: "admin_required" };
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const anna = await card("Anna Berg");
  fireEvent.click(anna.getByRole("button", { name: "Disable Anna Berg" }));
  fireEvent.click(dialog().getByRole("button", { name: "Disable account" }));
  expect((await dialog().findByRole("alert")).textContent).toBe("Only admins can do this.");
});

test("403 admin_required nach dem Herabstufen: die 404-Seite im App-Rahmen, kein Menüeintrag mehr", async () => {
  const { calls, state } = await openUsers();
  const anna = await card("Anna Berg");

  // Ein anderer Admin nimmt die Admin-Rechte; die Seite weiß davon nichts, bis der Server ablehnt.
  state.me = { isAdmin: false };
  fireEvent.click(anna.getByRole("button", { name: "Disable Anna Berg" }));
  fireEvent.click(dialog().getByRole("button", { name: "Disable account" }));

  await screen.findByRole("heading", { name: "Page not found", level: 1 });
  expect(count(calls, `POST /accounts/${ANNA.id}/disable`)).toBe(1);
  await openUserMenu();
  expect(await screen.findByRole("menuitem", { name: "My tokens" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Administration" })).toBeNull();
});

test("Konto-Seite: Name speichern ändert das Benutzermenü ohne Neuladen und lädt die übrigen Abfragen neu", async () => {
  const calls = fakeServer({ loggedIn: true, accounts: [SELF, ANNA] });
  renderApp("/account");
  await screen.findByRole("heading", { name: "Account", level: 1 });
  expect(screen.getByRole("heading", { name: "Change password", level: 2 })).toBeTruthy();
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Rainer");
  expect(screen.getByText(/Your handle @rainer stays/)).toBeTruthy();
  const projectsBefore = count(calls, "GET /projects");

  type("Name", "  Rainer Wiegand ");
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));

  expect(await screen.findByText("Name saved.")).toBeTruthy();
  expect(calls.filter((c) => c.route === "PATCH /auth/me").map((c) => c.body)).toEqual([
    { name: "Rainer Wiegand" },
  ]);
  const trigger = screen.getByRole("button", { name: "User menu" });
  await waitFor(() => expect(within(trigger).getByText("Rainer Wiegand")).toBeTruthy());
  await waitFor(() => expect(count(calls, "GET /projects")).toBeGreaterThan(projectsBefore));
  await openUserMenu();
  expect(await within(screen.getByRole("menu")).findByText("Rainer Wiegand")).toBeTruthy();
  await closeUserMenu();
});

test("Konto-Seite: ein leerer Name wird abgelehnt", async () => {
  const calls = fakeServer({ loggedIn: true });
  renderApp("/account");
  await screen.findByRole("heading", { name: "Account", level: 1 });
  type("Name", "   ");
  fireEvent.submit(screen.getByLabelText("Name").closest("form") as HTMLFormElement);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Enter a name of at most 200 characters.",
  );
  expect(count(calls, "PATCH /auth/me")).toBe(1);
  expect(
    within(screen.getByRole("button", { name: "User menu" })).getByText("Rainer"),
  ).toBeTruthy();
});

test("/password leitet auf /account um", async () => {
  fakeServer({ loggedIn: true });
  const router = renderApp("/password");
  await screen.findByRole("heading", { name: "Account", level: 1 });
  expect(router.state.location.pathname).toBe("/account");
});

test("Konto im Menü führt zur Konto-Seite", async () => {
  fakeServer({ loggedIn: true, me: { isAdmin: false } });
  const router = renderApp("/");
  await openUserMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Account" }));
  await screen.findByRole("heading", { name: "Account", level: 1 });
  expect(router.state.location.pathname).toBe("/account");
});
