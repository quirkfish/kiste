import { createMemoryHistory, RouterContextProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test, vi } from "vitest";
import { RouterError } from "@/components/router-error";
import { heldActions } from "@/components/sets/held";
import { createAppRouter } from "./router";
import { fakeServer, PASSWORD, renderApp, type } from "./test-utils";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("without a session to the login, then back to the requested page", async () => {
  const calls = fakeServer({ loggedIn: false });
  const router = renderApp("/account");

  await screen.findByRole("heading", { name: "Sign in" });
  expect(router.state.location.search).toEqual({ redirect: "/account" });

  type("Username", "alex");
  type("Password", "wrong");
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Wrong username or password");

  type("Password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("heading", { name: "Change password" });
  expect(calls.filter((c) => c.route === "POST /auth/login").map((c) => c.body)).toEqual([
    { handle: "alex", password: "wrong" },
    { handle: "alex", password: PASSWORD },
  ]);
});

test("setup while there is no user; sends the setup code", async () => {
  const calls = fakeServer({ loggedIn: false, setupRequired: true });
  renderApp("/");

  await screen.findByRole("heading", { name: "Setup" });
  type("Setup code", " K7QF-2MXA-9TRW ");
  type("Name", "Alex");
  type("Username", "alex");
  type("Password", PASSWORD);
  type("Repeat password", "different");
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The passwords do not match");

  type("Repeat password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  const setup = calls.find((c) => c.route === "POST /setup");
  expect(setup?.headers.get("authorization")).toBe("Bearer K7QF-2MXA-9TRW");
  expect(setup?.body).toEqual({ name: "Alex", handle: "alex", password: PASSWORD });
});

test("setup with a wrong code: message about the code, not about the session", async () => {
  fakeServer({ loggedIn: false, setupRequired: true, adminToken: "right" });
  renderApp("/");

  await screen.findByRole("heading", { name: "Setup" });
  type("Setup code", "wrong");
  type("Name", "Alex");
  type("Username", "alex");
  type("Password", PASSWORD);
  type("Repeat password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "This setup code is not right. Look it up again on the server and enter it here.",
  );
});

test("setup link: the code comes from the fragment, leaves the address, and is asked for only if it is wrong", async () => {
  const state = { loggedIn: false, setupRequired: true, adminToken: "K7QF-2MXA-9TRW" };
  const calls = fakeServer(state);
  const router = renderApp("/setup#OLD0-OLD0-OLD0");

  await screen.findByRole("heading", { name: "Setup" });
  expect(router.state.location.href).toBe("/setup");
  expect(screen.queryByLabelText("Setup code")).toBeNull();
  type("Name", "Alex");
  type("Password", PASSWORD);
  type("Repeat password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));

  expect((await screen.findByRole("alert")).textContent).toMatch(/^This setup code is not right/);
  type("Setup code", "K7QF-2MXA-9TRW");
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(
    calls.filter((c) => c.route === "POST /setup").map((c) => c.headers.get("authorization")),
  ).toEqual(["Bearer OLD0-OLD0-OLD0", "Bearer K7QF-2MXA-9TRW"]);
});

test("a setup link opened in the tab that already shows the setup is used, also the whole link typed as code", async () => {
  const calls = fakeServer({
    loggedIn: false,
    setupRequired: true,
    adminToken: "K7QF-2MXA-9TRW",
  });
  const router = renderApp("/");
  await screen.findByRole("heading", { name: "Setup" });
  type("Setup code", "wrong");
  type("Name", "Alex");
  await act(() => router.navigate({ to: "/setup", hash: "OLD0-OLD0-OLD0" }));
  await waitFor(() => expect(screen.queryByLabelText("Setup code")).toBeNull());
  type("Password", PASSWORD);
  type("Repeat password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  await screen.findByRole("alert");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Setup code")));
  await act(() => router.navigate({ to: "/setup", hash: "OLD1-OLD1-OLD1" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  await screen.findByRole("alert");

  // What a chat app makes of the link: en dashes instead of hyphens.
  type("Setup code", "http://192.168.1.5:3000/setup#K7QF\u20132MXA\u20139TRW");
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  const sent = calls.filter((c) => c.route === "POST /setup");
  expect(sent.map((c) => c.headers.get("authorization"))).toEqual([
    "Bearer OLD0-OLD0-OLD0",
    "Bearer OLD1-OLD1-OLD1",
    "Bearer K7QF-2MXA-9TRW",
  ]);
  expect(sent[2]?.body).toMatchObject({ name: "Alex" });
});

test("the setup link opened again after the setup leads to the start page, not to a login", async () => {
  fakeServer({ loggedIn: true, setupRequired: false });
  const router = renderApp("/setup#K7QF-2MXA-9TRW");
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(router.state.location.href).toBe("/");
});

test("sign-in accepts the username the way Kiste shows it, with @", async () => {
  const calls = fakeServer({ loggedIn: false });
  renderApp("/login");
  await screen.findByRole("heading", { name: "Sign in" });
  type("Username", "@alex ");
  type("Password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() =>
    expect(calls.find((c) => c.route === "POST /auth/login")?.body).toEqual({
      handle: "alex",
      password: PASSWORD,
    }),
  );
});

test("login clears the query cache: cached data of the previous user is gone afterwards", async () => {
  // The previous user's session expired; their data is still in the cache.
  fakeServer({ loggedIn: false });
  const router = renderApp("/login");
  await screen.findByRole("heading", { name: "Sign in" });
  const { queryClient } = router.options.context;
  queryClient.setQueryData(["projects"], [{ slug: "secret" }]);
  queryClient.setQueryData(["assets", "other"], { name: "Plan" });
  // What is in the cache as soon as the new user gets in (before the pages' first queries).
  let atLogin: unknown[] | undefined;
  const cache = queryClient.getQueryCache();
  cache.subscribe((event) => {
    if (event.type === "added" && event.query.queryKey[0] === "me" && !atLogin) {
      atLogin = cache.getAll().map((query) => query.queryKey);
    }
  });

  type("Username", "alex");
  type("Password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(atLogin).toEqual([["me"]]));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(queryClient.getQueryData(["projects"])).not.toEqual([{ slug: "secret" }]);
  expect(queryClient.getQueryData(["assets", "other"])).toBeUndefined();
});

test("login forgets held actions on sets that belong to another person, without sending them", async () => {
  // Anna's session expired while she was deciding on sets; Alex signs in in the same tab.
  const calls = fakeServer({ loggedIn: false });
  renderApp("/login");
  await screen.findByRole("heading", { name: "Sign in" });
  heldActions.claim("u-anna");
  heldActions.hold({
    kind: "take",
    target: {
      kind: "set",
      id: "set1",
      projectSlug: "moonbase",
      slug: "anchor-run",
      name: "Anchor run",
    },
    number: 3,
    body: { kind: "picked", number: 3 },
    from: "/",
  });

  type("Username", "alex");
  type("Password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(heldActions.getSnapshot()).toEqual([]);
  expect(document.querySelector("[data-slot=held-notice]")).toBeNull();
  await heldActions.flush();
  expect(calls.map((c) => c.route)).not.toContain("PUT /candidate-sets/set1/decision");
});

test("setup clears the query cache as well", async () => {
  fakeServer({ loggedIn: false, setupRequired: true });
  const router = renderApp("/");
  await screen.findByRole("heading", { name: "Setup" });
  const { queryClient } = router.options.context;
  queryClient.setQueryData(["assets", "other"], { name: "Plan" });

  type("Setup code", " K7QF-2MXA-9TRW ");
  type("Name", "Alex");
  type("Username", "alex");
  type("Password", PASSWORD);
  type("Repeat password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(queryClient.getQueryData(["assets", "other"])).toBeUndefined();
});

test("401 while working leads to the login with a redirect back", async () => {
  const state = { loggedIn: true };
  fakeServer(state);
  const router = renderApp("/account");
  await screen.findByRole("heading", { name: "Change password" });

  state.loggedIn = false; // session expired
  type("Current password", PASSWORD);
  type("New password", "new-password");
  type("Repeat new password", "new-password");
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));

  await screen.findByRole("heading", { name: "Sign in" });
  expect(router.state.location.search).toEqual({ redirect: "/account" });
});

test("the user menu signs out", async () => {
  const calls = fakeServer({ loggedIn: true });
  renderApp("/");
  const trigger = await screen.findByRole("button", { name: "User menu" });
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));

  await screen.findByRole("heading", { name: "Sign in" });
  expect(calls.map((c) => c.route)).toContain("POST /auth/logout");
});

test("GET /auth/me with 500: translated router error page, “Try again” reloads", async () => {
  const state = { loggedIn: true, failing: ["GET /auth/me"] };
  const calls = fakeServer(state);
  renderApp("/");

  // The query gives up only after retrying (1 s pause); then this page instead of the router's default page.
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Internal server errorTry again");
  expect(screen.getByRole("heading", { name: "Something went wrong", level: 1 })).toBeTruthy();

  // In German too.
  try {
    await i18n.changeLanguage("de");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Interner Fehler auf dem ServerErneut versuchen",
    );
    expect(
      screen.getByRole("heading", { name: "Etwas ist schiefgelaufen", level: 1 }),
    ).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }

  state.failing = [];
  const before = calls.filter((c) => c.route === "GET /auth/me").length;
  fireEvent.click(
    within(await screen.findByRole("alert")).getByRole("button", { name: "Try again" }),
  );
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(calls.filter((c) => c.route === "GET /auth/me").length).toBe(before + 1);
}, 15_000); // retrying the query waits a second before giving up

/** The router's error page with an error, as the router calls it (router context, `reset`). */
function renderRouterError(error: unknown) {
  const { router } = createAppRouter(createMemoryHistory({ initialEntries: ["/"] }));
  const invalidate = vi.spyOn(router, "invalidate").mockResolvedValue(undefined);
  const reset = vi.fn();
  render(
    <RouterContextProvider router={router}>
      <RouterError error={error} reset={reset} />
    </RouterContextProvider>,
  );
  return { reset, invalidate };
}

test("error page: “Try again” resets the error boundary and reloads the routes", () => {
  const { reset, invalidate } = renderRouterError(new Error("broken"));
  expect(screen.getByRole("alert").textContent).toBe("Unknown errorTry again");
  expect(screen.queryByRole("button", { name: "Reload page" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(reset).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledTimes(1);
});

test("error page: if part of the app failed to load, it reloads once by itself and otherwise advises to", () => {
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  // This is how Chrome reports a missing chunk: as a `TypeError` with a message that starts like a network error.
  renderRouterError(
    new TypeError(
      "Failed to fetch dynamically imported module: https://kiste/assets/viewer-3f2a.js",
    ),
  );
  expect(screen.getByRole("alert").textContent).toContain(
    "Part of the page could not be loaded, maybe there is a newer version of Kiste. Please reload the page.",
  );

  // Once by itself (a tab from before the deploy), not a second time so soon: no loop.
  expect(reload).toHaveBeenCalledTimes(1);
  cleanup();
  renderRouterError(new TypeError("Failed to fetch dynamically imported module: x.js"));
  expect(reload).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "Reload page" }));
  expect(reload).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  sessionStorage.clear();
});

test("error page: if the server is unreachable, that is shown instead of “Unknown error”", () => {
  renderRouterError(new TypeError("Failed to fetch"));
  expect(screen.getByRole("alert").textContent).toContain("No connection to the server.");
  expect(screen.queryByRole("button", { name: "Reload page" })).toBeNull();
});
