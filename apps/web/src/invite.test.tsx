import { PASSWORD_MIN_LENGTH } from "@kiste/core";
import { QueryClientProvider } from "@tanstack/react-query";
import { createBrowserHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { meQuery } from "./api";
import { forgetInviteToken, takeInviteToken, tokenFromHash } from "./lib/invite";
import { createAppRouter } from "./router";
import { type Call, type FakeLink, type FakeState, fakeServer, ME, type } from "./test-utils";

// Die Seite zum Annehmen von Einladungen und Reset-Links (F-71, ADR 0017, #202). Gerendert mit der Browser-Historie
// wie in der App: So zeigt sich, ob das Token auch aus `window.location` verschwindet, nicht nur aus dem Router.

const TOKEN = "inv_GeheimesToken0123456789abcdefghijklmnopqrs";
const PASSWORD = "neues-passwort-123";
/** Je Test neu: Der Fake markiert eingelöste Links. */
const anna = (): FakeLink => ({
  kind: "invite",
  suggestedName: "Anna Berg",
  invitedBy: { handle: "rainer", name: "Rainer" },
});
const reset = (): FakeLink => ({
  kind: "reset",
  account: { id: "u-dora", handle: "dora", name: "Dora", kind: "human", isAdmin: false },
});

beforeEach(() => {
  forgetInviteToken();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

function renderAt(path: string, { strict = false } = {}) {
  window.scrollTo = vi.fn(); // jsdom kennt kein scrollTo, der Router ruft es auf
  window.history.replaceState(null, "", path);
  const { router, queryClient } = createAppRouter(createBrowserHistory());
  const app = (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  render(strict ? <StrictMode>{app}</StrictMode> : app);
  return { router, queryClient };
}

/** Der Fake liest `state` je Anfrage neu: Ein Test ändert es, der Fake sieht es. */
function serve(state: Partial<FakeState> = {}) {
  return fakeServer(
    Object.assign(state, { loggedIn: false, links: { [TOKEN]: anna() }, ...state }),
  );
}

const submit = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const lookups = (calls: Call[]) => calls.filter((c) => c.route === "POST /account-links/lookup");
const redeems = (calls: Call[]) => calls.filter((c) => c.route === "POST /account-links/redeem");

/** Das Formular der Einladung ausfüllen (Name und Handle bleiben, wie sie sind, wenn nicht angegeben). */
function fillPasswords(password = PASSWORD, repeat = password) {
  type("Password", password);
  type("Repeat password", repeat);
}

test("das Token aus dem Fragment: `#t=…` mit und ohne `#`, sonst nichts", () => {
  expect(tokenFromHash("#t=abc")).toBe("abc");
  expect(tokenFromHash("t=abc")).toBe("abc");
  expect(tokenFromHash("")).toBeNull();
  expect(tokenFromHash("#x=abc")).toBeNull();
  expect(tokenFromHash("#t=")).toBeNull();
  // Einmal gelesen, ist es ohne Fragment weiter da; nach dem Vergessen nicht mehr.
  expect(takeInviteToken("#t=abc")).toBe("abc");
  expect(takeInviteToken()).toBe("abc");
  expect(takeInviteToken("#t=neu")).toBe("neu");
  forgetInviteToken();
  expect(takeInviteToken()).toBeNull();
});

test("Einladung: schlägt nach, Name vorbelegt, Handle folgt dem Namen; die Annahme meldet an und führt in den Eingang", async () => {
  const calls = serve();
  const { router, queryClient } = renderAt(`/einladung#t=${TOKEN}`);

  await screen.findByRole("heading", { name: "Accept invitation" });
  expect(lookups(calls).map((c) => c.body)).toEqual([{ token: TOKEN }]);
  expect(screen.getByText(/Rainer \(@rainer\) invited you/)).toBeTruthy();
  expect(field("Name").value).toBe("Anna Berg");
  expect(field("Handle").value).toBe("anna-berg");
  type("Name", "Anna Maria");
  expect(field("Handle").value).toBe("anna-maria");
  type("Handle", "anna");
  type("Name", "Anna B.");
  expect(field("Handle").value).toBe("anna");

  queryClient.setQueryData(["projects"], [{ slug: "vom-vorgaenger" }]);
  fillPasswords();
  submit("Create account");
  await screen.findByRole("heading", { name: "Inbox", level: 1 });
  expect(redeems(calls).map((c) => c.body)).toEqual([
    { token: TOKEN, handle: "anna", name: "Anna B.", password: PASSWORD },
  ]);
  expect(router.state.location.pathname).toBe("/");
  expect(queryClient.getQueryData(["projects", "vom-vorgaenger"])).toBeUndefined();
  expect(queryClient.getQueryData(["projects"])).not.toEqual([{ slug: "vom-vorgaenger" }]);
  expect(queryClient.getQueryData(meQuery.queryKey)).toMatchObject({
    handle: "anna",
    name: "Anna B.",
  });
});

test("das Token steht nie in einer Adresse, im Query-Cache oder im Browser-Speicher, auch mit StrictMode", async () => {
  const calls = serve();
  const { router, queryClient } = renderAt(`/einladung?x=1#t=${TOKEN}`, { strict: true });

  // StrictMode führt Initialisierer und Effekte doppelt aus: trotzdem das Formular, nicht der Fehlerzustand.
  await screen.findByRole("heading", { name: "Accept invitation" });
  expect(window.location.hash).toBe("");
  expect(router.state.location.hash).toBe("");
  // Pfad und Suche bleiben.
  expect(window.location.pathname).toBe("/einladung");
  expect(window.location.search).toBe("?x=1");
  expect(window.history.state?.__TSR_key).toBeDefined();
  expect(lookups(calls)).toHaveLength(1);
  // Bis zur Annahme legt die Seite nichts im Browser-Speicher ab.
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);

  fillPasswords();
  submit("Create account");
  await screen.findByRole("heading", { name: "Inbox", level: 1 });

  for (const call of calls) {
    expect(`${call.route}?${call.query}`).not.toContain(TOKEN);
  }
  const cache = queryClient
    .getQueryCache()
    .getAll()
    .map((q) => JSON.stringify([q.queryKey, q.state.data]));
  const mutations = queryClient
    .getMutationCache()
    .getAll()
    .map((m) => JSON.stringify([m.options.mutationKey, m.state.data]));
  for (const entry of [...cache, ...mutations]) expect(entry).not.toContain(TOKEN);
  expect(window.location.href).not.toContain(TOKEN);
  // Was die App nach der Anmeldung je Benutzer ablegt (`kiste.user.<id>.*`), enthält es nicht.
  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i) ?? "";
      expect(`${key}=${storage.getItem(key)}`).not.toContain(TOKEN);
    }
  }
});

test("ohne Fragment der Fehlerzustand, ohne Request", async () => {
  const calls = serve();
  renderAt("/einladung");

  await screen.findByRole("heading", { name: "Link not valid" });
  expect(screen.getByRole("alert").textContent).toBe(
    "The link is invalid, has expired or has already been used. Please ask for a new link.",
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(calls).toEqual([]);
});

test.each(["used", "expired", "revoked", "unknown"] as const)(
  "ungültiger Link (%s): genau ein Text, kein Formular",
  async (how) => {
    serve({
      links: how === "unknown" ? {} : { [TOKEN]: { ...anna(), state: how } },
    });
    renderAt(`/einladung#t=${TOKEN}`);

    await screen.findByRole("heading", { name: "Link not valid" });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
  },
);

test("Netzwerkfehler beim Nachschlagen: ‚Erneut versuchen‘ gelingt ohne Fragment, das Token liegt im Speicher", async () => {
  const state: Partial<FakeState> = { offline: ["POST /account-links/lookup"] };
  const calls = serve(state);
  renderAt(`/einladung#t=${TOKEN}`);

  expect((await screen.findByRole("alert")).textContent).toContain("No connection to the server");
  expect(window.location.hash).toBe("");
  state.offline = [];
  submit("Try again");
  await screen.findByRole("heading", { name: "Accept invitation" });
  expect(lookups(calls).map((c) => c.body)).toEqual([{ token: TOKEN }, { token: TOKEN }]);
});

test("Absenden: vergebener und reservierter Handle bleiben am Formular, danach gelingt derselbe Link", async () => {
  const calls = serve({ users: [{ id: "u2", handle: "anna-berg", name: "Anna", kind: "human" }] });
  renderAt(`/einladung#t=${TOKEN}`);
  await screen.findByRole("heading", { name: "Accept invitation" });

  fillPasswords();
  submit("Create account");
  expect((await screen.findByRole("alert")).textContent).toBe("This handle is already taken.");

  type("Handle", "admin");
  submit("Create account");
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "This handle is reserved, please choose another one.",
    ),
  );

  type("Handle", "anna");
  submit("Create account");
  await screen.findByRole("heading", { name: "Inbox", level: 1 });
  expect(redeems(calls).map((c) => c.body?.handle)).toEqual(["anna-berg", "admin", "anna"]);
});

test("Absenden: die Passwörter müssen übereinstimmen; zu kurz und zu lang nennt der Server", async () => {
  const calls = serve();
  renderAt(`/einladung#t=${TOKEN}`);
  await screen.findByRole("heading", { name: "Accept invitation" });

  fillPasswords(PASSWORD, "anders-als-oben");
  submit("Create account");
  expect((await screen.findByRole("alert")).textContent).toBe("The passwords do not match");
  expect(redeems(calls)).toEqual([]);

  fillPasswords("kurz");
  submit("Create account");
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "The password is too short (at least 12 characters).",
    ),
  );
  fillPasswords("x".repeat(1001));
  submit("Create account");
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "The password is too long (at most 1000 characters).",
    ),
  );
});

test("Absenden: 403 nennt den Text aus errors.forbidden, 404 wechselt in den Fehlerzustand", async () => {
  const link = anna();
  const state: Partial<FakeState> = {
    links: { [TOKEN]: link },
    denied: { "POST /account-links/redeem": "forbidden" },
  };
  serve(state);
  renderAt(`/einladung#t=${TOKEN}`);
  await screen.findByRole("heading", { name: "Accept invitation" });

  fillPasswords();
  submit("Create account");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Request rejected: the address does not match KISTE_PUBLIC_URL",
  );

  // Inzwischen eingelöst (etwa in einem anderen Tab): Der Server antwortet 404.
  state.denied = {};
  link.state = "used";
  submit("Create account");
  await screen.findByRole("heading", { name: "Link not valid" });
  expect(screen.queryByLabelText("Password")).toBeNull();
});

test("Reset: nur Passwort und Wiederholung, nennt das Konto, sendet nur Token und Passwort und meldet an", async () => {
  const calls = serve({ links: { [TOKEN]: reset() } });
  const { queryClient } = renderAt(`/einladung#t=${TOKEN}`);

  await screen.findByRole("heading", { name: "Set new password" });
  expect(screen.getByText("Choose a new password for Dora (@dora).")).toBeTruthy();
  expect(screen.queryByLabelText("Name")).toBeNull();
  expect(screen.queryByLabelText("Handle")).toBeNull();

  type("New password", PASSWORD);
  type("Repeat password", PASSWORD);
  submit("Set password");
  await screen.findByRole("heading", { name: "Inbox", level: 1 });
  expect(redeems(calls).map((c) => c.body)).toEqual([{ token: TOKEN, password: PASSWORD }]);
  expect(queryClient.getQueryData(meQuery.queryKey)).toMatchObject({ handle: "dora" });
});

test("ist jemand angemeldet, nennt die Seite ihn und dass die Annahme das Konto wechselt", async () => {
  serve({ loggedIn: true });
  renderAt(`/einladung#t=${TOKEN}`);
  expect((await screen.findByText(/You are signed in as/)).textContent).toBe(
    `You are signed in as ${ME.name} (@${ME.handle}). Continuing signs you out and into this account.`,
  );
});

test("ohne Anmeldung kein Hinweis", async () => {
  const calls = serve();
  renderAt(`/einladung#t=${TOKEN}`);
  await screen.findByRole("heading", { name: "Accept invitation" });
  await waitFor(() => expect(calls.some((c) => c.route === "GET /auth/me")).toBe(true));
  expect(screen.queryByText(/You are signed in as/)).toBeNull();
});

test("Felder: Passwörter `new-password`, Handle `username`, Mindestlänge aus dem Core", async () => {
  serve();
  renderAt(`/einladung#t=${TOKEN}`);
  await screen.findByRole("heading", { name: "Accept invitation" });

  expect(field("Password").autocomplete).toBe("new-password");
  expect(field("Repeat password").autocomplete).toBe("new-password");
  expect(field("Handle").autocomplete).toBe("username");
  expect(field("Password").minLength).toBe(PASSWORD_MIN_LENGTH);
});
