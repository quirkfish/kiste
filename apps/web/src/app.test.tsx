import { createMemoryHistory, RouterContextProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

test("ohne Anmeldung zum Login, danach zurück zur gewünschten Seite", async () => {
  const calls = fakeServer({ loggedIn: false });
  const router = renderApp("/account");

  await screen.findByRole("heading", { name: "Sign in" });
  expect(router.state.location.search).toEqual({ redirect: "/account" });

  type("Handle", "rainer");
  type("Password", "falsch");
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Wrong handle or password");

  type("Password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("heading", { name: "Change password" });
  expect(calls.filter((c) => c.route === "POST /auth/login").map((c) => c.body)).toEqual([
    { handle: "rainer", password: "falsch" },
    { handle: "rainer", password: PASSWORD },
  ]);
});

test("Einrichtung, solange es keinen Benutzer gibt; schickt das Admin-Token", async () => {
  const calls = fakeServer({ loggedIn: false, setupRequired: true });
  renderApp("/");

  await screen.findByRole("heading", { name: "Setup" });
  type("Admin token", "admin-token-123");
  type("Name", "Rainer");
  type("Handle", "rainer");
  type("Password", PASSWORD);
  type("Repeat password", "anders");
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The passwords do not match");

  type("Repeat password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  const setup = calls.find((c) => c.route === "POST /setup");
  expect(setup?.headers.get("authorization")).toBe("Bearer admin-token-123");
  expect(setup?.body).toEqual({ name: "Rainer", handle: "rainer", password: PASSWORD });
});

test("Einrichtung mit falschem Admin-Token: Meldung zum Token, nicht die zur Sitzung", async () => {
  fakeServer({ loggedIn: false, setupRequired: true, adminToken: "richtig" });
  renderApp("/");

  await screen.findByRole("heading", { name: "Setup" });
  type("Admin token", "falsch");
  type("Name", "Rainer");
  type("Handle", "rainer");
  type("Password", PASSWORD);
  type("Repeat password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Invalid admin token");
});

test("der Login leert den Query-Cache: Zwischengespeicherte Daten des Vorgängers sind danach weg", async () => {
  // Die Sitzung des Vorgängers lief ab; seine Daten liegen noch im Cache.
  fakeServer({ loggedIn: false });
  const router = renderApp("/login");
  await screen.findByRole("heading", { name: "Sign in" });
  const { queryClient } = router.options.context;
  queryClient.setQueryData(["projects"], [{ slug: "geheim" }]);
  queryClient.setQueryData(["assets", "fremd"], { name: "Plan" });
  // Was im Cache steht, sobald der neue Benutzer hineinkommt (vor den ersten Abfragen der Seiten).
  let atLogin: unknown[] | undefined;
  const cache = queryClient.getQueryCache();
  cache.subscribe((event) => {
    if (event.type === "added" && event.query.queryKey[0] === "me" && !atLogin) {
      atLogin = cache.getAll().map((query) => query.queryKey);
    }
  });

  type("Handle", "rainer");
  type("Password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(atLogin).toEqual([["me"]]));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(queryClient.getQueryData(["projects"])).not.toEqual([{ slug: "geheim" }]);
  expect(queryClient.getQueryData(["assets", "fremd"])).toBeUndefined();
});

test("der Login vergisst zurückgehaltene Aktionen an Sets, die einer anderen Person gehören, ohne sie zu senden", async () => {
  // Annas Sitzung lief ab, während sie im Eingang entschied; im selben Tab meldet sich Rainer an.
  const calls = fakeServer({ loggedIn: false });
  renderApp("/login");
  await screen.findByRole("heading", { name: "Sign in" });
  heldActions.claim("u-anna");
  heldActions.hold({
    kind: "take",
    target: {
      kind: "set",
      id: "set1",
      projectSlug: "space-boys",
      slug: "anker-lauf",
      name: "Anker-Lauf",
    },
    number: 3,
    body: { kind: "picked", number: 3 },
    from: "/",
  });

  type("Handle", "rainer");
  type("Password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(heldActions.getSnapshot()).toEqual([]);
  expect(document.querySelector("[data-slot=held-notice]")).toBeNull();
  await heldActions.flush();
  expect(calls.map((c) => c.route)).not.toContain("PUT /candidate-sets/set1/decision");
});

test("die Einrichtung leert den Query-Cache ebenso", async () => {
  fakeServer({ loggedIn: false, setupRequired: true });
  const router = renderApp("/");
  await screen.findByRole("heading", { name: "Setup" });
  const { queryClient } = router.options.context;
  queryClient.setQueryData(["assets", "fremd"], { name: "Plan" });

  type("Admin token", "admin-token-123");
  type("Name", "Rainer");
  type("Handle", "rainer");
  type("Password", PASSWORD);
  type("Repeat password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  await screen.findByRole("heading", { name: "Start", level: 1 });
  expect(queryClient.getQueryData(["assets", "fremd"])).toBeUndefined();
});

test("401 während der Arbeit führt zum Login mit Rücksprung", async () => {
  const state = { loggedIn: true };
  fakeServer(state);
  const router = renderApp("/account");
  await screen.findByRole("heading", { name: "Change password" });

  state.loggedIn = false; // Session abgelaufen
  type("Current password", PASSWORD);
  type("New password", "neues-passwort");
  type("Repeat new password", "neues-passwort");
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));

  await screen.findByRole("heading", { name: "Sign in" });
  expect(router.state.location.search).toEqual({ redirect: "/account" });
});

test("Benutzermenü meldet ab", async () => {
  const calls = fakeServer({ loggedIn: true });
  renderApp("/");
  const trigger = await screen.findByRole("button", { name: "User menu" });
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));

  await screen.findByRole("heading", { name: "Sign in" });
  expect(calls.map((c) => c.route)).toContain("POST /auth/logout");
});

test("GET /auth/me mit 500: übersetzte Fehlerseite des Routers, „Try again“ lädt neu", async () => {
  const state = { loggedIn: true, failing: ["GET /auth/me"] };
  const calls = fakeServer(state);
  renderApp("/");

  // Erst nach dem Wiederholen der Abfrage (1 s Pause) gibt sie auf; dann die Seite statt der Standardseite des Routers.
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Internal server errorTry again");
  expect(screen.getByRole("heading", { name: "Something went wrong", level: 1 })).toBeTruthy();

  // Auch auf Deutsch.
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
}, 15_000); // das Wiederholen der Abfrage wartet eine Sekunde, ehe sie aufgibt

/** Die Fehlerseite des Routers mit einem Fehler, wie sie der Router aufruft (Router-Kontext, `reset`). */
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

test("Fehlerseite: „Try again“ setzt die Fehlergrenze zurück und lädt die Routen neu", () => {
  const { reset, invalidate } = renderRouterError(new Error("kaputt"));
  expect(screen.getByRole("alert").textContent).toBe("Unknown errorTry again");
  expect(screen.queryByRole("button", { name: "Reload page" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(reset).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledTimes(1);
});

test("Fehlerseite: Ließ sich ein Teil der App nicht laden, lädt sie einmal selbst neu und rät sonst dazu", () => {
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  // So meldet Chrome ein fehlendes Chunk: als `TypeError` mit einer Meldung, die wie ein Netzfehler beginnt.
  renderRouterError(
    new TypeError(
      "Failed to fetch dynamically imported module: https://kiste/assets/viewer-3f2a.js",
    ),
  );
  expect(screen.getByRole("alert").textContent).toContain(
    "Part of the page could not be loaded, maybe there is a newer version of Kiste. Please reload the page.",
  );

  // Einmal von selbst (ein Tab von vor dem Deploy), ein zweites Mal so bald nicht: kein Kreislauf.
  expect(reload).toHaveBeenCalledTimes(1);
  cleanup();
  renderRouterError(new TypeError("Failed to fetch dynamically imported module: x.js"));
  expect(reload).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "Reload page" }));
  expect(reload).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  sessionStorage.clear();
});

test("Fehlerseite: Ist der Server nicht erreichbar, steht das da statt „Unknown error“", () => {
  renderRouterError(new TypeError("Failed to fetch"));
  expect(screen.getByRole("alert").textContent).toContain("No connection to the server.");
  expect(screen.queryByRole("button", { name: "Reload page" })).toBeNull();
});
