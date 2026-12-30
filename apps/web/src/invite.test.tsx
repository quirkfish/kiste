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

// The page for accepting invitations and reset links (F-71, ADR 0017). Rendered with the browser history as in the
// app: this shows whether the token also disappears from `window.location`, not only from the router.

const TOKEN = "inv_SecretTokenAB0123456789abcdefghijklmnopqrs";
const PASSWORD = "new-password-1234";
/** New per test: the fake marks redeemed links. */
const anna = (): FakeLink => ({
  kind: "invite",
  suggestedName: "Anna Berg",
  invitedBy: { handle: "alex", name: "Alex" },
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
  window.scrollTo = vi.fn(); // jsdom has no scrollTo, the router calls it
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

/** The fake reads `state` anew per request: a test changes it, the fake sees it. */
function serve(state: Partial<FakeState> = {}) {
  return fakeServer(
    Object.assign(state, { loggedIn: false, links: { [TOKEN]: anna() }, ...state }),
  );
}

const submit = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const lookups = (calls: Call[]) => calls.filter((c) => c.route === "POST /account-links/lookup");
const redeems = (calls: Call[]) => calls.filter((c) => c.route === "POST /account-links/redeem");

/** Fill in the invitation form (name and handle stay as they are unless given). */
function fillPasswords(password = PASSWORD, repeat = password) {
  type("Password", password);
  type("Repeat password", repeat);
}

test("the token from the fragment: `#t=…` with and without `#`, nothing else", () => {
  expect(tokenFromHash("#t=abc")).toBe("abc");
  expect(tokenFromHash("t=abc")).toBe("abc");
  expect(tokenFromHash("")).toBeNull();
  expect(tokenFromHash("#x=abc")).toBeNull();
  expect(tokenFromHash("#t=")).toBeNull();
  // Once read, it is still there without a fragment; after forgetting, no longer.
  expect(takeInviteToken("#t=abc")).toBe("abc");
  expect(takeInviteToken()).toBe("abc");
  expect(takeInviteToken("#t=new")).toBe("new");
  forgetInviteToken();
  expect(takeInviteToken()).toBeNull();
});

test("invitation: looks up, name preset, handle follows the name; accepting signs in and leads to the start page", async () => {
  const calls = serve();
  const { router, queryClient } = renderAt(`/invitation#t=${TOKEN}`);

  await screen.findByRole("heading", { name: "Accept invitation" });
  expect(lookups(calls).map((c) => c.body)).toEqual([{ token: TOKEN }]);
  expect(screen.getByText(/Alex \(@alex\) invited you/)).toBeTruthy();
  expect(field("Name").value).toBe("Anna Berg");
  expect(field("Username").value).toBe("anna-berg");
  type("Name", "Anna Maria");
  expect(field("Username").value).toBe("anna-maria");
  type("Username", "anna");
  type("Name", "Anna B.");
  expect(field("Username").value).toBe("anna");

  queryClient.setQueryData(["projects"], [{ slug: "from-previous-user" }]);
  fillPasswords();
  submit("Create account");
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(redeems(calls).map((c) => c.body)).toEqual([
    { token: TOKEN, handle: "anna", name: "Anna B.", password: PASSWORD },
  ]);
  expect(router.state.location.pathname).toBe("/");
  expect(queryClient.getQueryData(["projects", "from-previous-user"])).toBeUndefined();
  expect(queryClient.getQueryData(["projects"])).not.toEqual([{ slug: "from-previous-user" }]);
  expect(queryClient.getQueryData(meQuery.queryKey)).toMatchObject({
    handle: "anna",
    name: "Anna B.",
  });
});

test("a link issued before the rename (`/einladung#t=…`) still works and loses its token from the address", async () => {
  const calls = serve();
  const { router } = renderAt(`/einladung#t=${TOKEN}`);

  await screen.findByRole("heading", { name: "Accept invitation" });
  expect(lookups(calls).map((c) => c.body)).toEqual([{ token: TOKEN }]);
  expect(router.state.location.pathname).toBe("/invitation");
  expect(window.location.href).not.toContain(TOKEN);
});

test("the token never appears in an address, the query cache or browser storage, even with StrictMode", async () => {
  const calls = serve();
  const { router, queryClient } = renderAt(`/invitation?x=1#t=${TOKEN}`, { strict: true });

  // StrictMode runs initializers and effects twice: still the form, not the error state.
  await screen.findByRole("heading", { name: "Accept invitation" });
  expect(window.location.hash).toBe("");
  expect(router.state.location.hash).toBe("");
  // Path and search stay.
  expect(window.location.pathname).toBe("/invitation");
  expect(window.location.search).toBe("?x=1");
  expect(window.history.state?.__TSR_key).toBeDefined();
  expect(lookups(calls)).toHaveLength(1);
  // Until accepting, the page stores nothing in browser storage.
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);

  fillPasswords();
  submit("Create account");
  await screen.findByRole("heading", { name: "Start", level: 1 });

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
  // What the app stores per user after signing in (`kiste.user.<id>.*`) does not contain it.
  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i) ?? "";
      expect(`${key}=${storage.getItem(key)}`).not.toContain(TOKEN);
    }
  }
});

test("without a fragment the error state, without a request", async () => {
  const calls = serve();
  renderAt("/invitation");

  await screen.findByRole("heading", { name: "Link not valid" });
  expect(screen.getByRole("alert").textContent).toBe(
    "The link is invalid, has expired or has already been used. Please ask for a new link.",
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(calls).toEqual([]);
});

test.each(["used", "expired", "revoked", "unknown"] as const)(
  "invalid link (%s): exactly one text, no form",
  async (how) => {
    serve({
      links: how === "unknown" ? {} : { [TOKEN]: { ...anna(), state: how } },
    });
    renderAt(`/invitation#t=${TOKEN}`);

    await screen.findByRole("heading", { name: "Link not valid" });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
  },
);

test("network error on lookup: “Try again” works without a fragment, the token is kept in storage", async () => {
  const state: Partial<FakeState> = { offline: ["POST /account-links/lookup"] };
  const calls = serve(state);
  renderAt(`/invitation#t=${TOKEN}`);

  expect((await screen.findByRole("alert")).textContent).toContain("No connection to the server");
  expect(window.location.hash).toBe("");
  state.offline = [];
  submit("Try again");
  await screen.findByRole("heading", { name: "Accept invitation" });
  expect(lookups(calls).map((c) => c.body)).toEqual([{ token: TOKEN }, { token: TOKEN }]);
});

test("submit: taken and reserved handles stay on the form, then the same link works", async () => {
  const calls = serve({ users: [{ id: "u2", handle: "anna-berg", name: "Anna", kind: "human" }] });
  renderAt(`/invitation#t=${TOKEN}`);
  await screen.findByRole("heading", { name: "Accept invitation" });

  fillPasswords();
  submit("Create account");
  expect((await screen.findByRole("alert")).textContent).toBe("This username is already taken.");

  type("Username", "admin");
  submit("Create account");
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "This username is reserved, please choose another one.",
    ),
  );

  type("Username", "anna");
  submit("Create account");
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(redeems(calls).map((c) => c.body?.handle)).toEqual(["anna-berg", "admin", "anna"]);
});

test("submit: the passwords must match; the server reports too short and too long", async () => {
  const calls = serve();
  renderAt(`/invitation#t=${TOKEN}`);
  await screen.findByRole("heading", { name: "Accept invitation" });

  fillPasswords(PASSWORD, "different-from-above");
  submit("Create account");
  expect((await screen.findByRole("alert")).textContent).toBe("The passwords do not match");
  expect(redeems(calls)).toEqual([]);

  fillPasswords("short");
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

test("submit: 403 shows the text from errors.forbidden, 404 switches to the error state", async () => {
  const link = anna();
  const state: Partial<FakeState> = {
    links: { [TOKEN]: link },
    denied: { "POST /account-links/redeem": "forbidden" },
  };
  serve(state);
  renderAt(`/invitation#t=${TOKEN}`);
  await screen.findByRole("heading", { name: "Accept invitation" });

  fillPasswords();
  submit("Create account");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Kiste does not accept changes at this address. Open it at the address it is set up for, or have KISTE_PUBLIC_URL corrected on the server.",
  );

  // Redeemed in the meantime (say, in another tab): the server answers 404.
  state.denied = {};
  link.state = "used";
  submit("Create account");
  await screen.findByRole("heading", { name: "Link not valid" });
  expect(screen.queryByLabelText("Password")).toBeNull();
});

test("reset: only password and repeat, names the account, sends only token and password and signs in", async () => {
  const calls = serve({ links: { [TOKEN]: reset() } });
  const { queryClient } = renderAt(`/invitation#t=${TOKEN}`);

  await screen.findByRole("heading", { name: "Set new password" });
  expect(screen.getByText("Choose a new password for Dora (@dora).")).toBeTruthy();
  expect(screen.queryByLabelText("Name")).toBeNull();
  expect(screen.queryByLabelText("Username")).toBeNull();

  type("New password", PASSWORD);
  type("Repeat password", PASSWORD);
  submit("Set password");
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(redeems(calls).map((c) => c.body)).toEqual([{ token: TOKEN, password: PASSWORD }]);
  expect(queryClient.getQueryData(meQuery.queryKey)).toMatchObject({ handle: "dora" });
});

test("if someone is signed in, the page names them and says that accepting switches the account", async () => {
  serve({ loggedIn: true });
  renderAt(`/invitation#t=${TOKEN}`);
  expect((await screen.findByText(/You are signed in as/)).textContent).toBe(
    `You are signed in as ${ME.name} (@${ME.handle}). Continuing signs you out and into this account.`,
  );
});

test("without a session no notice", async () => {
  const calls = serve();
  renderAt(`/invitation#t=${TOKEN}`);
  await screen.findByRole("heading", { name: "Accept invitation" });
  await waitFor(() => expect(calls.some((c) => c.route === "GET /auth/me")).toBe(true));
  expect(screen.queryByText(/You are signed in as/)).toBeNull();
});

test("fields: passwords `new-password`, handle `username`, minimum length from core", async () => {
  serve();
  renderAt(`/invitation#t=${TOKEN}`);
  await screen.findByRole("heading", { name: "Accept invitation" });

  expect(field("Password").autocomplete).toBe("new-password");
  expect(field("Repeat password").autocomplete).toBe("new-password");
  expect(field("Username").autocomplete).toBe("username");
  expect(field("Password").minLength).toBe(PASSWORD_MIN_LENGTH);
});
